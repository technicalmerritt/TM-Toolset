'use strict';

// The tests of the "new programs since a date" collector live with their
// harness in test/scam/ps-new/. This one-line file is here because
// `node --test test/scam/` only loads *.test.js files that sit directly in
// this folder (see index.js).
require('./ps-new/collect-new.js');
