'use strict';

// Adversarial tests for the scam-recovery engine (the Node side).
//
//   node --test test/scam/adversarial/
//
// When the review wrote these, many failed on purpose: each failing test was
// the proof of a defect. Every defect has since been fixed (or, where a test
// encoded a wrong expectation, the test was corrected and says why), so they
// all pass and are loaded into the main run by test/scam/adversarial.test.js.
// Tests whose id has a P in it (FC-P1, OWN-P3 ...) describe behaviour that
// held at the time of the review; the rest state what a technician must be
// able to rely on.
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, .example addresses,
// and a stand-in for the Syncro subdomain that must never reach any output.

const fs = require('node:fs');
const path = require('node:path');

const startedAs = path.resolve(process.argv[1] || '');
if (require.main === module && startedAs === __dirname) {
  for (const name of fs.readdirSync(__dirname).sort()) {
    if (name.endsWith('.test.js')) require(path.join(__dirname, name));
  }
}
