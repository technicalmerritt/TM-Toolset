'use strict';

// Adversarial review of the scam watch additions of 20 December 2026
// (commit b40cb31: the data-breach-follow-up type, advice b6, council tax
// wording on official-body-phishing, faked police numbers on courier-fraud,
// bank-safe-account-call and advice b3).
// Run:  node --test test/scam-library/adversarial/
//
// Tests named BREAK fail on b40cb31 and state the safe behaviour. HOLDS is an
// attack that was tried and stopped. Nothing here names a real company as
// breached; the search phrases are what a customer might say at the counter.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { DIR } = require('./helpers.js');
const L = require(path.join(DIR, 'library.js'));
const P = require(path.join(DIR, 'advice-plan.js'));

const first = (text) => L.searchTypes(text)[0];

// ---------------------------------------------------------------------------
// 1. Search: the new type must not take over phrases that name a live scam
// ---------------------------------------------------------------------------
// Before b40cb31 each phrase below found the type that fits it first. The new
// type's search words ("knew my details", "knew my address") and its summary
// words now put it first instead. The type that is pushed down matters: the new
// type is "nothing-on-pc" and its technician note says the details came from
// the company, while broadband-provider-call is "remote-tool-likely" and
// bank-safe-account-call is the live safe-account scam.

test('BREAK search: "bank rang knew my name and card number" still finds the safe-account call first', () => {
  assert.equal(first('bank rang knew my name and card number'), 'bank-safe-account-call');
});

test('BREAK search: "someone from the bank knew my details and asked for a code" still finds the safe-account call first', () => {
  assert.equal(first('someone from the bank knew my details and asked for a code'), 'bank-safe-account-call');
});

test('BREAK search: "man from BT knew my name and address" still finds the broadband call first', () => {
  assert.equal(first('man from BT knew my name and address'), 'broadband-provider-call');
});

test('HOLDS search: plain breach words still find the new type', () => {
  for (const q of ['data breach', 'my details were stolen', 'cyber attack', 'security incident']) {
    assert.equal(first(q), 'data-breach-follow-up', q);
  }
});

// ---------------------------------------------------------------------------
// 2. The report: "have it checked" escapes the line filter
// ---------------------------------------------------------------------------
// The report is made after a PC check, so advice-plan.js drops a type's
// "have the PC checked" line (recovery-scam's "If they connected, have the PC
// checked ..." is dropped). The new type writes "have it checked", which no
// filter matches. So a customer who said nobody connected is still told
// "If anyone connected to your computer or phone, have it checked".

const NOBODY_CONNECTED = { connected: 'no', paymentMethod: 'none', seen: [], phoneInvolved: false, workUse: false };

test('HOLDS report: recovery-scam drops its "have the PC checked" line when the PC is being checked', () => {
  const plan = P.buildPlan({ typeId: 'recovery-scam', answers: NOBODY_CONNECTED });
  assert.ok(!plan.alsoForThisScam.some((s) => /checked/.test(s)), JSON.stringify(plan.alsoForThisScam));
});

test('BREAK report: data-breach-follow-up does not tell a customer who said nobody connected to have the PC checked', () => {
  const plan = P.buildPlan({ typeId: 'data-breach-follow-up', answers: NOBODY_CONNECTED });
  const line = plan.alsoForThisScam.find((s) => /connected to your computer/.test(s));
  assert.equal(line, undefined, 'still printed: ' + line);
});

// ---------------------------------------------------------------------------
// 3. The report: Report Fraud printed twice
// ---------------------------------------------------------------------------
// Every other type puts Report Fraud in a line of its own, so the line is
// dropped when the "Report what happened" step is on the page. The new type
// joins it to the 7726 and phishing-email line, so the line is kept whole and
// the customer reads the Report Fraud number twice on one page.

test('BREAK report: the Report Fraud number is not printed twice on a data-breach-follow-up report', () => {
  const plan = P.buildPlan({ typeId: 'data-breach-follow-up', answers: NOBODY_CONNECTED });
  assert.ok(plan.whatToDoNow.some((s) => s.id === 'report'), 'the report step is on the page');
  const number = L.fill('{report_fraud_phone}');
  const repeats = plan.alsoForThisScam.filter((s) => s.includes(number));
  assert.deepEqual(repeats, []);
});

// ---------------------------------------------------------------------------
// 4. Advice safety: "a letter you already had" in a type where letters are the scam
// ---------------------------------------------------------------------------
// The type's channels include 'post', and how_it_works says criminals "write
// to the customers". A frightened reader holding yesterday's scam letter
// "already had" it. The safe sources are ones from before the contact: the
// back of the card, a statement, an earlier bill, the company's own app.
//
// Fix of 20 December 2026: letters were dropped from the type (no source
// describes them; the sources describe calls, texts and emails), so 'post' is
// no longer one of its channels. The rule still holds: a scam text or email
// the reader "already had" is just as wrong a place to find a number, so the
// lines must name only sources from before the contact.

test('BREAK advice: data-breach-follow-up never sends the reader to the number on "a letter you already had"', () => {
  const t = L.getType('data-breach-follow-up');
  const lines = [].concat(t.if_happening_now, t.next_time).filter((s) => /letter you already had|you already had/.test(s));
  assert.deepEqual(lines, []);
  assert.ok(t.if_happening_now.some((s) => /from before this happened/.test(s)), 'names a source from before the contact');
});
