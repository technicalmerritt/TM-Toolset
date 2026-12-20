'use strict';

// Lets `node --test test/scam-library/` work on Node 21 and later, where the
// test runner no longer looks inside a folder it is given: it runs the folder
// as a script, which means this file. It loads every *.test.js beside it.
//
// It does nothing when it is run by its own file name (an older Node walking
// the folder, or a pattern such as test/**/*.js), so no test runs twice.
// test/scam/ on the engine branch has the same file for the same reason.

const fs = require('node:fs');
const path = require('node:path');

const startedAs = path.resolve(process.argv[1] || '');
if (require.main === module && startedAs === __dirname) {
  for (const name of fs.readdirSync(__dirname).sort()) {
    if (name.endsWith('.test.js')) require(path.join(__dirname, name));
  }
}
