'use strict';

const path = require('node:path');
const { runPowerShellScript } = require('../ps-runner');

// Reads graphics adapter(s), CPU name, and live NVIDIA sensors (when present).
// READ-ONLY — makes no changes to the machine.
function readGpu(onProgress) {
  return runPowerShellScript({
    scriptPath: path.join(__dirname, 'collect-gpu.ps1'),
    onProgress,
    timeoutMs: 60000,
  });
}

module.exports = { readGpu };
