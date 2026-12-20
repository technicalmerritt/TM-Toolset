'use strict';

// Scam recovery, adversarial review of stage 2 (fix actions): act.ps1 put-back
// cases on the FAKE Windows (test/scam/ps-actions/stubs.ps1). TEST CODE, never
// shipped. Loaded by test/scam/actions-adversarial.test.js.
//
// Each case: a fix is applied on the scammed fake PC, then the PC is changed
// the way a scammer's leftover script (or the scammer, if still connected)
// would change it, then the technician presses "Put back". A put-back that goes
// ahead then re-enables something that is no longer what was switched off.
//
// Everything here is made up (Sam Carter, DESKTOP-7Q2K, .example names).
// Nothing has run on Windows: the fakes stand in for the registry, sc.exe,
// Task Scheduler and the firewall.

const F = require('../ps-actions/fake-pc.js');

const SVC_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\SupremoService';
const TASK = '\\Helper\\Keep Alive';
const NEW_EXE = 'C:\\Users\\Public\\Libraries\\update.exe';

// id -> how the PC moves on after the fix, and what the put-back then does if it goes ahead.
const MOVES = {
  'disable-service': {
    move: (st) => { st.reg[SVC_KEY].ImagePath.data = '"' + NEW_EXE + '" -svc'; },
    harm: 'the service is set to start automatically again, now running a different program as LocalSystem',
  },
  'disable-scheduled-task': {
    move: (st) => { st.tasks[TASK].commands = [NEW_EXE + ' -silent']; },
    harm: 'the task is switched back on, now starting a different program',
  },
  'disable-firewall-rule': {
    move: (st) => { st.firewall[F.FW].program = NEW_EXE; },
    harm: 'the allow rule is switched back on, now letting a different program through',
  },
};

module.exports = { MOVES, NEW_EXE, SVC_KEY, TASK };
