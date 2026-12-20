'use strict';

// The review's adversarial stub cases for the PowerShell collectors live with
// their harness in test/scam/ps-adversarial/. This one-line file is here
// because `node --test test/scam/` only loads *.test.js files that sit
// directly in this folder (see index.js).
require('./ps-adversarial/adversarial.js');
