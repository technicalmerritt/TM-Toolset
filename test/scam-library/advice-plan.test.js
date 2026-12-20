'use strict';

// Tests for the report advice builder (advice-plan.js) and the safe phrase
// cards (safe-phrase.js). Run with: node --test test/scam-library/
//
// Everything here is synthetic. No real customer, case or company detail.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'library');
const lib = require(path.join(LIB_DIR, 'library.js'));
const plan = require(path.join(LIB_DIR, 'advice-plan.js'));
const safePhrase = require(path.join(LIB_DIR, 'safe-phrase.js'));
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'advice-plan-scenarios.json'), 'utf8'));

const { buildPlan, STEP_RULES, FACTS, MAX_STEPS, STEP_WORD_LIMIT } = plan;
const I = plan._internals;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const words = (s) => String(s).trim().split(/\s+/).filter(Boolean).length;

function allStrings(value, out) {
  const list = out || [];
  if (typeof value === 'string') list.push(value);
  else if (Array.isArray(value)) for (const v of value) allStrings(v, list);
  else if (value && typeof value === 'object') for (const k of Object.keys(value)) allStrings(value[k], list);
  return list;
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) deepFreeze(o[k]); }
  return o;
}

const stepIds = (p) => p.whatToDoNow.map((s) => s.id);
const step = (p, id) => p.whatToDoNow.find((s) => s.id === id);
const stepsText = (p) => p.whatToDoNow.map((s) => s.title + ' ' + s.body).join(' ');

// The text of one named part of a plan, for the fixture's "says" lists.
function partText(p, part) {
  if (part === 'youToldUs') return p.youToldUs.text;
  if (part === 'whatToDoNow') return stepsText(p);
  if (part === 'alsoForThisScam') return p.alsoForThisScam.join(' ');
  if (part === 'howItWorks') return p.howItWorks.title + ' ' + p.howItWorks.steps.join(' ');
  if (part === 'howToSpot') return p.howToSpot.join(' ');
  if (part === 'nextTime') return p.nextTime.join(' ');
  const s = step(p, part);
  assert.ok(s, 'the plan has no step "' + part + '"');
  return s.title + ' ' + s.body;
}

// The parts of a plan this module writes itself (not the scam type's own text).
function authoredText(p) {
  return [p.youToldUs.text, stepsText(p), p.bankReminder ? p.bankReminder.title + ' ' + p.bankReminder.body : '',
    p.bankPoliceFacts.title, p.bankPoliceFacts.intro, p.bankPoliceFacts.fields.map((f) => f.label).join(' ')].join(' ');
}

// Wording the owner and the review ruled out, tested on text as the customer reads it.
const BANNED_ANYWHERE = [
  [/payment\s+systems?\s+regulator|\bPSR\b/i, 'names the payments regulator'],
  [/action\s+fraud/i, 'names Action Fraud (it is Report Fraud)'],
  [/\bonly\s+(?:be\s+|a\s+|counts?\s+as\s+)?fraud\s+(?:if|when)\b|\bfraud\s+only\s+(?:if|when)\b|\bnot\s+(?:a\s+)?fraud\s+(?:unless|if)\b/i, 'says it is only fraud if'],
  [/\bbanks?\s+(?:must|will|have\s+to|has\s+to|always)\s+(?:\w+\s+){0,2}?(?:refund|reimburse|repay|pay\s+you\s+back)/i, 'promises a bank refund'],
  [/\byou\s+will\s+get\s+(?:it|your\s+money|the\s+money)\s+back\b/i, 'promises money back'],
];
const BANNED_IN_AUTHORED = [
  [/fell\s+for|fall\s+for|fooled|duped|gullible|your\s+(?:own\s+)?fault|should(?:\s+not|n't)?\s+have|careless|stupid|silly|foolish|naive|you\s+let\s+them|you\s+allowed/i, 'blames the customer'],
  [/fraudster|criminal|crook|thief|thieves|scammer/i, 'calls someone a fraudster'],
  [/consent|did\s+not\s+agree/i, 'uses the "without consent" rule'],
  [/guarantee|certain\s+to\s+get|sure\s+to\s+get/i, 'promises a result'],
  [/\b(?:is|are)\s+(?:now\s+)?(?:clean|safe|secure)\b/i, 'says the computer is clean or safe'],
];

function assertNoBanned(p, label) {
  const everything = allStrings(p).join(' \n ');
  for (const [re, why] of BANNED_ANYWHERE) assert.doesNotMatch(everything, re, label + ': ' + why);
  const mine = authoredText(p);
  for (const [re, why] of BANNED_IN_AUTHORED) assert.doesNotMatch(mine, re, label + ': ' + why);
}

function assertFilled(p, label) {
  for (const s of allStrings(p)) {
    assert.doesNotMatch(s, /[{}]/, label + ': a placeholder was left in: ' + s);
    assert.doesNotMatch(s, /\[[a-z_]+\]/, label + ': a marker was left in: ' + s);
  }
}

// Every digit in the text this module wrote must belong to a contact from
// contacts.json, or be one of the few plain numbers the wording uses.
const CONTACT_VALUES = lib.getContacts().map((c) => c.value).sort((a, b) => b.length - a.length);
function assertOnlyContactNumbers(p, label) {
  let text = authoredText(p);
  for (const v of CONTACT_VALUES) text = text.split(v).join(' ');
  text = text.replace(/\b(?:5,000|100|500|72)\b|\b2-step\b|\bSection 75\b/g, ' ');
  assert.doesNotMatch(text, /\d/, label + ': a number that is not from contacts.json: ' + text.replace(/[^\d]*(\d[\d ,.-]*).*/s, '$1'));
}

// Which rules should fire for a job, worked out from the tables alone.
function chosenRules(input) {
  const problems = [];
  const type = typeof input.typeId === 'string' ? lib.getType(input.typeId) : null;
  const a = I.readAnswers(input.answers, lib, problems);
  const f = I.readFindings(input.findings, problems);
  const is = I.workOutFacts(a, f, I.typeInfoFor(type));
  return STEP_RULES.filter((r) => I.holds(r.when, is));
}

function assertPlanShape(p, input, label) {
  assert.equal(p.schema, 'tm-scam-plan/1');
  assert.ok(p.whatToDoNow.length >= 1 && p.whatToDoNow.length <= MAX_STEPS, label + ': ' + p.whatToDoNow.length + ' steps');
  const ids = stepIds(p);
  assert.equal(new Set(ids).size, ids.length, label + ': a step is repeated');
  for (const s of p.whatToDoNow) {
    assert.ok(s.title && s.body, label + ': step ' + s.id + ' has no title or body');
    assert.ok(words(s.body) <= STEP_WORD_LIMIT, label + ': step ' + s.id + ' is ' + words(s.body) + ' words: ' + s.body);
    assert.ok(s.title.length <= 60, label + ': the title of ' + s.id + ' is too long');
  }
  // Report is always there, as a full step.
  assert.ok(ids.includes('report'), label + ': no report step');
  // Nothing is lost: full steps plus what the "Also" line merged are exactly the rules that fired, in rank order.
  const fired = chosenRules(input).sort((x, y) => x.rank - y.rank);
  const also = step(p, 'also');
  const full = ids.filter((id) => id !== 'also');
  assert.deepEqual([...full, ...(also ? also.merged : [])].sort(), fired.map((r) => r.id).sort(), label + ': the steps are not the rules that fired');
  const rank = (id) => STEP_RULES.find((r) => r.id === id).rank;
  for (let i = 1; i < full.length; i += 1) assert.ok(rank(full[i - 1]) <= rank(full[i]), label + ': steps out of order');
  if (also) {
    assert.equal(ids[ids.length - 1], 'also', label + ': the Also line is not last');
    assert.ok(fired.length > MAX_STEPS, label + ': an Also line with ' + fired.length + ' rules');
    assert.equal(p.whatToDoNow.length, MAX_STEPS);
  } else assert.ok(fired.length <= MAX_STEPS);
  // The bank reminder box shows exactly when no step sends the customer to the bank.
  assert.equal(p.bankReminder === null, full.includes('bank-now') || (also ? also.merged.includes('bank-now') : false), label + ': bank reminder');
  // The warning is always there.
  assert.match(p.warning.body, /up front/i, label + ': no recovery-scam warning');
}

const PAYMENT_IDS = lib.getCaseTags().case_tags.payment_method.values.map((v) => v.id);
const LOSS_IDS = lib.getCaseTags().case_tags.loss_band.values.map((v) => v.id);
const WHO_IDS = lib.getCaseTags().case_tags.pretended_to_be.values.map((v) => v.id);
const CHANNEL_IDS = lib.getCaseTags().case_tags.channel.values.map((v) => v.id);
const TYPE_IDS = lib.listTypes().map((t) => t.id);

function subsets(list) {
  const out = [];
  for (let m = 0; m < (1 << list.length); m += 1) out.push(list.filter((x, i) => m & (1 << i)));
  return out;
}

const FINDINGS_PRESETS = [
  {},
  { remoteToolFound: true, sessionsWithNobodyThere: true, reinstallAdvice: 'recommend', reinstallReasons: ['protection-off-and-unknown-program', 'customer-wants-certainty'], emailWasOpen: true, savedPasswords: 4, paymentPageSeen: true, bankSiteSeen: true },
  { remoteToolFound: true, reinstallAdvice: 'offer', reinstallReasons: ['customer-wants-certainty', 'protection-off-and-unknown-program'], savedPasswords: true, paymentPageSeen: true },
  { remoteToolFound: false, reinstallAdvice: 'no-reason-found', bankSiteSeen: true },
];

// The reinstall reason ids of the PC check, copied from REINSTALL_REASONS in
// src/main/scam/schema.js on the engine branch (feat/scam-engine). The two
// branches merge later, so the list is repeated here; if the engine adds a
// reason, add its customer wording to REINSTALL_REASONS in advice-plan.js.
const ENGINE_REINSTALL_REASONS = {
  recommend: ['malware-found', 'unidentified-admin-program', 'protection-off-and-unknown-program', 'deep-persistence', 'logs-cleared', 'unattended-sessions-outside-call', 'repeat-incident'],
  offer: ['admin-level-remote-control', 'date-uncertain', 'logs-do-not-reach-back', 'profile-not-checked', 'checks-could-not-run', 'customer-wants-certainty'],
};

// ---------------------------------------------------------------------------
// 1. The three owner scenarios, end to end
// ---------------------------------------------------------------------------

for (const sc of fixture.scenarios) {
  test('scenario: ' + sc.name, () => {
    const p = buildPlan(sc.input);
    assert.deepEqual(p.problems, []);
    assert.equal(p.typeId, sc.input.typeId);
    assert.equal(p.typeKnown, true);
    assert.deepEqual(stepIds(p), sc.steps, 'steps, most urgent first');
    assert.equal(p.bankReminder !== null, sc.bankReminder);
    for (const part of Object.keys(sc.says)) {
      const text = partText(p, part);
      for (const re of sc.says[part]) assert.match(text, new RegExp(re), part + ' should say: ' + re);
    }
    for (const part of Object.keys(sc.neverSays || {})) {
      const text = partText(p, part);
      for (const re of sc.neverSays[part]) assert.doesNotMatch(text, new RegExp(re), part + ' should not say: ' + re);
    }
    assertPlanShape(p, sc.input, sc.name);
    assertFilled(p, sc.name);
    assertNoBanned(p, sc.name);
    assertOnlyContactNumbers(p, sc.name);
    // The type's own text is carried over whole.
    const type = lib.getType(sc.input.typeId);
    assert.equal(p.howItWorks.title, lib.fill(type.title));
    assert.equal(p.howItWorks.steps.length, type.how_it_works.length);
    assert.equal(p.howToSpot.length, type.signs.length);
    assert.equal(p.nextTime.length, type.next_time.length);
    // Safe phrase cards and the facts page are there.
    assert.equal(p.safePhrase.include, true);
    assert.equal(p.bankPoliceFacts.suggested, true);
  });
}

test('scenario 1: a step that wants a reference says so, and the big number is the contact', () => {
  const p = buildPlan(fixture.scenarios[0].input);
  assert.equal(step(p, 'card-dispute').wantsReference, true);
  assert.equal(step(p, 'card-dispute').bigNumber, undefined, 'the card company number is on the card, not in our table');
  assert.equal(step(p, 'report').bigNumber, lib.getContact('report_fraud_phone').value);
  assert.equal(step(p, 'report').contactId, 'report_fraud_phone');
  assert.equal(step(p, 'report').wantsReference, true);
  assert.equal(step(p, 'email-password').wantsReference, undefined);
  assert.deepEqual(p.bankReminder, { title: 'Worried about your bank account?', bigNumber: '159', contactId: 'bank_159', body: 'Connects you safely to most UK banks.' });
});

test('scenario 2: the bank step carries 159 as its big number and the reminder box is not repeated', () => {
  const p = buildPlan(fixture.scenarios[1].input);
  assert.equal(p.whatToDoNow[0].id, 'bank-now');
  assert.equal(p.whatToDoNow[0].bigNumber, '159');
  assert.equal(p.whatToDoNow[0].wantsReference, true);
  assert.equal(p.bankReminder, null);
});

// ---------------------------------------------------------------------------
// 2. Ordering
// ---------------------------------------------------------------------------

test('ordering: the bank comes before everything when a bank log-in was seen', () => {
  let n = 0;
  for (const pay of PAYMENT_IDS) {
    for (const seen of subsets(['card-number', 'code', 'email-open', 'photo-id'])) {
      for (const findings of FINDINGS_PRESETS) {
        const input = { typeId: 'fake-support-number', answers: { connected: 'yes', paymentMethod: pay, lossBand: '100-to-500', seen: ['bank-login', ...seen], phoneInvolved: true, workUse: 'employer' }, findings };
        const p = buildPlan(input);
        assert.equal(p.whatToDoNow[0].id, 'bank-now', 'paid by ' + pay + ', seen ' + seen.join('+'));
        assert.match(p.whatToDoNow[0].body, /bank log-in/);
        n += 1;
      }
    }
  }
  assert.ok(n > 500);
});

test('ordering: a code read out, a bank transfer, or a bank website open during the session also put the bank first', () => {
  const base = { connected: 'yes', paymentMethod: 'credit-card', lossBand: 'over-5000', seen: ['card-number', 'email-open'] };
  assert.equal(buildPlan({ typeId: 'microsoft-cold-call', answers: { ...base, seen: ['code', 'card-number'] } }).whatToDoNow[0].id, 'bank-now');
  assert.equal(buildPlan({ typeId: 'microsoft-cold-call', answers: { ...base, paymentMethod: ['credit-card', 'bank-transfer'] } }).whatToDoNow[0].id, 'bank-now');
  const site = buildPlan({ typeId: 'microsoft-cold-call', answers: base, findings: { bankSiteSeen: true } });
  assert.equal(site.whatToDoNow[0].id, 'bank-now');
  assert.match(site.whatToDoNow[0].body, /your bank's website was open while someone else controlled this computer/);
  // With none of those, the card company is first.
  assert.equal(buildPlan({ typeId: 'microsoft-cold-call', answers: base }).whatToDoNow[0].id, 'card-dispute');
});

test('ordering: money first, then accounts, then work, then the computer, then phone and identity, then the report', () => {
  const p = buildPlan({
    typeId: 'broadband-provider-call',
    answers: { connected: 'yes', paymentMethod: 'bank-transfer', lossBand: 'over-5000', seen: ['bank-login', 'email-open', 'photo-id'], phoneInvolved: false, workUse: 'employer' },
    findings: { reinstallAdvice: 'recommend', sessionsWithNobodyThere: true },
  });
  assert.deepEqual(stepIds(p), ['bank-now', 'email-password', 'work-it', 'reinstall', 'photo-id', 'report']);
});

test('ordering: the rules table is written in rank order, with report last', () => {
  for (let i = 1; i < STEP_RULES.length; i += 1) assert.ok(STEP_RULES[i - 1].rank <= STEP_RULES[i].rank, STEP_RULES[i].id + ' is out of order in the table');
  assert.equal(STEP_RULES[STEP_RULES.length - 1].id, 'report');
  assert.equal(STEP_RULES[0].id, 'bank-now');
});

// ---------------------------------------------------------------------------
// 3. The seven-step cap
// ---------------------------------------------------------------------------

test('cap: never more than seven steps; the rest become one final "Also" line', () => {
  const input = {
    typeId: 'amazon-prime-refund-call',
    answers: { connected: 'yes', paymentMethod: 'gift-cards', lossBand: 'over-5000', seen: ['card-number', 'bank-login', 'code', 'email-open', 'photo-id'], phoneInvolved: true, workUse: 'own-business' },
    findings: { remoteToolFound: true, sessionsWithNobodyThere: true, reinstallAdvice: 'recommend', savedPasswords: 2, bankSiteSeen: true },
  };
  assert.equal(chosenRules(input).length, 10, 'this job fires ten rules');
  const p = buildPlan(input);
  assert.equal(p.whatToDoNow.length, 7);
  // Since the review's fix round the shop's own recommendation (reinstall) and the password step always keep
  // a full step, and the gift-card step is one of the first to be folded into the "Also" line.
  assert.deepEqual(stepIds(p), ['bank-now', 'card-seen', 'email-password', 'business-breach', 'reinstall', 'report', 'also']);
  const also = step(p, 'also');
  assert.equal(also.title, 'Also');
  assert.deepEqual(also.merged, ['gift-cards', 'phone-number', 'phone-device', 'photo-id']);
  assert.equal(also.body, 'Ring the gift card company and keep the cards. Ask your mobile network for an account PIN. Have the phone or tablet checked. Look at Cifas Protective Registration at cifas.org.uk.');
  assertPlanShape(p, input, 'cap');
  assertFilled(p, 'cap');
});

test('cap: exactly seven rules gives seven full steps and no "Also" line', () => {
  const input = {
    typeId: 'amazon-prime-refund-call',
    answers: { connected: 'yes', paymentMethod: 'gift-cards', lossBand: 'over-5000', seen: ['bank-login', 'email-open', 'photo-id'], phoneInvolved: false, workUse: 'employer' },
    findings: { reinstallAdvice: 'recommend' },
  };
  assert.equal(chosenRules(input).length, 7);
  const p = buildPlan(input);
  assert.deepEqual(stepIds(p), ['bank-now', 'gift-cards', 'email-password', 'work-it', 'reinstall', 'photo-id', 'report']);
});

test('cap: even with every way of paying ticked, seven steps, nothing lost and the "Also" line within the word limit', () => {
  const input = {
    typeId: 'romance-scam',
    answers: { connected: 'yes', paymentMethod: PAYMENT_IDS.filter((x) => x !== 'none' && x !== 'not-known'), lossBand: 'over-5000', seen: ['card-number', 'bank-login', 'code', 'email-open', 'photo-id'], phoneInvolved: true, workUse: true },
    findings: FINDINGS_PRESETS[1],
  };
  const p = buildPlan(input);
  assert.equal(p.whatToDoNow.length, 7);
  assertPlanShape(p, input, 'everything');
  assert.ok(step(p, 'also').merged.length >= 6);
});

// ---------------------------------------------------------------------------
// 4. Every combination: shape, word limit, placeholders, banned wording
// ---------------------------------------------------------------------------

test('every combination of answers: at most seven steps, about 60 words a step, all placeholders filled, no banned wording', () => {
  const payments = PAYMENT_IDS.map((x) => x).concat([
    ['credit-card', 'recurring-card'], ['bank-transfer', 'gift-cards'], ['bank-transfer', 'cash'], ['card', 'paypal-or-wallet', 'crypto'],
  ]);
  const seenSets = subsets(['card-number', 'bank-login', 'code', 'email-open', 'photo-id']).concat([undefined]);
  const types = ['fake-support-number', 'sextortion-email', plan.NOT_ON_LIST];
  let n = 0;
  let longest = 0;
  for (const pay of payments) {
    for (const seen of seenSets) {
      for (const connected of ['yes', 'no']) {
        for (const phoneInvolved of [true, false]) {
          for (const workUse of [false, 'own-business']) {
            for (let fi = 0; fi < FINDINGS_PRESETS.length; fi += 1) {
              const input = {
                typeId: types[n % types.length],
                answers: { connected, paymentMethod: pay, lossBand: n % 2 ? 'over-5000' : 'not-said', seen, phoneInvolved, workUse, pretendedToBe: WHO_IDS[n % WHO_IDS.length] },
                findings: FINDINGS_PRESETS[fi],
              };
              const label = JSON.stringify(input.answers) + ' findings ' + fi;
              const p = buildPlan(input);
              // "No money was paid" with a loss band that says money went is a contradiction: it is raised, not printed.
              const clash = (Array.isArray(pay) ? pay : [pay]).every((x) => x === 'none') && input.answers.lossBand === 'over-5000';
              assert.deepEqual(p.problems, clash ? ['answers.lossBand'] : [], label);
              if (clash) assert.doesNotMatch(p.youToldUs.text, /No money was paid|5,000 pounds/, label);
              assertPlanShape(p, input, label);
              for (const s of p.whatToDoNow) longest = Math.max(longest, words(s.body));
              if (n % 7 === 0) { assertFilled(p, label); assertNoBanned(p, label); assertOnlyContactNumbers(p, label); }
              n += 1;
            }
          }
        }
      }
    }
  }
  assert.ok(n > 15000, 'ran ' + n + ' combinations');
  assert.ok(longest <= STEP_WORD_LIMIT && longest >= 50, 'longest step is ' + longest + ' words');
});

test('every card kind with every loss band, and every kind of work use, stays inside the limits', () => {
  for (const pay of ['debit-card', 'credit-card', 'card', 'recurring-card', ['credit-card', 'recurring-card'], ['card', 'recurring-card']]) {
    for (const lossBand of [...LOSS_IDS, undefined]) {
      for (const seen of [[], ['card-number']]) {
        for (const workUse of [false, true, 'employer', 'own-business']) {
          for (const findings of FINDINGS_PRESETS) {
            const input = { typeId: 'tech-support-subscription-trap', answers: { connected: 'not-sure', paymentMethod: pay, lossBand, seen, workUse }, findings };
            const p = buildPlan(input);
            const label = JSON.stringify(input.answers);
            assertPlanShape(p, input, label);
            assertFilled(p, label);
            assertNoBanned(p, label);
          }
        }
      }
    }
  }
});

test('every scam type builds a full plan, with its own text filled and the warning on it', () => {
  assert.ok(TYPE_IDS.length >= 26);
  const jobs = [
    { answers: {}, findings: {} },
    { answers: { connected: 'no', paymentMethod: 'none', lossBand: 'none', seen: [], phoneInvolved: false, workUse: false }, findings: {} },
    { answers: { connected: 'yes', paymentMethod: 'bank-transfer', lossBand: '500-to-5000', seen: ['card-number', 'bank-login', 'email-open'], phoneInvolved: true, workUse: true }, findings: FINDINGS_PRESETS[1] },
  ];
  for (const typeId of TYPE_IDS) {
    const type = lib.getType(typeId);
    for (const job of jobs) {
      const input = { typeId, ...job };
      const p = buildPlan(input);
      const label = typeId + ' ' + JSON.stringify(job.answers);
      assert.equal(p.typeId, typeId);
      assert.equal(p.notOnList, false);
      assertPlanShape(p, input, label);
      assertFilled(p, label);
      assertNoBanned(p, label);
      assertOnlyContactNumbers(p, label);
      assert.equal(p.howItWorks.title, lib.fill(type.title));
      assert.ok(p.howItWorks.steps.length >= 3 && p.howToSpot.length >= 3 && p.nextTime.length >= 2, label);
      assert.ok(p.alsoForThisScam.length <= 5, label);
      assert.equal(p.warning.adviceId, 'j1');
      assert.equal(p.warning.lead, 'Watch out for a second call.');
      assert.equal(p.safePhrase.include, true);
    }
  }
});

// ---------------------------------------------------------------------------
// 5. The rules, one by one
// ---------------------------------------------------------------------------

test('card: chargeback always; Section 75 only for a credit card and more than 100 pounds', () => {
  const body = (paymentMethod, lossBand) => step(buildPlan({ typeId: 'fake-support-number', answers: { paymentMethod, lossBand, seen: [], connected: 'yes' } }), 'card-dispute').body;
  for (const band of LOSS_IDS) {
    assert.match(body('debit-card', band), /chargeback/);
    assert.doesNotMatch(body('debit-card', band), /Section 75/, 'a debit card never gets Section 75 (' + band + ')');
  }
  for (const band of ['100-to-500', '500-to-5000', 'over-5000']) assert.match(body('credit-card', band), /As it was a credit card and over 100 pounds, also ask about Section 75\./);
  assert.doesNotMatch(body('credit-card', 'under-100'), /Section 75/, 'a credit card under 100 pounds does not get Section 75');
  assert.doesNotMatch(body('card', 'under-100'), /Section 75/);
  // "Paid by card" with "no money was lost" contradicts itself: the answer is raised as a problem and the
  // amount is treated as not known, so Section 75 is offered as an "if".
  for (const kind of ['credit-card', 'card']) {
    const clash = buildPlan({ typeId: 'fake-support-number', answers: { paymentMethod: kind, lossBand: 'none', seen: [], connected: 'yes' } });
    assert.deepEqual(clash.problems, ['answers.lossBand']);
    assert.match(step(clash, 'card-dispute').body, /If it was a credit card and over 100 pounds, also ask about Section 75\./);
    assert.doesNotMatch(clash.youToldUs.text, /No money/);
  }
  // One of the two is not known: say it as an "if".
  assert.match(body('credit-card', 'not-said'), /If it was a credit card and over 100 pounds, also ask about Section 75\./);
  assert.match(body('credit-card', undefined), /If it was a credit card and over 100 pounds/);
  assert.match(body('card', '500-to-5000'), /If it was a credit card and over 100 pounds/);
  assert.match(body('card', 'not-said'), /If it was a credit card and over 100 pounds/);
  // A repeating payment with no card named may be a Direct Debit.
  assert.match(body('recurring-card', '100-to-500'), /If it is a Direct Debit, ask your bank to cancel it\./);
  assert.doesNotMatch(body('recurring-card', '100-to-500'), /Section 75/);
  assert.match(body('recurring-card', 'under-100'), /block further payments to that company/);
  // What the customer is told to say depends on the scam type: "misled about who" only where that is certain.
  assert.match(body('debit-card', 'under-100'), /Say you were misled about who you were paying\./, 'a fake helpline: the identity was false');
  const trap = step(buildPlan({ typeId: 'tech-support-subscription-trap', answers: { paymentMethod: 'debit-card', lossBand: 'under-100', seen: [], connected: 'yes' } }), 'card-dispute').body;
  assert.match(trap, /Say what you were told and what you paid for\./, 'a real company that oversold: no claim about who they were');
  assert.doesNotMatch(trap, /misled about who/);
});

test('card: a card number that was seen, with no card payment, means a new card', () => {
  const p = buildPlan({ typeId: 'parcel-delivery-text', answers: { paymentMethod: 'none', lossBand: 'none', seen: ['card-number'], connected: 'no' } });
  assert.deepEqual(stepIds(p), ['card-seen', 'report']);
  assert.match(step(p, 'card-seen').body, /someone you do not trust has your card number.*cancel the card, send a new one/);
  assert.doesNotMatch(stepsText(p), /chargeback|Section 75/);
});

test('card: a payment page in the records, when the customer said nothing was paid, asks them to check their statements', () => {
  const p = buildPlan({ typeId: 'fake-support-number', answers: { paymentMethod: 'none', lossBand: 'none', seen: [], connected: 'yes' }, findings: { paymentPageSeen: true } });
  assert.ok(stepIds(p).includes('card-check'));
  assert.match(step(p, 'card-check').body, /A payment page was opened on this computer while they were connected\./);
});

test('bank transfer: ring the bank now on 159, ask whether it can be reimbursed, and never promise', () => {
  for (const typeId of ['hi-mum-hi-dad', 'invoice-ceo-fraud', plan.NOT_ON_LIST]) {
    const p = buildPlan({ typeId, answers: { paymentMethod: 'bank-transfer', lossBand: '500-to-5000', seen: [], connected: 'no' } });
    const s = p.whatToDoNow[0];
    assert.equal(s.id, 'bank-now');
    assert.equal(s.title, 'Ring your bank now');
    assert.equal(s.bigNumber, '159');
    assert.match(s.body, /^From a different phone, ring 159 or the number on your card\./);
    assert.match(s.body, /Ask if the money can be reimbursed\. It often can, but not automatically, so ring today\./);
    assert.doesNotMatch(s.body, /will (?:be )?(?:refund|reimburs)|must|always|guarantee|regulator/i);
  }
});

test('bank: what to say depends on what was seen', () => {
  const body = (seen, findings) => step(buildPlan({ typeId: 'bank-safe-account-call', answers: { paymentMethod: 'none', seen, connected: 'no' }, findings }), 'bank-now').body;
  assert.match(body(['bank-login']), /someone you do not trust may have seen your bank log-in\./);
  assert.match(body(['code']), /a code sent to your phone was seen or read out\./);
  assert.match(body(['bank-login', 'code']), /may have seen your bank log-in and a code sent to your phone\./);
  assert.match(body([], { bankSiteSeen: true }), /your bank's website was open while someone else controlled this computer\./);
  for (const b of [body(['bank-login']), body(['code']), body(['bank-login', 'code']), body([], { bankSiteSeen: true })]) {
    assert.match(b, /Ask them to check every account for new payees and payments you did not make\./);
    assert.doesNotMatch(b, /reimburs/, 'no money was sent, so nothing about reimbursement');
  }
});

test('gift cards: ring the issuer on the back of the card and keep the cards', () => {
  const p = buildPlan({ typeId: 'amazon-prime-refund-call', answers: { paymentMethod: 'gift-cards', lossBand: '100-to-500', seen: [], connected: 'yes' } });
  const s = step(p, 'gift-cards');
  assert.equal(s.title, 'Ring the company named on the gift cards');
  assert.match(s.body, /number on the back of each card/);
  assert.match(s.body, /Keep the cards and the receipts/);
  assert.match(s.body, /hard to get back, but ask/);
  assert.equal(s.wantsReference, true);
});

test('crypto: keep the details for Report Fraud, and beware recovery offers', () => {
  const p = buildPlan({ typeId: 'investment-crypto-account-manager', answers: { paymentMethod: 'crypto', lossBand: 'over-5000', seen: [], connected: 'no' } });
  const s = step(p, 'crypto');
  assert.match(s.body, /wallet address/);
  assert.match(s.body, /give them to Report Fraud/);
  assert.match(s.body, /very hard to get back/);
  assert.match(s.body, /nobody genuine charges up front/);
  assert.ok(stepIds(p).includes('report'));
});

test('cash or valuables handed over: the bank, then the police on 101 (999 if someone is at the door)', () => {
  const p = buildPlan({ typeId: 'courier-fraud', answers: { paymentMethod: 'cash', lossBand: 'over-5000', seen: [], connected: 'no' } });
  assert.deepEqual(stepIds(p), ['bank-now', 'cash-police', 'report']);
  assert.match(step(p, 'bank-now').body, /Tell them what was handed over or posted\./);
  assert.equal(step(p, 'cash-police').bigNumber, '101');
  assert.match(step(p, 'cash-police').body, /ring the police on 101.*ring 999/);
});

test('PayPal or a phone wallet: dispute it there, or with the card behind it', () => {
  const p = buildPlan({ typeId: 'marketplace-ticket-purchase', answers: { paymentMethod: 'paypal-or-wallet', lossBand: 'under-100', seen: [], connected: 'no' } });
  assert.match(step(p, 'wallet-dispute').body, /open a dispute in your PayPal account.*not through a link.*chargeback/);
});

test('email open: change the email password first, from another device, and sign out everywhere', () => {
  const told = buildPlan({ typeId: 'fake-support-number', answers: { seen: ['email-open'], connected: 'yes', paymentMethod: 'none' } });
  const found = buildPlan({ typeId: 'fake-support-number', answers: { seen: [], connected: 'yes', paymentMethod: 'none' }, findings: { emailWasOpen: true } });
  for (const p of [told, found]) {
    const s = step(p, 'email-password');
    assert.equal(s.title, 'Change your email password first');
    assert.match(s.body, /from your phone or another computer, not this one/);
    assert.match(s.body, /sign out everywhere/);
    assert.equal(step(p, 'passwords'), undefined, 'one password step, not two');
  }
  // Email not open, but someone connected: the general password step.
  const general = buildPlan({ typeId: 'fake-support-number', answers: { seen: [], connected: 'yes', paymentMethod: 'none' } });
  assert.equal(step(general, 'passwords').title, 'Change your passwords from another device');
  // Nobody connected, nothing found: no password step at all.
  const none = buildPlan({ typeId: 'fake-support-number', answers: { seen: [], connected: 'no', paymentMethod: 'none' } });
  assert.deepEqual(stepIds(none), ['report']);
  // Saved passwords found on the PC add one sentence.
  const saved = buildPlan({ typeId: 'fake-support-number', answers: { seen: [], connected: 'no', paymentMethod: 'none' }, findings: { savedPasswords: 3 } });
  assert.match(step(saved, 'passwords').body, /passwords saved in this computer's browser/);
});

test('reinstall recommended: its own step, with the reasons', () => {
  const body = (findings) => step(buildPlan({ typeId: 'fake-support-number', answers: {}, findings }), 'reinstall').body;
  assert.equal(body({ reinstallAdvice: 'recommend' }),
    'We recommend it for this computer. We keep your documents and photos. Until then, do not use this computer for banking, shopping or email.');
  assert.match(body({ reinstallAdvice: 'recommend', sessionsWithNobodyThere: true }),
    /^We recommend it for this computer, because someone connected again when nobody was at the computer\. /);
  assert.match(body({ reinstallAdvice: 'recommend', sessionsWithNobodyThere: true, reinstallReasons: ['malware-found'] }),
    /^We recommend it for this computer, for two reasons: someone connected again when nobody was at the computer, and harmful software was found on it\. /);
  // The same reason is not said twice, and no more than two are printed.
  const three = body({ reinstallAdvice: 'recommend', sessionsWithNobodyThere: true, reinstallReasons: ['unattended-sessions-outside-call', 'logs-cleared', 'malware-found'] });
  assert.equal(three.match(/nobody was at the computer/g).length, 1);
  assert.match(three, /were wiped\. We keep/);
  assert.doesNotMatch(three, /harmful software/);
  assert.equal(step(buildPlan({ typeId: 'fake-support-number', answers: {}, findings: { reinstallAdvice: 'recommend' } }), 'reinstall').title, 'Let us reinstall Windows');
});

test('reinstall offered, or no reason found: an offer, or nothing', () => {
  const offered = buildPlan({ typeId: 'fake-support-number', answers: {}, findings: { reinstallAdvice: 'offer', reinstallReasons: ['date-uncertain'] } });
  assert.equal(step(offered, 'reinstall'), undefined);
  assert.match(step(offered, 'reinstall-offer').body, /^It is your choice, not our recommendation\. We offer it, because the date it began is not certain\. A fresh copy of Windows removes anything a check could have missed, and we keep your documents and photos\./);
  const plain = buildPlan({ typeId: 'fake-support-number', answers: {}, findings: { reinstallAdvice: 'offer' } });
  assert.match(step(plain, 'reinstall-offer').body, /^It is your choice, not our recommendation\. We offer it\. A fresh copy/);
  for (const advice of ['none', 'no-reason-found', undefined, null]) {
    const p = buildPlan({ typeId: 'fake-support-number', answers: {}, findings: { reinstallAdvice: advice } });
    assert.doesNotMatch(stepsText(p), /reinstall/i, String(advice));
    assert.deepEqual(p.problems, []);
  }
});

test('reinstall reasons: every reason id of the PC check has customer wording that fits the sentence', () => {
  const ids = [...ENGINE_REINSTALL_REASONS.recommend, ...ENGINE_REINSTALL_REASONS.offer];
  assert.deepEqual(Object.keys(plan.REINSTALL_REASONS).sort(), ids.slice().sort());
  for (const id of ids) {
    const text = plan.REINSTALL_REASONS[id];
    assert.match(text, /^[a-z]/, id + ' starts in lower case, because it finishes a sentence');
    assert.doesNotMatch(text, /[.!?]$/, id + ' has no full stop');
    assert.ok(words(text) <= 13, id + ' is short enough for two to fit');
    assert.doesNotMatch(text, /administrator|rootkit|trojan|persistence|registry|service\b/i, id + ' is in plain words');
  }
  // The longest pair still fits both steps.
  const longest = ids.slice().sort((x, y) => words(plan.REINSTALL_REASONS[y]) - words(plan.REINSTALL_REASONS[x])).slice(0, 2);
  for (const advice of ['recommend', 'offer']) {
    const p = buildPlan({ typeId: 'fake-support-number', answers: {}, findings: { reinstallAdvice: advice, reinstallReasons: longest } });
    const s = step(p, advice === 'recommend' ? 'reinstall' : 'reinstall-offer');
    assert.ok(words(s.body) <= STEP_WORD_LIMIT, advice + ' with the two longest reasons is ' + words(s.body) + ' words');
  }
});

test('phone involved: the provider PIN, call forwarding and the signs of a SIM swap; and have the device checked', () => {
  // A phone or tablet was used: have it checked. The mobile-number step is for when the number itself is at
  // risk (a code was seen or read out, or the scam is a SIM swap), not for every job with a phone in it.
  const deviceOnly = buildPlan({ typeId: 'bank-safe-account-call', answers: { phoneInvolved: true, seen: [], connected: 'no', paymentMethod: 'none' } });
  assert.deepEqual(stepIds(deviceOnly), ['phone-device', 'report']);
  const p = buildPlan({ typeId: 'bank-safe-account-call', answers: { phoneInvolved: true, seen: ['code'], connected: 'no', paymentMethod: 'none' } });
  assert.deepEqual(stepIds(p), ['bank-now', 'phone-number', 'phone-device', 'report']);
  const swap = buildPlan({ typeId: 'sim-swap-number-porting', answers: { phoneInvolved: false, seen: [], connected: 'no', paymentMethod: 'none' } });
  assert.ok(stepIds(swap).includes('phone-number'), 'a SIM swap always gets the mobile-number step');
  const s = step(p, 'phone-number');
  assert.match(s.body, /PIN or password on your account/);
  assert.match(s.body, /move your number to another SIM/);
  assert.match(s.body, /call forwarding is switched off/);
  assert.match(s.body, /'No service' where it normally works/);
  assert.match(step(p, 'phone-device').body, /do not use it for banking until it has been checked/);
  const no = buildPlan({ typeId: 'bank-safe-account-call', answers: { phoneInvolved: false, seen: [], connected: 'no', paymentMethod: 'none' } });
  assert.deepEqual(stepIds(no), ['report']);
});

test('photo ID seen: the protective registration step', () => {
  const p = buildPlan({ typeId: 'copycat-government-site', answers: { seen: ['photo-id'], connected: 'no', paymentMethod: 'none' } });
  const s = step(p, 'photo-id');
  assert.match(s.body, /Cifas Protective Registration/);
  assert.match(s.body, new RegExp(lib.getContact('cifas_web').value.replace('.', '\\.')));
  assert.match(s.body, /There is a fee/);
});

test('work use: their IT for an employer, the breach advice for their own business, both when it is not known which', () => {
  const p = (workUse) => buildPlan({ typeId: 'invoice-ceo-fraud', answers: { workUse, seen: [], connected: 'no', paymentMethod: 'none' } });
  assert.match(step(p('employer'), 'work-it').title, /employer's IT support/);
  assert.match(step(p('employer'), 'work-it').body, /ask them before anything is reinstalled/);
  const own = step(p('own-business'), 'business-breach');
  assert.match(own.body, /personal data breach/);
  assert.match(own.body, /Information Commissioner's Office, normally within 72 hours of finding out/);
  const either = step(p(true), 'work-check');
  assert.match(either.body, /tell their IT support/);
  assert.match(either.body, /Information Commissioner's Office, normally within 72 hours/);
  for (const off of [false, undefined, null]) assert.deepEqual(stepIds(p(off)), ['report']);
});

test('report: always there, names Report Fraud and Police Scotland, never the "without consent" rule', () => {
  for (const typeId of [...TYPE_IDS, plan.NOT_ON_LIST]) {
    const p = buildPlan({ typeId, answers: { paymentMethod: 'none', seen: [], connected: 'no' } });
    const s = step(p, 'report');
    assert.equal(s.title, 'Report what happened');
    assert.match(s.body, /Ring Report Fraud on 0300 123 2040 or go to reportfraud\.police\.uk\./);
    assert.match(s.body, /In Scotland, ring Police Scotland on 101\./);
    assert.doesNotMatch(s.body, /consent|did not agree|Action Fraud/i);
    assert.equal(s.bigNumber, '0300 123 2040');
  }
});

test('report: "you were misled" when they claimed to be somebody; a plainer line when nobody did', () => {
  const misled = buildPlan({ typeId: 'fake-support-number', answers: {} });
  assert.match(step(misled, 'report').body, /^You were misled about who you were dealing with, and you can report that\./);
  const threat = buildPlan({ typeId: 'sextortion-email', answers: {} });
  assert.match(step(threat, 'report').body, /^You can report this, whether or not any money was lost\./);
  const said = buildPlan({ typeId: 'sextortion-email', answers: { pretendedToBe: 'police-or-fraud-team' } });
  assert.match(step(said, 'report').body, /^You were misled/);
  const unknown = buildPlan({ typeId: plan.NOT_ON_LIST, answers: {} });
  assert.match(step(unknown, 'report').body, /^You can report this, whether or not any money was lost\./);
});

test('report: the Citizens Advice consumer helpline where the scam type names it, and for a card payment to a type not on the list', () => {
  const namesIt = TYPE_IDS.filter((id) => lib.getType(id).afterwards.some((s) => s.includes('{citizens_advice_phone}')));
  assert.ok(namesIt.includes('fake-support-number') && namesIt.length >= 3);
  for (const typeId of TYPE_IDS) {
    const body = step(buildPlan({ typeId, answers: {} }), 'report').body;
    if (namesIt.includes(typeId)) assert.match(body, /Citizens Advice consumer helpline on 0808 223 1133, which passes cases to Trading Standards\./, typeId);
    else assert.doesNotMatch(body, /Citizens Advice/, typeId);
  }
  assert.match(step(buildPlan({ typeId: plan.NOT_ON_LIST, answers: { paymentMethod: 'debit-card' } }), 'report').body, /Citizens Advice/);
  assert.doesNotMatch(step(buildPlan({ typeId: plan.NOT_ON_LIST, answers: { paymentMethod: 'bank-transfer' } }), 'report').body, /Citizens Advice/);
});

// ---------------------------------------------------------------------------
// 6. Not on the list, and type ids the library does not know
// ---------------------------------------------------------------------------

test('"Not on the list" gives a sensible general plan', () => {
  for (const typeId of [plan.NOT_ON_LIST, undefined, null, '']) {
    const input = {
      typeId,
      answers: { pretendedToBe: 'other', connected: 'yes', paymentMethod: 'credit-card', lossBand: '100-to-500', seen: ['card-number', 'email-open'], phoneInvolved: false, workUse: false },
      findings: { remoteToolFound: true, reinstallAdvice: 'none' },
    };
    const p = buildPlan(input);
    assert.deepEqual(p.problems, [], String(typeId));
    assert.equal(p.typeId, null);
    assert.equal(p.typeKnown, false);
    assert.equal(p.notOnList, true);
    assert.deepEqual(stepIds(p), ['card-dispute', 'email-password', 'report']);
    assert.match(step(p, 'card-dispute').body, /As it was a credit card and over 100 pounds, also ask about Section 75\./);
    assert.equal(p.howItWorks.title, 'How scams like this work');
    assert.equal(p.howItWorks.steps.length, 4);
    assert.equal(p.howToSpot.length, 4);
    assert.equal(p.nextTime.length, 4);
    assert.match(p.nextTime[0], /Ring us first on 01923 549008\./);
    assert.equal(p.nextTime[1], lib.fill(lib.getRemoteAccessRule()), 'the library\'s own remote access rule, with the shop exception');
    assert.match(p.nextTime[1], /exception/);
    assert.match(p.nextTime[2], /For your bank, ring 159\./);
    assert.deepEqual(p.alsoForThisScam, []);
    assert.match(p.warning.body, /up front/);
    assert.equal(p.safePhrase.include, true);
    assertPlanShape(p, input, 'not on the list');
    assertFilled(p, 'not on the list');
    assertNoBanned(p, 'not on the list');
    assertOnlyContactNumbers(p, 'not on the list');
  }
});

test('a type id the library does not know gives the same general plan and says so in problems', () => {
  for (const typeId of ['a-type-from-a-newer-library', 'FAKE SUPPORT', '../../etc', 42, {}, ['fake-support-number']]) {
    const answers = { connected: 'yes', paymentMethod: 'bank-transfer', lossBand: 'over-5000', seen: ['bank-login'] };
    const p = buildPlan({ typeId, answers });
    assert.deepEqual(p.problems, ['typeId'], String(typeId));
    assert.equal(p.typeId, null);
    assert.equal(p.notOnList, true);
    assert.deepEqual(stepIds(p), ['bank-now', 'passwords', 'report']);
    assert.equal(p.howItWorks.title, 'How scams like this work');
    const same = buildPlan({ typeId: plan.NOT_ON_LIST, answers });
    assert.deepEqual({ ...p, problems: [] }, same);
  }
});

test('no answers at all still gives a plan: report, the bank reminder, the warning, the type text', () => {
  for (const input of [{ typeId: 'microsoft-cold-call' }, { typeId: 'microsoft-cold-call', answers: {}, findings: {} }]) {
    const p = buildPlan(input);
    assert.deepEqual(stepIds(p), ['report']);
    assert.equal(p.youToldUs.text, 'Someone rang you.', 'only what the type itself says about how it began');
    assert.notEqual(p.bankReminder, null);
    assert.match(p.warning.body, /up front/);
    // With no interview, the type's own afterwards lines are kept, apart from what the report step and the warning say.
    assert.ok(p.alsoForThisScam.some((s) => /Ring your bank on 159/.test(s)));
    assert.ok(!p.alsoForThisScam.some((s) => /Report it to Report Fraud/.test(s)));
    assert.ok(!p.alsoForThisScam.some((s) => /Have the PC checked/.test(s)));
  }
  for (const input of [undefined, null, {}, 'x', 7, []]) {
    const p = buildPlan(input);
    assert.deepEqual(stepIds(p), ['report']);
    assert.equal(p.youToldUs.text, '');
    assert.equal(p.notOnList, true);
  }
});

// ---------------------------------------------------------------------------
// 7. "You told us"
// ---------------------------------------------------------------------------

test('you told us: who they said they were, by name when one was typed, by kind when not', () => {
  const told = (answers, typeId) => buildPlan({ typeId: typeId || plan.NOT_ON_LIST, answers }).youToldUs;
  assert.equal(told({ pretendedToBe: 'device-maker', pretendedName: 'HP' }).text, 'They said they were from HP.');
  assert.equal(told({ pretendedToBe: 'device-maker' }).text, 'They said they were the helpline for the maker of your printer or computer.');
  assert.equal(told({ pretendedToBe: 'bank', pretendedName: 'Barclays' }).text, 'They said they were from Barclays.');
  assert.equal(told({ pretendedName: 'Marks & Spencer' }).text, 'They said they were from Marks & Spencer.');
  assert.equal(told({ pretendedToBe: 'family-or-friend', pretendedName: 'Alex' }).text, 'They said they were a relative or a friend.', 'a name does not fit here, so it is not printed');
  assert.equal(told({ pretendedToBe: 'nobody' }).text, '');
  assert.equal(told({ pretendedToBe: 'not-known' }).text, '');
  assert.equal(told({ pretendedToBe: 'other' }).text, '');
  // Every "who" in the library's list has wording, or is one of the three that are left out on purpose.
  for (const id of WHO_IDS) {
    const text = told({ pretendedToBe: id }).text;
    if (['nobody', 'not-known', 'other'].includes(id)) assert.equal(text, '', id);
    else assert.match(text, /^(?:They said they|It was someone)/, id);
  }
});

test('you told us: how it began comes from the answer, or from the type when it has one usual way', () => {
  const told = (typeId, answers) => buildPlan({ typeId, answers }).youToldUs.text;
  assert.equal(told('microsoft-cold-call', {}), 'Someone rang you.');
  assert.equal(told('fake-support-number', {}), 'You searched online and rang a number, or used a website, shown in the results.');
  assert.equal(told('bank-safe-account-call', {}), '', 'this type starts in more than one way, so nothing is assumed');
  assert.equal(told('bank-safe-account-call', { channel: 'text' }), 'A text message arrived.');
  assert.equal(told('microsoft-cold-call', { channel: 'popup' }), 'A warning appeared on your screen.', 'the answer wins over the type');
  for (const id of CHANNEL_IDS) {
    const text = told(plan.NOT_ON_LIST, { channel: id });
    if (id === 'not-known') assert.equal(text, '', id);
    else if (id === 'other') assert.equal(text, 'It began in some other way.', 'every answer the library has is said, never dropped without a word');
    else assert.ok(text.length > 10, id);
  }
});

test('you told us: connected, paid, the loss band, what was seen, phone and work', () => {
  const told = (answers) => buildPlan({ typeId: plan.NOT_ON_LIST, answers }).youToldUs.text;
  assert.equal(told({ connected: 'yes' }), 'They connected to this computer, or something was installed at their request.');
  assert.equal(told({ connected: 'no' }), 'Nobody connected to this computer and nothing was installed for them.');
  assert.equal(told({ connected: 'not-sure' }), 'You are not sure whether they connected to this computer or installed anything.');
  for (const id of PAYMENT_IDS) assert.ok(told({ paymentMethod: id }).length > 10, 'payment ' + id + ' has wording');
  assert.equal(told({ paymentMethod: 'none', lossBand: 'none' }), 'No money was paid.', 'not said twice');
  assert.equal(told({ paymentMethod: 'credit-card', lossBand: '100-to-500' }), 'You paid by credit card. The amount was between 100 and 500 pounds.');
  assert.equal(told({ paymentMethod: ['bank-transfer', 'gift-cards'], lossBand: 'over-5000' }), 'Money left your account by bank transfer. You paid with gift cards. The amount was more than 5,000 pounds.');
  // "None" or "not known" beside a real way of paying is dropped; a way given twice, or "card" beside the kind of card, is said once.
  assert.equal(told({ paymentMethod: ['not-known', 'none', 'debit-card'], lossBand: 'under-100' }), 'You paid by debit card. The amount was under 100 pounds.');
  assert.equal(told({ paymentMethod: ['credit-card', 'credit-card', 'card'], lossBand: '100-to-500' }), 'You paid by credit card. The amount was between 100 and 500 pounds.');
  assert.equal(told({ lossBand: 'not-said' }), '', 'a customer who would rather not say is not quoted');
  for (const id of LOSS_IDS) if (id !== 'not-said') assert.ok(told({ lossBand: id }).length > 10, 'loss band ' + id + ' has wording');
  assert.equal(told({ seen: [] }), 'They did not see or get a card number, a bank log-in, a code or photo ID.');
  assert.equal(told({ seen: ['card-number', 'bank-login', 'code', 'photo-id'] }), 'They saw or were given your card number, your bank log-in, a code sent to your phone and a photo of your ID.');
  assert.equal(told({ seen: ['code'] }), 'They saw or were given a code sent to your phone. You did not give bank log-in details.');
  assert.equal(told({ seen: ['email-open'] }), 'They did not see or get a card number, a bank log-in, a code or photo ID. Your email was open at the time.');
  assert.equal(told({ phoneInvolved: true }), 'A phone or tablet was used as well: something was installed on it, its screen was shared, or a code came to it.');
  assert.equal(told({ phoneInvolved: false }), '', 'nothing is said when no phone or tablet was used (the call itself was on a phone, so "none was involved" read wrongly)');
  assert.equal(told({ workUse: 'employer' }), 'This computer is also used for work.');
  assert.equal(told({ workUse: 'own-business' }), 'This computer is used for your own business.');
  assert.equal(told({ workUse: true }), 'This computer is used for work or a business.');
  assert.equal(told({ workUse: false }), '');
});

test('you told us: one short paragraph, in the order the questions are asked, with neutral verbs and no blame', () => {
  const answers = { pretendedToBe: 'retailer', pretendedName: 'Amazon', connected: 'yes', paymentMethod: 'bank-transfer', lossBand: 'over-5000', seen: ['bank-login', 'code', 'email-open', 'card-number', 'photo-id'], phoneInvolved: true, workUse: 'own-business' };
  const told = buildPlan({ typeId: 'amazon-prime-refund-call', answers }).youToldUs;
  assert.deepEqual(told.sentences.map((s) => s.id), ['started', 'who', 'connected', 'paid-bank-transfer', 'loss', 'seen', 'email-open', 'phone', 'work']);
  assert.equal(told.text, told.sentences.map((s) => s.text).join(' '));
  assert.ok(words(told.text) <= 100, 'the fullest paragraph is ' + words(told.text) + ' words');   // 96 since the phone sentence says what "used" means
  // Every wording in the tables is free of blame.
  const blame = BANNED_IN_AUTHORED[0][0];
  const tables = [I.TOLD_US_STARTED, I.TOLD_US_CONNECTED, I.TOLD_US_PAID, I.TOLD_US_LOSS, I.TOLD_US_SEEN, I.TOLD_US_PHONE, I.TOLD_US_WORK, I.TOLD_US_WHO];
  for (const s of allStrings(tables).concat([I.TOLD_US_SEEN_LIST, I.TOLD_US_SEEN_NOTHING, I.TOLD_US_NO_BANK_LOGIN, I.TOLD_US_EMAIL_OPEN])) {
    assert.doesNotMatch(s, blame, s);
    assert.doesNotMatch(s, /scam|fraud(?! team)|trick|victim|criminal/i, 'facts only: ' + s);
  }
});

// ---------------------------------------------------------------------------
// 8. Answers that are wrong, odd or hostile
// ---------------------------------------------------------------------------

test('bad answers are left out, named in problems by field only, and never printed', () => {
  const secret = 'Sam Carter 07700 900123 sam@example.test';
  const input = {
    typeId: 'fake-support-number',
    answers: {
      pretendedToBe: secret, pretendedName: secret, channel: 5, connected: 'maybe', paymentMethod: ['debit-card', secret], lossBand: '99 pounds',
      seen: ['card-number', secret, 7], phoneInvolved: 'yes', workUse: 'sometimes', somethingElse: secret,
    },
    findings: { remoteToolFound: 'yes', reinstallAdvice: secret, reinstallReasons: ['malware-found', secret], savedPasswords: -1, bankSiteSeen: {} },
  };
  const p = buildPlan(input);
  assert.deepEqual(p.problems.slice().sort(), [
    'answers.channel', 'answers.connected', 'answers.lossBand', 'answers.paymentMethod', 'answers.phoneInvolved', 'answers.pretendedName',
    'answers.pretendedToBe', 'answers.seen', 'answers.workUse',
    'findings.bankSiteSeen', 'findings.reinstallAdvice', 'findings.reinstallReasons', 'findings.remoteToolFound', 'findings.savedPasswords',
  ]);
  const everything = JSON.stringify(p);
  for (const bit of ['Sam', 'Carter', '07700', '900123', 'example.test', '99 pounds', 'sometimes', 'maybe']) assert.ok(!everything.includes(bit), 'the plan repeats "' + bit + '"');
  // The good parts of the same answers are still used.
  assert.deepEqual(stepIds(p), ['card-dispute', 'report']);
  assert.match(p.youToldUs.text, /You paid by debit card\./);
  assertFilled(p, 'bad answers');
});

test('a typed company name is printed only when it is short and plain', () => {
  const who = (pretendedName) => buildPlan({ typeId: plan.NOT_ON_LIST, answers: { pretendedToBe: 'tech-company', pretendedName } });
  for (const ok of ['HP', 'Microsoft', 'BT', 'Marks & Spencer', "Sainsbury's", 'Hewlett-Packard', '  Sky  ', 'O2']) {
    const p = who(ok);
    assert.equal(p.youToldUs.text, 'They said they were from ' + ok.trim() + '.');
    assert.deepEqual(p.problems, []);
  }
  // Line breaks and runs of spaces become one space.
  assert.equal(who('HP\n  Support').youToldUs.text, 'They said they were from HP Support.');
  for (const bad of ['hp-support.example', 'ring 0800 123 4567', 'HP {bank_159}', '<b>HP</b>', 'x'.repeat(31), 'HP; Support', '{shop_phone}', 'a@b', '4567', 'HP 12345', 7, {}, ['HP']]) {
    const p = who(bad);
    assert.equal(p.youToldUs.text, 'They said they were from a well-known technology company.', String(bad));
    assert.deepEqual(p.problems, ['answers.pretendedName']);
    assertFilled(p, 'name');
  }
  for (const empty of ['', null, undefined]) assert.deepEqual(who(empty).problems, []);
});

test('answers and findings that are not objects do not throw', () => {
  for (const junk of ['x', 7, [], true]) {
    const p = buildPlan({ typeId: 'fake-support-number', answers: junk, findings: junk });
    assert.deepEqual(p.problems, ['answers', 'findings']);
    assert.deepEqual(stepIds(p), ['report']);
  }
});

test('pure: the same input gives the same plan, and the input is not changed', () => {
  for (const sc of fixture.scenarios) {
    const input = deepFreeze(JSON.parse(JSON.stringify(sc.input)));
    const first = buildPlan(input);
    const second = buildPlan(input);
    assert.deepEqual(first, second);
    assert.notEqual(first, second);
    assert.deepEqual(input, sc.input);
    // A plan is plain data: it survives being sent as JSON.
    assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
    // Changing one plan does not change the next, or the tables.
    first.whatToDoNow[0].title = 'changed';
    first.nextTime.push('changed');
    assert.notEqual(buildPlan(input).whatToDoNow[0].title, 'changed');
    assert.equal(buildPlan(input).nextTime.length, second.nextTime.length);
  }
});

test('pure: the two modules do no I/O, read no clock and need nothing but the library', () => {
  for (const name of ['advice-plan.js', 'safe-phrase.js']) {
    const src = fs.readFileSync(path.join(LIB_DIR, name), 'utf8');
    assert.match(src, /^'use strict';/);
    const required = [...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]).sort();
    assert.deepEqual(required, name === 'advice-plan.js' ? ['./library', './safe-phrase'] : ['./library']);
    assert.doesNotMatch(src, /\bDate\b|Math\.random|process\.|console\.|setTimeout|\bfetch\(|ipcMain|ipcRenderer|electron/, name);
    assert.match(src, /^[\x09\x0A\x20-\x7E]*$/, name + ' is plain ASCII');
  }
});

// ---------------------------------------------------------------------------
// 9. The tables themselves
// ---------------------------------------------------------------------------

test('tables: every rule names facts that exist, has an id, a rank, a title, a body and an "also" form', () => {
  const facts = new Set(FACTS.map(([name]) => name));
  assert.equal(facts.size, FACTS.length, 'a fact is listed twice');
  const ids = new Set();
  for (const r of STEP_RULES) {
    assert.match(r.id, /^[a-z]+(?:-[a-z]+)*$/);
    assert.ok(!ids.has(r.id), r.id + ' is listed twice'); ids.add(r.id);
    assert.ok(Number.isInteger(r.rank) && r.rank > 0, r.id);
    assert.ok(facts.has(r.when.replace(/^!/, '')), r.id + ': "when" names the fact ' + r.when);
    assert.ok(r.title && r.title.length <= 60, r.id);
    assert.ok(Array.isArray(r.body) && r.body.length >= 1, r.id);
    for (const line of r.body) {
      if (typeof line === 'string') continue;
      assert.ok(Array.isArray(line) && line.length === 2 && typeof line[1] === 'string', r.id + ': a conditional line is [fact, sentence]');
      assert.ok(facts.has(line[0].replace(/^!/, '')), r.id + ': a line names the fact ' + line[0]);
    }
    assert.ok(typeof r.also === 'string' && /^[a-z]/.test(r.also) && !/[.!?]$/.test(r.also), r.id + ': the "also" form starts with a verb and has no full stop');
    assert.ok(words(lib.fill(r.also)) <= 10, r.id + ': the "also" form is short');
    if (r.number) assert.ok(lib.getContact(r.number), r.id + ': the big number is a contact');
  }
  assert.ok(!ids.has('also'));
  // Always a full step, never folded into the "Also" line: the password steps, our own recommendation, the report.
  assert.deepEqual(STEP_RULES.filter((r) => r.pinned).map((r) => r.id), ['email-password', 'passwords', 'reinstall', 'report']);
  // The first to be folded when a job has more than seven.
  assert.deepEqual(STEP_RULES.filter((r) => r.mergeFirst).map((r) => r.id), ['wallet-dispute', 'gift-cards', 'crypto']);
  assert.ok(Object.isFrozen(STEP_RULES) && STEP_RULES.every((r) => Object.isFrozen(r) && Object.isFrozen(r.body)), 'the table cannot be changed by other code');
  assert.ok(Object.isFrozen(FACTS));
});

test('tables: no text has a raw phone number or web address, a banned phrase, or anything but plain ASCII', () => {
  const contacts = lib.getContacts();
  const texts = [];
  for (const r of STEP_RULES) { texts.push(r.title, r.also); for (const line of r.body) texts.push(typeof line === 'string' ? line : line[1]); }
  texts.push(...Object.values(plan.REINSTALL_REASONS));
  for (const key of ['how_it_works', 'signs', 'next_time']) texts.push(...plan.GENERIC_TYPE[key].filter((s) => s !== '[remote_access_rule]'));
  texts.push(plan.GENERIC_TYPE.title, plan.SHOP_EXCEPTION, plan.FACTS_PAGE.title, plan.FACTS_PAGE.intro, ...plan.FACTS_PAGE.fields.map((f) => f.label));
  texts.push(...allStrings([I.TOLD_US_STARTED, I.TOLD_US_WHO, I.TOLD_US_CONNECTED, I.TOLD_US_PAID, I.TOLD_US_LOSS, I.TOLD_US_SEEN, I.TOLD_US_PHONE, I.TOLD_US_WORK]));
  texts.push(I.TOLD_US_SEEN_LIST, I.TOLD_US_SEEN_NOTHING, I.TOLD_US_NO_BANK_LOGIN, I.TOLD_US_EMAIL_OPEN, I.WARNING_LEAD, I.WARNING_FALLBACK, I.BANK_REMINDER.title, I.BANK_REMINDER.body, I.ALSO_STEP.title);
  assert.ok(texts.length > 200);
  for (const t of texts) {
    // [because], [name] and [list] are this module's own markers; put a word in their place for the check.
    assert.deepEqual(lib.checkText(t.replace(/\[[a-z_]+\]/g, 'x'), contacts), [], 'library text rules: ' + t);
  }
  // The library's own checker would catch these if they crept into a table.
  assert.ok(lib.checkText('Ring Report Fraud on 0300 123 2040.', contacts).length > 0);
  assert.ok(lib.checkText('Go to reportfraud.police.uk today.', contacts).length > 0);
  assert.ok(lib.checkText('Tell Action Fraud.', contacts).length > 0);
});

test('tables: the general "not on the list" text fits the library\'s own limits for a scam type', () => {
  const g = plan.GENERIC_TYPE;
  const within = (n, [lo, hi]) => n >= lo && n <= hi;
  assert.ok(within(g.how_it_works.length, lib.LIMITS.howItWorks));
  assert.ok(within(g.signs.length, lib.LIMITS.signs));
  assert.ok(within(g.next_time.length, lib.LIMITS.nextTime));
  for (const s of g.how_it_works) assert.ok(s.length <= lib.LIMITS.step, s);
  for (const s of g.signs) assert.ok(s.length <= lib.LIMITS.sign, s);
  for (const s of g.next_time) assert.ok(s.length <= lib.LIMITS.next, s);
  assert.ok(g.title.length <= lib.LIMITS.title);
});

// ---------------------------------------------------------------------------
// 10. The shop exception
// ---------------------------------------------------------------------------

test('shop exception: a "nobody needs to connect" line always carries the exception for our own support', () => {
  const EXC = plan.SHOP_EXCEPTION;
  const add = [
    'Never let anyone who rang you connect to your computer.',
    'No real company needs to connect to your computer',
    'No genuine bank needs remote access to your PC.',
    'Nobody who rings you out of the blue gets onto your computer.',
    'Do not let anyone share your screen or take control of your phone!',
    'No one needs remote control of your computer to give you a refund.',
  ];
  for (const line of add) {
    const out = plan.withShopException(line);
    assert.ok(out.startsWith(line.replace(/\s+$/, '')), line);
    assert.ok(out.endsWith(EXC), line);
    assert.doesNotMatch(out, /\.\.|!\.|[a-z] The one/, 'joined cleanly: ' + out);
    assert.equal(plan.withShopException(out), out, 'not added twice');
  }
  const leave = [
    'Never let anyone who rang you connect to your computer. The one exception is us, when you asked for help and were expecting the call.',
    'Never let anyone who is not us connect to your computer, unless you rang them on a number you already trusted.',
    'Never share your screen with, or install anything for, someone selling an investment.',
    'Cancelling a real subscription never needs anyone to connect to your computer.',
    'They want to connect to your PC before they have asked what is wrong.',
    'Amazon told Which? it will never ask for remote access to your device or for payment outside its website.',
    'Do not let them connect \'one last time\' to process a refund or cancellation.',
    'Ring us first.',
  ];
  for (const line of leave) assert.equal(plan.withShopException(line), line);
  assert.equal(plan.withShopException(undefined), undefined);
});

test('shop exception: every line the shipped library puts on a report already has it, so nothing is added twice', () => {
  for (const typeId of TYPE_IDS) {
    const p = buildPlan({ typeId, answers: {} });
    const lines = [...p.howItWorks.steps, ...p.howToSpot, ...p.nextTime, ...p.alsoForThisScam];
    for (const line of lines) {
      assert.equal(plan.withShopException(line), line, typeId + ': ' + line);
      assert.ok(line.split(plan.SHOP_EXCEPTION).length <= 2, typeId + ': the exception is on a line twice');
    }
  }
});

// A copy of the shipped library with one type's text changed, loaded the same
// way the app loads it (through the library's own checks).
function libraryWith(change) {
  const files = {};
  for (const key of Object.keys(lib.FILES)) files[lib.FILES[key]] = JSON.parse(fs.readFileSync(path.join(LIB_DIR, lib.FILES[key]), 'utf8'));
  change(files);
  return lib.createLibrary({ dir: '/nowhere', readFile: (p) => JSON.stringify(files[path.basename(p)]) });
}

test('shop exception: a library line that lacks it gets it on the report', () => {
  const change = (t) => {
    t.next_time[1] = 'Never let anyone who rang you connect to your computer.';
    t.signs[0] = 'Nobody from a software company needs remote access to your PC.';
  };
  // The library's own checks now refuse both lines, so such a library never loads ...
  const refused = libraryWith((files) => change(files['scam-types.json'].types.find((x) => x.id === 'microsoft-cold-call')));
  assert.throws(() => refused.load(), /without the exception for support you chose/);
  // ... and the report keeps its own net all the same, shown here with a stand-in library that skips those checks.
  const changed = JSON.parse(JSON.stringify(lib.getType('microsoft-cold-call')));
  change(changed);
  const other = Object.assign({}, lib, { getType: (id) => (id === 'microsoft-cold-call' ? changed : lib.getType(id)) });
  const p = buildPlan({ typeId: 'microsoft-cold-call', answers: {} }, { library: other });
  assert.equal(p.nextTime[1], 'Never let anyone who rang you connect to your computer. ' + plan.SHOP_EXCEPTION);
  assert.equal(p.howToSpot[0], 'Nobody from a software company needs remote access to your PC. ' + plan.SHOP_EXCEPTION);
});

test('a different library can be passed in: its contacts are the ones printed', () => {
  const other = libraryWith((files) => {
    files['contacts.json'].contacts.find((c) => c.id === 'shop_phone').value = '01632 960123';
  });
  const p = buildPlan(fixture.scenarios[0].input, { library: other });
  assert.match(p.nextTime[0], /01632 960123/);
  assert.doesNotMatch(JSON.stringify(p), /01923/);
  assertFilled(p, 'other library');
});

// ---------------------------------------------------------------------------
// 11. The warning
// ---------------------------------------------------------------------------

test('warning: the recovery-scam warning is on every plan, whatever the type, answers or options', () => {
  const j1 = lib.getAdvice('j1');
  const inputs = [undefined, {}, { typeId: plan.NOT_ON_LIST }, { typeId: 'nope' }, ...TYPE_IDS.map((typeId) => ({ typeId })), ...fixture.scenarios.map((s) => s.input)];
  for (const input of inputs) {
    for (const options of [undefined, { safePhraseCards: false }]) {
      const p = buildPlan(input, options);
      assert.equal(p.warning.id, 'recovery-scam');
      assert.equal(p.warning.lead, 'Watch out for a second call.');
      assert.equal(p.warning.body, lib.fill(j1.report));
      assert.match(p.warning.body, /Nobody genuine charges up front to get your money back\./);
    }
  }
  assert.deepEqual(lib.getReportAlways(), ['j1']);
});

test('warning: if a library had no "always" advice to draw on, the built-in wording is used', () => {
  const bare = Object.assign({}, lib, { getReportAlways: () => [] });
  const p = buildPlan({ typeId: 'fake-support-number' }, { library: bare });
  assert.equal(p.warning.adviceId, null);
  assert.match(p.warning.body, /Nobody genuine charges up front to get your money back\./);
});

// ---------------------------------------------------------------------------
// 12. "Also, for this kind of scam"
// ---------------------------------------------------------------------------

test('also for this scam: the type\'s own steps, without repeating what the steps above say', () => {
  const busy = { connected: 'yes', paymentMethod: 'bank-transfer', lossBand: '500-to-5000', seen: ['card-number', 'bank-login', 'email-open'], phoneInvolved: true };
  const quiet = { connected: 'no', paymentMethod: 'none', lossBand: 'none', seen: [], phoneInvolved: false };
  for (const typeId of TYPE_IDS) {
    for (const answers of [busy, quiet]) {
      const p = buildPlan({ typeId, answers });
      const text = p.alsoForThisScam.join(' | ');
      assert.doesNotMatch(text, /Have the PC checked/, typeId + ': the PC is being checked on this job');
      assert.doesNotMatch(text, /(?:charges|fee) up front/, typeId + ': the warning says it');
      assert.doesNotMatch(text, /safe phrase/i, typeId + ': the cards say it');
      assert.doesNotMatch(text, /^Report it to Report Fraud|\| Report it to Report Fraud/, typeId + ': the report step says it');
      assert.doesNotMatch(text, /change the password for your email first/, typeId + ': a password step says it, or the answers ruled it out');
      assert.doesNotMatch(text, /reimburs/, typeId + ': the bank step says it, or the answers ruled it out');
      for (const line of p.alsoForThisScam) assert.ok(lib.getType(typeId).afterwards.map((s) => lib.fill(s)).includes(line), typeId + ': a line that is not the type\'s own');
    }
  }
  const lines = (typeId, answers) => buildPlan({ typeId, answers }).alsoForThisScam;
  assert.deepEqual(lines('broadband-provider-call', busy), ['Tell your real provider, using the number on your bill.']);
  assert.deepEqual(lines('fake-antivirus-renewal-invoice', busy), ['Forward the email to report@phishing.gov.uk. Keep it until your bank has what it needs, then delete it.']);
  assert.deepEqual(lines('sim-swap-number-porting', busy), ['Change the password on your email and bank. Where you can, switch security codes from text message to an app on your phone.']);
  // A line that also gives a contact the steps do not (the FCA) is kept whole.
  assert.ok(lines('investment-crypto-account-manager', busy).some((s) => s.startsWith('Tell the Financial Conduct Authority on 0800 111 6768.')));
  // The interview does not ask whether they bank on this PC, so that line is kept when no bank step is on the page ...
  assert.ok(lines('clickfix-paste-command', quiet).some((s) => s.startsWith('If you use online banking on that PC, tell your bank on 159')));
  // ... and left out when the bank step is.
  assert.ok(!lines('clickfix-paste-command', busy).some((s) => /online banking/.test(s)));
  // A warning about a follow-up call is not the same as "ring your bank", so it is kept either way.
  assert.ok(lines('parcel-delivery-text', busy).some((s) => /fake 'bank fraud team'/.test(s)));
  assert.ok(lines('parcel-delivery-text', quiet).some((s) => /fake 'bank fraud team'/.test(s)));
});

test('also for this scam: with the safe phrase cards switched off, the type\'s own safe phrase line is kept', () => {
  const on = buildPlan({ typeId: 'hi-mum-hi-dad', answers: {} });
  const off = buildPlan({ typeId: 'hi-mum-hi-dad', answers: {} }, { safePhraseCards: false });
  assert.ok(!on.alsoForThisScam.some((s) => /safe phrase/i.test(s)));
  assert.ok(off.alsoForThisScam.some((s) => /Agree a family safe phrase for next time\./.test(s)));
});

// ---------------------------------------------------------------------------
// 13. Facts for the bank or the police
// ---------------------------------------------------------------------------

test('bank and police facts page: labels only, chosen to fit the job', () => {
  const p = buildPlan(fixture.scenarios[0].input);
  assert.equal(p.bankPoliceFacts.title, 'Facts for your bank or the police');
  assert.match(p.bankPoliceFacts.intro, /^Hand over this page if they ask what happened\./);
  assert.deepEqual(p.bankPoliceFacts.fields.map((f) => f.id), ['remote-tool', 'remote-computer', 'sessions', 'source-website', 'payment-page', 'number-you-rang', 'amount-how-paid']);
  for (const f of p.bankPoliceFacts.fields) {
    assert.deepEqual(Object.keys(f).sort(), ['id', 'label', 'source'], 'a label and where its value comes from, never a value');
    assert.ok(['records', 'by-hand'].includes(f.source));
    assert.ok(f.label.length <= 60);
  }
  // A call that came in: the number that rang, not a website.
  const rang = buildPlan(fixture.scenarios[1].input).bankPoliceFacts;
  assert.deepEqual(rang.fields.map((f) => f.id), ['remote-tool', 'remote-computer', 'sessions', 'bank-website', 'number-that-rang', 'amount-how-paid']);
  // Suggested only when money or bank details were involved, or a remote-control program was found.
  const quiet = buildPlan({ typeId: 'scareware-popup', answers: { connected: 'no', paymentMethod: 'none', seen: [] }, findings: { remoteToolFound: false } });
  assert.equal(quiet.bankPoliceFacts.suggested, false);
  assert.equal(buildPlan({ typeId: 'scareware-popup', answers: {}, findings: { remoteToolFound: true } }).bankPoliceFacts.suggested, true);
  assert.equal(buildPlan({ typeId: 'scareware-popup', answers: { paymentMethod: 'gift-cards' } }).bankPoliceFacts.suggested, true);
  // No exact sum, name or phrase is ever carried: the page has no values at all.
  assert.doesNotMatch(JSON.stringify(p.bankPoliceFacts), /"value"/);
});

// ---------------------------------------------------------------------------
// 14. Safe phrase cards
// ---------------------------------------------------------------------------

test('safe phrase: two different cards, on every report by default', () => {
  const sp = safePhrase.buildSafePhrase();
  assert.equal(sp.include, true);
  assert.equal(sp.includeRule, 'always');
  assert.match(sp.intro, /face to face/);
  assert.equal(sp.walletCard.id, 'wallet');
  assert.equal(sp.walletCard.cutLabel, 'For your wallet or purse');
  assert.equal(sp.walletCard.title, 'Our family safe phrase');
  assert.equal(sp.homeCard.id, 'home');
  assert.equal(sp.homeCard.cutLabel, 'To keep at home');
  assert.equal(sp.homeCard.title, 'Keeping it safe');
  // The wallet card: the steps, and no line for the phrase.
  assert.deepEqual(sp.walletCard.writeIn, []);
  const wallet = sp.walletCard.lines.join(' ');
  assert.match(wallet, /On a call, ask: 'What is our safe phrase\?'/);
  assert.match(wallet, /If they cannot say it, hang up\./);
  // The phrase is never asked for, or given, in writing: a text or a message is answered by ringing.
  assert.match(wallet, /If it is a text or a message, do not ask for the phrase there\. Ring them on the number you already have\./);
  assert.match(wallet, /After a call, ring them back on the number you already have\./);
  assert.match(wallet, /No phrase, no money\./);
  assert.doesNotMatch(wallet, /phrase is\b|_{3,}/i);
  // The home card: one label for a blank line, and the rules for keeping it.
  assert.deepEqual(sp.homeCard.writeIn, ['Our phrase is:']);
  const home = sp.homeCard.lines.join(' ');
  assert.match(home, /Never put it in a text, an email, WhatsApp or Facebook\./);
  assert.match(home, /The person asking for help says the phrase\./);
  assert.match(home, /Keep this card at home\./);
  assert.equal(sp.homeCard.footer, null);
  // The rules for whoever builds the page.
  assert.ok(sp.rules.some((r) => /never stores, shows or prints a safe phrase/.test(r)));
  assert.ok(sp.rules.some((r) => /face to face\. Never send it by text/.test(r)));
  for (const s of allStrings(sp)) assert.doesNotMatch(s, /[{}]/);
  // The same cards are on a plan.
  assert.deepEqual(buildPlan(fixture.scenarios[0].input).safePhrase, sp);
});

test('safe phrase: the owner can switch the cards off, and the wallet footer is off unless asked for', () => {
  assert.equal(safePhrase.buildSafePhrase({ include: false }).include, false);
  assert.equal(buildPlan({ typeId: 'fake-support-number' }, { safePhraseCards: false }).safePhrase.include, false);
  assert.equal(buildPlan({ typeId: 'fake-support-number' }, { safePhraseCards: true }).safePhrase.include, true);
  assert.equal(buildPlan({ typeId: 'fake-support-number' }, {}).safePhrase.include, true);
  // Switched off, the wording is still returned, so the cards can be printed on their own from the library.
  assert.equal(safePhrase.buildSafePhrase({ include: false }).walletCard.lines.length, 6);
  // The footer was not on the sample the owner approved.
  assert.equal(safePhrase.buildSafePhrase().walletCard.footer, null);
  assert.equal(buildPlan({ typeId: 'fake-support-number' }).safePhrase.walletCard.footer, null);
  const withFooter = safePhrase.buildSafePhrase({ walletFooter: true }).walletCard.footer;
  assert.equal(withFooter, 'Worried about a call? Bank: ring 159. Computer: ring Technical Merritt on 01923 549008.');
  assert.equal(buildPlan({ typeId: 'fake-support-number' }, { walletFooter: true }).safePhrase.walletCard.footer, withFooter);
});

test('safe phrase: nothing takes a phrase, so nothing can print one', () => {
  const phrase = 'purple teapot gravel';
  const sp = safePhrase.buildSafePhrase({ phrase, safePhrase: phrase, writeIn: [phrase], lines: [phrase], include: true });
  assert.ok(!JSON.stringify(sp).includes('teapot'));
  const p = buildPlan({ typeId: 'voice-clone-family-emergency', answers: { phrase, safePhrase: phrase, seen: [phrase], workUse: phrase }, findings: { phrase, reinstallReasons: [phrase] } }, { phrase, safePhrase: phrase });
  assert.ok(!JSON.stringify(p).includes('teapot'));
  // Neither module has a parameter or field for one.
  for (const name of ['advice-plan.js', 'safe-phrase.js']) {
    const src = fs.readFileSync(path.join(LIB_DIR, name), 'utf8');
    assert.doesNotMatch(src, /opts\.phrase|o\.phrase|options\.phrase|answers\.phrase|src\.phrase/, name);
  }
});

test('safe phrase: card wording that would hold a phrase, or put the line on the wallet card, is refused', () => {
  const real = lib.getSafePhrase();
  const fake = (change) => {
    const sp = JSON.parse(JSON.stringify(real));
    change(sp);
    return Object.assign({}, lib, { getSafePhrase: () => sp });
  };
  assert.throws(() => safePhrase.buildSafePhrase({ library: fake((sp) => { sp.wallet_card.lines.push('Our phrase is: ____________'); }) }), /wallet card must not have a line for the phrase/);
  assert.throws(() => safePhrase.buildSafePhrase({ library: fake((sp) => { sp.wallet_card.title = 'Our phrase is on the back'; }) }), /wallet card/);
  assert.throws(() => safePhrase.buildSafePhrase({ walletFooter: true, library: fake((sp) => { sp.wallet_card.footer = 'Phrase: ______'; }) }), /wallet card/);
  assert.throws(() => safePhrase.buildSafePhrase({ library: fake((sp) => { sp.home_card.write_in = ['Our phrase is: purple teapot gravel']; }) }), /must end with a colon and nothing after it/);
  assert.throws(() => safePhrase.buildSafePhrase({ library: fake((sp) => { sp.home_card.write_in = []; }) }), /needs a line to write the phrase on by hand/);
  assert.throws(() => safePhrase.buildSafePhrase({ library: fake((sp) => { delete sp.home_card; }) }), /no safe phrase wording/);
  // A plan made with such a library fails the same way: no report is better than a card that gives the phrase away.
  assert.throws(() => buildPlan({ typeId: 'fake-support-number' }, { library: fake((sp) => { sp.wallet_card.lines.push('Our phrase is: ____________'); }) }), /Safe phrase cards/);
  // The untouched wording is fine.
  assert.doesNotThrow(() => safePhrase.buildSafePhrase({ library: fake(() => {}) }));
});
