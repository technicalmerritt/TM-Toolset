'use strict';

// The review's adversarial tests for the Node side of the engine live in
// test/scam/adversarial/. This file is here because `node --test test/scam/`
// only loads *.test.js files that sit directly in this folder (see index.js).
// Every one of them passes now, so they are part of the main run and guard
// the fixes. `node --test test/scam/adversarial/` still runs them alone.

const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, 'adversarial');
for (const name of fs.readdirSync(dir).sort()) {
  if (name.endsWith('.test.js')) require(path.join(dir, name));
}
