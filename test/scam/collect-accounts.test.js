'use strict';

// The tests of the "accounts and network" collector live with their harness
// in test/scam/ps-accounts/. This one-line file is here because
// `node --test test/scam/` only loads *.test.js files that sit directly in
// this folder (see index.js).
require('./ps-accounts/collect-accounts.js');
