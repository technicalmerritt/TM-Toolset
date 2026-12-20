'use strict';

// Family safe phrase cards for the customer report.
//
// The wording lives in advice.json (safe_phrase). This file turns it into the
// two cards the report prints, and says when to print them.
//
// Rules from the owner and the review, enforced here as well as in the
// library's own checks:
//   - The app never stores, shows or prints a safe phrase. Nothing in here
//     takes a phrase, and anything passed in that is not a known option is
//     ignored, so a phrase cannot reach a card by accident.
//   - Two different cards. The wallet card has the steps and NO line for the
//     phrase: a lost wallet must not give it away. The home card has a label
//     and a blank line for the customer to write on by hand.
//   - Agree it face to face, never by text. The caller says it. No phrase, no
//     money.
//
// Pure: no I/O of its own. The library is passed in (or the shipped one is
// used), and the same input always gives the same cards.

const defaultLibrary = require('./library');

// Printed above each card, beside the scissors mark.
const CUT_LABELS = Object.freeze({
  wallet: 'For your wallet or purse',
  home: 'To keep at home',
});

// When the cards go on a report. 'always' is the owner's default. The owner can
// switch them off for a report with { include: false }.
const INCLUDE_RULE = 'always';

const isStr = (v) => typeof v === 'string';

function fail(what) {
  return new Error('Safe phrase cards: ' + what + '. The cards were not made.');
}

// A card may hold steps and a label for a blank line. It may never hold a
// phrase. These tests are the last check before anything is printed.
function checkCards(wallet, home) {
  const walletText = [wallet.title].concat(wallet.lines, wallet.footer ? [wallet.footer] : []).join(' ');
  if (/phrase\s+is\b|_{3,}/i.test(walletText)) throw fail('the wallet card must not have a line for the phrase');
  if (wallet.writeIn.length) throw fail('the wallet card must not have a line to write on');
  if (!home.writeIn.length) throw fail('the home card needs a line to write the phrase on by hand');
  // A write-in label ends with a colon and has nothing after it: the customer fills the rest in with a pen.
  for (const label of home.writeIn) if (!/:$/.test(label)) throw fail('a write-in label on the home card must end with a colon and nothing after it');
}

/**
 * The two safe phrase cards, ready to print, and whether to print them.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.include]       false leaves the cards off this report. Default: print them.
 * @param {boolean} [opts.walletFooter]  true adds the bank and shop numbers under the wallet card.
 *                                       Off by default: that line was not on the sample the owner approved.
 * @param {object}  [opts.library]       a library made by createLibrary(); the shipped one when left out.
 * @returns {{
 *   include: boolean, includeRule: string, intro: string,
 *   walletCard: { id: string, cutLabel: string, title: string, writeIn: string[], lines: string[], footer: string|null },
 *   homeCard: { id: string, cutLabel: string, title: string, writeIn: string[], lines: string[], footer: null },
 *   rules: string[]
 * }}
 * @throws {Error} if the library's card wording would put a phrase, or a line for one, where it must not be
 */
function buildSafePhrase(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const lib = o.library || defaultLibrary;
  const sp = lib.getSafePhrase();
  if (!sp || typeof sp !== 'object' || !sp.wallet_card || !sp.home_card) throw fail('the library has no safe phrase wording');
  const fill = (s) => lib.fill(s);
  const list = (v) => (Array.isArray(v) ? v.filter(isStr).map(fill) : []);

  const walletCard = {
    id: 'wallet',
    cutLabel: CUT_LABELS.wallet,
    title: fill(sp.wallet_card.title),
    writeIn: [],
    lines: list(sp.wallet_card.lines),
    footer: o.walletFooter === true && isStr(sp.wallet_card.footer) ? fill(sp.wallet_card.footer) : null,
  };
  const homeCard = {
    id: 'home',
    cutLabel: CUT_LABELS.home,
    title: fill(sp.home_card.title),
    writeIn: list(sp.home_card.write_in),
    lines: list(sp.home_card.lines),
    footer: null,
  };
  checkCards(walletCard, homeCard);

  return {
    include: o.include !== false,
    includeRule: INCLUDE_RULE,
    intro: fill(sp.intro),
    walletCard,
    homeCard,
    rules: list(sp.rules),
  };
}

module.exports = { buildSafePhrase, CUT_LABELS, INCLUDE_RULE };
