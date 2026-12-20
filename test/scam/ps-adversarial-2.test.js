'use strict';

// The second review's adversarial stub cases for collect-settings.ps1 and
// collect-accounts.ps1 live with their wrapper and setups in
// test/scam/ps-adversarial-2/. This one-line file is here because
// `node --test test/scam/` only loads *.test.js files that sit directly in
// this folder (see index.js).
require('./ps-adversarial-2/adversarial-2.js');
