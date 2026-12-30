'use strict';
// Low-spec PC: the System Restore sweep, slice 2 of 6.
// The REAL lowspec.ps1 functions on a made-up Windows that misbehaves case by
// case (sweep.ps1), the REAL message code of src/main/lowspec/index.js, and every
// sentence held to the table in said-table.js. The workings are in sweep-lib.js.
// Sliced so that each file finishes well inside two minutes.
require('./sweep-lib').sliceTest('sr', 1, 6);
