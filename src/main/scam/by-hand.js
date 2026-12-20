'use strict';

// Scam recovery: how to do each fix by hand.
//
// While fixes are switched off (release-flags.js), and for a fix that is held
// back because one finding has more than one target, the screen shows these
// steps under the finding's own title. They are fixed words: nothing from the
// finding (a name, a path, an account) is put into them here. The screen shows
// what the row is about above them.
//
// One entry for every action id in actions-schema.js ACTION_IDS, plus
// 'put-back'. A test checks every id has 2 to 5 steps.

const A = require('./actions-schema.js');

const BY_HAND = Object.freeze({
  'stop-process': [
    'Open Task Manager (Ctrl+Shift+Esc).',
    'On the Details tab, find the program named in this row.',
    'Right-click it and choose End task.',
  ],
  'stop-service': [
    'Press Windows+R, type services.msc and press Enter.',
    'Find the service named in this row and double-click it.',
    'Select Stop, then OK.',
  ],
  'disconnect-network': [
    'Unplug the network cable, if there is one.',
    'Open Settings > Network & internet and switch Wi-Fi off.',
    'Or switch Airplane mode on from the network icon by the clock.',
  ],
  'remove-program': [
    'Open Settings > Apps > Installed apps.',
    'Find the program named in this row.',
    'Select the three dots beside it, choose Uninstall and follow its steps.',
    'Then run Check again to see that it has gone.',
  ],
  'quarantine-file': [
    'Open File Explorer at the folder shown in this row.',
    'Make a folder on the USB stick for this job, if there is not one.',
    'Move the file named in this row into that folder (cut, then paste).',
    'Then run Check again.',
  ],
  'remove-defender-exclusion': [
    'Open Windows Security > Virus & threat protection.',
    'Under Virus & threat protection settings, select Manage settings.',
    'Under Exclusions, select Add or remove exclusions.',
    'Remove the exclusion shown in this row.',
  ],
  'resume-windows-update': [
    'Open Settings > Windows Update.',
    'Select Resume updates.',
  ],
  'remove-lockin-policy': [
    'Press Windows+R, type gpedit.msc and press Enter (or regedit on Home editions).',
    'Find the policy shown in this row and set it back to Not configured.',
    'Sign out and back in, then run Check again.',
  ],
  'switch-off-remote-desktop': [
    'Open Settings > System > Remote Desktop.',
    'Switch Remote Desktop off and confirm.',
  ],
  'remove-proxy': [
    'Open Settings > Network & internet > Proxy.',
    'Under Manual proxy setup, select Edit and switch Use a proxy server off.',
    'Switch off Use setup script too, if it is on.',
  ],
  'remove-startup-entry': [
    'Open Task Manager (Ctrl+Shift+Esc) and go to Startup apps.',
    'Find the entry named in this row.',
    'Right-click it and choose Disable.',
  ],
  'remove-startup-shortcut': [
    'Press Windows+R, type shell:startup and press Enter.',
    'Also look in shell:common startup the same way.',
    'Move the shortcut named in this row into a folder on the USB stick for this job.',
  ],
  'disable-scheduled-task': [
    'Press Windows+R, type taskschd.msc and press Enter.',
    'Find the task named in this row in the Task Scheduler Library.',
    'Right-click it and choose Disable.',
  ],
  'disable-service': [
    'Press Windows+R, type services.msc and press Enter.',
    'Find the service named in this row and double-click it.',
    'Set Startup type to Disabled, select Stop if it is running, then OK.',
  ],
  'remove-hosts-line': [
    'Open Notepad as administrator.',
    'Open C:\\Windows\\System32\\drivers\\etc\\hosts (choose All files).',
    'Copy the file to the USB stick first, then delete the line shown in this row and save.',
  ],
  'remove-port-proxy': [
    'Open Command Prompt as administrator.',
    'Type netsh interface portproxy show all to see the forwarding rules.',
    'Delete the rule shown in this row with netsh interface portproxy delete, using the same address and port.',
  ],
  'disable-firewall-rule': [
    'Press Windows+R, type wf.msc and press Enter.',
    'Under Inbound Rules, find the rule for the program shown in this row.',
    'Right-click it and choose Disable Rule.',
  ],
  'disable-account': [
    'Press Windows+R, type lusrmgr.msc and press Enter (or use Settings > Accounts > Other users on Home editions).',
    'Open the account named in this row.',
    'Tick Account is disabled, then OK. Never switch off the account the customer uses.',
  ],
  'delete-expired-quarantine': [
    'Open the quarantine folder from an earlier visit, shown in this row.',
    'Check the files are more than 30 days old.',
    'Delete them, then empty the Recycle Bin.',
  ],
  'put-back': [
    'Look at what this row changed, under Evidence and putting things back.',
    'Undo it the same way, in the same Windows screen.',
    'Then run Check again.',
  ],
});

for (const id of A.ACTION_IDS) if (!Object.prototype.hasOwnProperty.call(BY_HAND, id)) throw new Error('by-hand.js has no steps for ' + id);
for (const k of Object.keys(BY_HAND)) Object.freeze(BY_HAND[k]);

/** The steps for one action id, as a new array, or [] for an id with none. */
function stepsFor(actionId) {
  return typeof actionId === 'string' && Object.prototype.hasOwnProperty.call(BY_HAND, actionId) ? BY_HAND[actionId].slice() : [];
}

module.exports = { BY_HAND, stepsFor };
