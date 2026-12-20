'use strict';

// Scam recovery: what this release lets the feature do.
//
// FIXES_ENABLED is false in 0.94.0: nothing in Scam recovery may change the
// customer's PC, because no fix (act.ps1) has run on a real Windows PC yet
// (FOLLOWUPS.md 41c, bench items 1 to 3). While it is false, main refuses every
// action that would run act.ps1 (stop, disconnect, remove, quarantine, every
// setting and account change, and every put back) with code 'fixes-off'. Only
// record-only decisions (leave with a reason, take that back) are allowed.
//
// Turning fixes on is this one line, and nothing else. The full fix path stays
// wired and tested with the flag forced true (test/scam-wire/fixes-off.test.js).
// Note: "Disconnect" on Make safe also needs an engine call that does not exist
// yet (FOLLOWUPS 41e), so it stays by hand even with this flag on.

module.exports = Object.freeze({ FIXES_ENABLED: false });
