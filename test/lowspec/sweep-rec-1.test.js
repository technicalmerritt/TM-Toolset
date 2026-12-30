'use strict';
// Low-spec PC: the record-state sweep (see sweep-lib.js and said-table.js).
// An undo record in every state it can be in on the PC, read by the real
// lowspec.ps1, with every sentence the real message code then says of it held
// to the table: "can no longer be found" only where Windows said so.
const { sliceTest } = require('./sweep-lib');

sliceTest('rec', 0, 1);
