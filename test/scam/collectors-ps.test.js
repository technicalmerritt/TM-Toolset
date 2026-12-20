'use strict';

// The tests of the two PowerShell collectors live with their harness in
// test/scam/ps/. This one-line file is here because `node --test test/scam/`
// only loads *.test.js files that sit directly in this folder (see index.js).
require('./ps/collectors.js');
