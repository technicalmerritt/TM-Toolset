'use strict';

// Lets `node --test test/scam-library/adversarial/` work on Node 21 and later,
// where the test runner runs a folder as a script (this file) instead of
// looking inside it. It loads every *.test.js beside it. It does nothing when
// run by its own file name, so no test runs twice.
//
// These are the adversarial review's tests. A test whose name starts with
// "FIXED" states the safe behaviour: it failed when the review was written
// (it was named "BREAK" then) and passes since the fix round. "HOLDS" is an
// attack that was tried and stopped from the start. "LIMIT" records something
// the design does not do, on purpose. test/scam-library/index.js loads this
// folder too, so `node --test test/scam-library/` runs everything.

const fs = require('node:fs');
const path = require('node:path');

const startedAs = path.resolve(process.argv[1] || '');
if (require.main === module && startedAs === __dirname) {
  for (const name of fs.readdirSync(__dirname).sort()) {
    if (name.endsWith('.test.js')) require(path.join(__dirname, name));
  }
}
