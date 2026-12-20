'use strict';

// Scam recovery: the contract for FIXING things.
//
// schema.js says what a scan may report. This file says what may be done
// about it: the fixed table of actions, the rules that keep a fix safe, the
// shapes that cross each boundary (renderer -> main -> PowerShell and back),
// the journal, the job folder on the USB stick, the quarantine folder on the
// PC, and the gate in front of Syncro.
//
// Pure data and small validators. No I/O: nothing here reads a file, runs a
// program or touches the network (node:crypto is used for one hash and a
// random job id). Nothing here has run on Windows. The builders of the action
// script, the journal, the job folder and the engine work from the names in
// this file.
//
// What the owner has already decided, and this file holds everyone to:
//   - Every finding is "Fix" or "Leave" with a reason. There is no "Fix all".
//   - A fix only ever happens after the technician confirms that one row.
//   - Settings can be put back. Quarantined files stay ON THE PC in a locked
//     folder for 30 days (not on the stick). Removed programs cannot be put
//     back, and the screens say so.
//   - Syncro posting is switched OFF on a scam job until the PC is clean,
//     then one private note with counts only.
//   - Nothing is logged. Customer PC facts stay on the stick.

const crypto = require('node:crypto');
const S = require('./schema.js');

const ACTIONS_SCHEMA_VERSION = 1;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min) => typeof v === 'number' && Number.isInteger(v) && v >= (min === undefined ? 0 : min);
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_BUT_TAB = /[\u0000-\u0008\u000a-\u001f\u007f]/;   // a hosts line or a command line may hold a tab
const asciiJson = (o) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// ---------------------------------------------------------------------------
// 1. The actions
// ---------------------------------------------------------------------------

// What can be done about a fix afterwards. The screens show `says` beside the
// button, before the technician confirms.
//   put-back     a setting: the state before is in the journal and can be restored.
//   quarantine   a file: moved to the locked folder on the PC, kept 30 days, can be moved back until then.
//   cannot-undo  a removed program, a stopped program, an expired quarantined file.
const ACTION_KINDS = deepFreeze({
  'put-back': { says: 'This can be put back from this job.' },
  quarantine: { says: 'The file is moved to a locked folder on this PC and kept for 30 days. It can be put back until then.' },
  'cannot-undo': { says: 'This cannot be put back.' },
});

// The facts that must STILL be true at fix time. The action script re-reads
// the PC first (mode 'recheck') and again straight before the change (mode
// 'apply'); the names of the facts that no longer hold come back in the
// result's `differs` (names only, never a value). onFail is the status the
// result then has: 'changed-since-scan' for a fact about the PC, 'refused'
// where the fact is a safety rule, 'failed' where trying again may work.
const RECHECK_FACTS = deepFreeze({
  'target-not-protected': { onFail: 'refused', says: 'The target is not under the Windows folder, is not signed by Microsoft as part of Windows, does not belong to the shop\'s own agent and has nothing to do with this app.' },
  'process-same': { onFail: 'changed-since-scan', says: 'A process with this number is running, and its program path and its start time are the ones the scan saw.' },
  'service-same': { onFail: 'changed-since-scan', says: 'The service is still there under this name and still runs the same program.' },
  'service-process-same': { onFail: 'changed-since-scan', says: 'The service is running as the same process the scan saw.' },
  'adapters-up': { onFail: 'changed-since-scan', says: 'Every network adapter named is still there and still switched on.' },
  'uninstall-entry-same': { onFail: 'changed-since-scan', says: 'The installed-programs entry is still there with the same name and the same uninstall command.' },
  'removal-route-trusted': { onFail: 'refused', says: 'Windows Installer still knows the product code; or the program\'s own uninstaller is still that file and still carries a valid signature from the same signer.' },
  'file-same': { onFail: 'changed-since-scan', says: 'The file is still there with the same size and the same created and changed times.' },
  'file-not-running': { onFail: 'failed', says: 'No running program was started from the file (stop it first).' },
  'drive-fixed': { onFail: 'refused', says: 'The file is on a fixed drive inside this PC: not the USB stick, not a network drive.' },
  'exclusion-listed': { onFail: 'changed-since-scan', says: 'The exclusion is still on the list it was read from, with the same value.' },
  'settings-same': { onFail: 'changed-since-scan', says: 'Every setting named is still exactly what the scan saw: there or not there, stored the same way, with the same value.' },
  'entry-same': { onFail: 'changed-since-scan', says: 'The start-up entry or task is still there and still starts the same command.' },
  'program-gone': { onFail: 'refused', says: 'The program the entry points at is no longer at that path: it was quarantined in this job or was already missing.' },
  'hosts-default-file': { onFail: 'refused', says: 'The hosts file is the one in the Windows folder: nothing has pointed Windows at a different one.' },
  'hosts-line-same': { onFail: 'changed-since-scan', says: 'That line of the hosts file is still exactly the text the scan saw.' },
  'port-proxy-same': { onFail: 'changed-since-scan', says: 'Windows is still forwarding that port to the same place.' },
  'firewall-rule-same': { onFail: 'changed-since-scan', says: 'The rule is still there under the same id, still names the same program and is still switched on.' },
  'account-same': { onFail: 'changed-since-scan', says: 'The account with this SID is still there under the same name and is still enabled.' },
  'account-not-needed': { onFail: 'refused', says: 'It is not the customer\'s chosen account, not the account this app is running as, and another enabled administrator account remains.' },
  'quarantine-past-date': { onFail: 'refused', says: 'Every quarantined file named has a record beside it, in our own quarantine folder, whose keep-until date has passed by this PC\'s clock.' },
});

// Target field types: 'string' (not empty, no control character but a tab), 'string?',
// 'number' (whole, 0 or more), 'path' (a full local Windows path), 'iso' (ISO
// UTC), 'sid', 'sid?', 'strings' (1 to MULTI_MAX different texts), { oneOf },
// 'settings' (the seen state of 1 to MULTI_MAX registry settings),
// 'quarantine-ids'. A target has exactly the fields of its action.
const MULTI_MAX = 20;
const oneOf = (list, nullable) => ({ oneOf: list, nullable: !!nullable });

// One action:
//   label     the button, plain UK English. {thing} is filled by actionText().
//   confirm   the sentence the technician must agree to for THIS ONE finding.
//   kind      a key of ACTION_KINDS.
//   appliesTo the checks whose rows the action can be built from. Whether it
//             is OFFERED on a finding is judgement's call; this is only "can".
//   rows      'one' = exactly one row; 'many' = 1 to MULTI_MAX rows of ONE finding
//             (several registry values that are one setting to a person).
//   thing     the target field that names the thing in label and confirm.
//   target    the exact fields main resolves from the stored scan.
//   recheck   keys of RECHECK_FACTS that must all still hold.
//   state     the only field names its journal `before` and `after` may carry.
//   does      what the action script does, in a line.
//   putBack   what "Put back" does, or null when it cannot be put back.
const ACTIONS = deepFreeze({
  'stop-process': {
    label: 'Stop {thing} now',
    confirm: 'Stop {thing} now? It closes on this PC straight away and anyone connected through it is cut off. Nothing is removed, so it can start again until it is removed or stopped from starting.',
    kind: 'cannot-undo', appliesTo: ['quick.processes'], rows: 'one', thing: 'name',
    target: { pid: 'number', name: 'string', path: 'path', startUtc: 'iso' },
    recheck: ['target-not-protected', 'process-same'],
    state: ['running'],
    does: 'Ends that one process. Only when its pid, path and start time all still match.',
    putBack: null,
  },
  'stop-service': {
    label: 'Stop {thing} now',
    confirm: 'Stop the background service {thing} now? Anyone connected through it is cut off. Nothing is removed, so Windows may start it again until it is switched off.',
    kind: 'cannot-undo', appliesTo: ['quick.services'], rows: 'one', thing: 'name',
    target: { name: 'string', pid: 'number', exePath: 'path' },
    recheck: ['target-not-protected', 'service-same', 'service-process-same'],
    state: ['state'],
    does: 'Asks Windows to stop that service and waits for it. Never ends the process by force.',
    putBack: null,
  },
  'disconnect-network': {
    label: 'Disconnect the internet',
    confirm: 'Disconnect this PC from the internet now? Its network adapters are switched off until you reconnect from this job. Anyone connected remotely is cut off, and so is the shop\'s own remote support.',
    kind: 'put-back', appliesTo: ['quick.online'], rows: 'many', thing: null,
    target: { interfaceAliases: 'strings' },
    recheck: ['adapters-up'],
    state: ['adapters'],
    does: 'Switches off each named network adapter. Changes no other network setting.',
    putBack: 'Reconnect: switches back on exactly the adapters this action switched off.',
  },
  'remove-program': {
    label: 'Remove',
    confirm: 'Remove {thing} from this PC? This cannot be undone: a removed program cannot be put back.',
    kind: 'cannot-undo', appliesTo: ['remote.uninstall', 'newprog.uninstall'], rows: 'one', thing: 'displayName',
    target: {
      hive: oneOf(['HKLM64', 'HKLM32', 'HKU']), keyName: 'string', displayName: 'string',
      method: oneOf(['msi', 'own-uninstaller']),   // chooseRemovalMethod(); 'dismantle' is not a method of this action
      productCode: 'string?',                      // method 'msi': the {GUID}
      uninstallString: 'string?',                  // method 'own-uninstaller': the command as the scan saw it
      uninstallerPath: 'string?',                  // method 'own-uninstaller': the file that command starts
      signerSubject: 'string?',                    // method 'own-uninstaller': the signer the scan saw on that file
    },
    recheck: ['target-not-protected', 'uninstall-entry-same', 'removal-route-trusted'],
    state: ['present'],
    does: 'msi: Windows Installer removes the product code, quietly, with "no restart". own-uninstaller: starts the program\'s own uninstaller as written and waits; never adds a restart switch.',
    putBack: null,
  },
  'quarantine-file': {
    label: 'Quarantine',
    confirm: 'Move {thing} into quarantine? It is moved to a locked folder on this PC and kept for 30 days, so it can no longer run. It can be put back until then.',
    kind: 'quarantine', appliesTo: ['remote.files', 'newprog.files'], rows: 'one', thing: 'path',
    target: { path: 'path', sizeBytes: 'number', createdUtc: 'iso', modifiedUtc: 'iso' },
    recheck: ['target-not-protected', 'drive-fixed', 'file-same', 'file-not-running'],
    state: ['exists', 'sizeBytes', 'sha256', 'quarantineId', 'quarantinePath'],
    does: 'Works out the file\'s SHA-256, writes the record, then moves the file (never copies, never deletes) into the quarantine folder on the same drive under a name that cannot run.',
    putBack: 'Moves the file back to where it was, with its permissions, if nothing has taken its place and its SHA-256 still matches.',
  },
  'remove-defender-exclusion': {
    label: 'Remove exclusion',
    confirm: 'Remove the exclusion {thing}? Microsoft Defender will check it again. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['settings.exclusions'], rows: 'one', thing: 'value',
    target: { kind: oneOf(['path', 'process', 'extension', 'ip']), source: oneOf(['preference', 'policy']), value: 'string' },
    recheck: ['exclusion-listed'],
    state: ['listed'],
    does: 'Takes that one entry off the list it was read from (Defender\'s own list, or the policy list).',
    putBack: 'Adds the same entry back to the same list.',
  },
  'resume-windows-update': {
    label: 'Resume Windows Update',
    confirm: 'Resume Windows Update? The pause, or the setting that switched updates off, is removed so Windows can fetch security fixes again. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['settings.update'], rows: 'many', thing: null,
    target: { profileSid: 'sid?', values: 'settings' },
    recheck: ['settings-same'],
    state: ['values'],
    does: 'Removes the named pause and policy values (SETTING_FIXES). Does not start an update and does not restart.',
    putBack: 'Writes each value back exactly as it was.',
  },
  'remove-lockin-policy': {
    label: 'Switch back on',
    confirm: 'Switch {thing} back on? The setting that turned it off is removed. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['settings.lockin'], rows: 'many', thing: null,
    target: { profileSid: 'sid?', values: 'settings' },
    recheck: ['settings-same'],
    state: ['values'],
    does: 'Removes the named policy values (SETTING_FIXES). Some take effect at the next sign-in; nothing is restarted.',
    putBack: 'Writes each value back exactly as it was.',
  },
  'switch-off-remote-desktop': {
    label: 'Switch Remote Desktop off',
    confirm: 'Switch Remote Desktop off? Nobody will be able to sign in to this PC from another computer with Remote Desktop. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['settings.remote'], rows: 'many', thing: null,
    target: { profileSid: 'sid?', values: 'settings' },
    recheck: ['settings-same'],
    state: ['values'],
    does: 'Sets "deny connections" to 1 and removes a policy that forces it on (SETTING_FIXES). Ends no session.',
    putBack: 'Writes each value back exactly as it was.',
  },
  'remove-proxy': {
    label: 'Remove proxy',
    confirm: 'Remove this proxy setting? Web traffic stops being sent through that address. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['accounts.proxy'], rows: 'many', thing: null,
    target: { profileSid: 'sid?', values: 'settings' },
    recheck: ['settings-same'],
    state: ['values'],
    does: 'Switches the proxy off and removes the address or script values named (SETTING_FIXES).',
    putBack: 'Writes each value back exactly as it was.',
  },
  'remove-startup-entry': {
    label: 'Remove start-up entry',
    confirm: 'Remove the start-up entry {thing}? The program it pointed at has gone, so the entry does nothing. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['remote.autoruns'], rows: 'one', thing: 'name',
    target: { kind: oneOf(['run-key', 'runonce-key']), scope: oneOf(['machine', 'profile']), location: 'string', name: 'string', command: 'string', exePath: 'path' },
    recheck: ['entry-same', 'program-gone'],
    state: ['present', 'valueKind', 'text'],
    does: 'Records the value in the journal, then removes that one registry value.',
    putBack: 'Writes the value back as it was.',
  },
  'remove-startup-shortcut': {
    label: 'Remove start-up shortcut',
    confirm: 'Move the start-up shortcut {thing} into quarantine? The program it pointed at has gone. It is kept for 30 days and can be put back until then.',
    kind: 'quarantine', appliesTo: ['remote.autoruns'], rows: 'one', thing: 'name',
    target: { path: 'path', name: 'string', command: 'string?', exePath: 'path' },
    recheck: ['target-not-protected', 'drive-fixed', 'entry-same', 'program-gone'],
    state: ['exists', 'sizeBytes', 'sha256', 'quarantineId', 'quarantinePath'],
    does: 'Moves the shortcut file into quarantine, as quarantine-file does.',
    putBack: 'Moves the shortcut back to where it was.',
  },
  'disable-scheduled-task': {
    label: 'Switch task off',
    confirm: 'Switch off the scheduled task {thing}? Windows stops starting it. The task is kept, and it can be switched back on from this job.',
    kind: 'put-back', appliesTo: ['remote.autoruns'], rows: 'one', thing: 'taskName',
    target: { taskPath: 'string', taskName: 'string', command: 'string?' },
    recheck: ['target-not-protected', 'entry-same'],
    state: ['enabled'],
    does: 'Disables the task. Never deletes it and never ends what it started.',
    putBack: 'Enables the task again.',
  },
  'disable-service': {
    label: 'Switch service off',
    confirm: 'Switch off the background service {thing}? Windows stops starting it. The service is kept, and it can be switched back on from this job.',
    kind: 'put-back', appliesTo: ['remote.services', 'newprog.services'], rows: 'one', thing: 'name',
    target: { name: 'string', imagePath: 'string', exePath: 'path', startMode: oneOf(['boot', 'system', 'auto', 'manual']) },
    recheck: ['target-not-protected', 'service-same'],
    state: ['startMode', 'delayedStart'],
    does: 'Sets the service to "disabled". Never deletes it. Stopping it is a separate action.',
    putBack: 'Sets the start mode back to what it was.',
  },
  'remove-hosts-line': {
    label: 'Remove line',
    confirm: 'Remove this line from the hosts file? {thing} will go to its real address again. It can be put back from this job.',
    kind: 'put-back', appliesTo: ['accounts.hosts'], rows: 'one', thing: null,
    target: { path: 'path', lineNumber: 'number', raw: 'string' },
    recheck: ['hosts-default-file', 'hosts-line-same'],
    state: ['linePresent', 'fileSha256'],
    does: 'Main copies the hosts file to the evidence folder first. Then that one line is taken out and the rest is written back unchanged.',
    putBack: 'Puts the line back (at its old place when the file has not changed since, otherwise at the end).',
  },
  'remove-port-proxy': {
    label: 'Remove forwarding',
    confirm: 'Stop Windows forwarding {thing}? It can be put back from this job.',
    kind: 'put-back', appliesTo: ['accounts.portproxy'], rows: 'one', thing: 'listen',
    target: { kind: oneOf(['v4tov4', 'v4tov6', 'v6tov4', 'v6tov6']), listen: 'string', connect: 'string' },
    recheck: ['port-proxy-same'],
    state: ['present', 'connect'],
    does: 'Removes that one forwarding rule through Windows\' own network command.',
    putBack: 'Adds the same forwarding rule back.',
  },
  'disable-firewall-rule': {
    label: 'Switch rule off',
    confirm: 'Switch off the firewall rule for {thing}? The rule is kept, and it can be switched back on from this job.',
    kind: 'put-back', appliesTo: ['newprog.firewall'], rows: 'one', thing: 'appPath',
    target: { ruleId: 'string', appPath: 'string' },
    recheck: ['target-not-protected', 'firewall-rule-same'],
    state: ['enabled'],
    does: 'Disables the rule. Never deletes it.',
    putBack: 'Enables the rule again.',
  },
  'disable-account': {
    label: 'Switch account off',
    confirm: 'Switch off the account {thing}? Nobody can sign in with it. The account, its files and its password are left as they are, and it can be switched back on from this job.',
    kind: 'put-back', appliesTo: ['accounts.local'], rows: 'one', thing: 'name',
    target: { sid: 'sid', name: 'string' },
    recheck: ['account-same', 'account-not-needed'],
    state: ['enabled'],
    does: 'Disables the account, by SID. Never deletes it, never changes its password and never takes it out of a group.',
    putBack: 'Enables the account again.',
  },
  'delete-expired-quarantine': {
    label: 'Delete expired files',
    confirm: 'Delete the quarantined files that are past their 30 days? This cannot be undone.',
    kind: 'cannot-undo', appliesTo: [], rows: 'many', thing: null,
    target: { quarantineIds: 'quarantine-ids' },
    recheck: ['quarantine-past-date'],
    state: ['records'],
    does: 'Deletes each named file and its record from our own quarantine folder. The one place a file is deleted, and only past its date.',
    putBack: null,
  },
});
const ACTION_IDS = deepFreeze(Object.keys(ACTIONS));

// The only registry keys 'remove-startup-entry' may take a value out of: the
// Run and RunOnce keys the scan reads (collect-remote.ps1), written as the scan
// writes them. <SID> is the chosen account's SID; never HKCU. The action
// script carries this table (psActionTables) and refuses any other key.
const RUN_KEYS = deepFreeze([
  { kind: 'run-key', scope: 'machine', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run' },
  { kind: 'run-key', scope: 'machine', key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run' },
  { kind: 'run-key', scope: 'machine', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run' },
  { kind: 'runonce-key', scope: 'machine', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
  { kind: 'runonce-key', scope: 'machine', key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
  { kind: 'run-key', scope: 'profile', key: 'HKU\\<SID>\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' },
  { kind: 'run-key', scope: 'profile', key: 'HKU\\<SID>\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run' },
  { kind: 'runonce-key', scope: 'profile', key: 'HKU\\<SID>\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
]);

/** Is this the registry key of a start-up entry the scan reads, for this kind and scope? */
function isRunKey(kind, scope, location) {
  if (typeof location !== 'string') return false;
  const at = location.toLowerCase();
  return RUN_KEYS.some((k) => {
    if (k.kind !== kind || k.scope !== scope) return false;
    if (scope === 'machine') return at === k.key.toLowerCase();
    const [head, tail] = k.key.toLowerCase().split('<sid>');
    return at.startsWith(head) && at.endsWith(tail) && S.isSid(location.slice(head.length, location.length - tail.length));
  });
}

// Not actions on the PC: the technician's decision about a finding. Journalled
// (phase 'decision') and nothing else. 'leave' needs a typed reason.
const DECISION_IDS = deepFreeze(['leave', 'undo-leave']);
const REASON_MAX_CHARS = 500;

// "Removal" of a program that may not run its own uninstaller is these steps,
// each its own confirmed action, in this order (later ones depend on earlier).
const DISMANTLE_ORDER = deepFreeze(['stop-process', 'stop-service', 'disable-service', 'disable-scheduled-task', 'quarantine-file', 'remove-startup-entry', 'remove-startup-shortcut']);

// The finding id of the one finding that is not from a scan: quarantined files
// from an earlier visit that are past their date.
const EXPIRED_QUARANTINE_FINDING = 'quarantine:expired';

// --- What a settings fix writes ------------------------------------------------
// Keyed by schema.SETTINGS id. A setting with no entry here has NO fix in this
// stage: it is reported, and the technician is told what to do by hand.
//   action  the ACTIONS id that carries it.
//   op      'delete' = remove the value; 'set-dword' = write `number` as a DWORD.
//   when    the row must look like this to be fixable: { present: true }, or
//           { numberIs: [..] } (present, with one of those numbers).
//   plain   what a person calls it (fills {thing} in the confirm sentence).
// The action script carries this table (psActionTables) and takes the key, the
// value name and what to write from ITS OWN copy: a request names a setting id
// and a scope, never a registry path.
const fx = (action, op, when, plain, number) => ({ action, op, when, plain, number: op === 'set-dword' ? number : null });
const THERE = { present: true };
const SETTING_FIXES = deepFreeze({
  'update.pause-expiry': fx('resume-windows-update', 'delete', THERE, 'the pause on Windows Update'),
  'update.pause-start': fx('resume-windows-update', 'delete', THERE, 'the pause on Windows Update'),
  'update.pause-feature-start': fx('resume-windows-update', 'delete', THERE, 'the pause on feature updates'),
  'update.pause-feature-end': fx('resume-windows-update', 'delete', THERE, 'the pause on feature updates'),
  'update.pause-quality-start': fx('resume-windows-update', 'delete', THERE, 'the pause on monthly updates'),
  'update.pause-quality-end': fx('resume-windows-update', 'delete', THERE, 'the pause on monthly updates'),
  'update.policy-no-auto-update': fx('resume-windows-update', 'delete', { numberIs: [1] }, 'automatic updates'),
  'update.policy-use-wu-server': fx('resume-windows-update', 'delete', { numberIs: [1] }, 'updates from Microsoft'),
  'update.policy-wu-server': fx('resume-windows-update', 'delete', THERE, 'updates from Microsoft'),
  'update.policy-wu-status-server': fx('resume-windows-update', 'delete', THERE, 'updates from Microsoft'),
  'update.policy-disable-access': fx('resume-windows-update', 'delete', { numberIs: [1] }, 'Windows Update'),
  'update.policy-no-internet-locations': fx('resume-windows-update', 'delete', { numberIs: [1] }, 'updates from Microsoft'),
  'update.policy-disable-ux-access': fx('resume-windows-update', 'delete', { numberIs: [1] }, 'the Windows Update page'),

  'rdp.deny-connections': fx('switch-off-remote-desktop', 'set-dword', { numberIs: [0] }, 'Remote Desktop', 1),
  'rdp.policy-deny-connections': fx('switch-off-remote-desktop', 'delete', { numberIs: [0] }, 'Remote Desktop'),

  'lockin.task-manager': fx('remove-lockin-policy', 'delete', THERE, 'Task Manager'),
  'lockin.registry-editor': fx('remove-lockin-policy', 'delete', THERE, 'Registry Editor'),
  'lockin.lock-workstation': fx('remove-lockin-policy', 'delete', THERE, 'locking the PC'),
  'lockin.change-password': fx('remove-lockin-policy', 'delete', THERE, 'changing the password'),
  'lockin.fast-user-switching': fx('remove-lockin-policy', 'delete', THERE, 'Switch user'),
  'lockin.display-settings': fx('remove-lockin-policy', 'delete', THERE, 'display settings'),
  'lockin.forced-wallpaper': fx('remove-lockin-policy', 'delete', THERE, 'the choice of desktop background'),
  'lockin.command-prompt': fx('remove-lockin-policy', 'delete', THERE, 'Command Prompt'),
  'lockin.run': fx('remove-lockin-policy', 'delete', THERE, 'Run'),
  'lockin.control-panel': fx('remove-lockin-policy', 'delete', THERE, 'Control Panel and Settings'),
  'lockin.folder-options': fx('remove-lockin-policy', 'delete', THERE, 'Folder Options'),
  'lockin.desktop': fx('remove-lockin-policy', 'delete', THERE, 'the desktop icons and right-click'),
  'lockin.shut-down': fx('remove-lockin-policy', 'delete', THERE, 'Shut down and Restart'),
  'lockin.log-off': fx('remove-lockin-policy', 'delete', THERE, 'Sign out'),
  'lockin.start-menu-log-off': fx('remove-lockin-policy', 'delete', THERE, 'Sign out on the Start menu'),
  'lockin.search': fx('remove-lockin-policy', 'delete', THERE, 'search'),
  'lockin.right-click': fx('remove-lockin-policy', 'delete', THERE, 'right-click menus'),
  'lockin.taskbar-right-click': fx('remove-lockin-policy', 'delete', THERE, 'right-click on the taskbar'),
  'lockin.windows-key': fx('remove-lockin-policy', 'delete', THERE, 'Windows-key shortcuts'),
  'lockin.hide-drives': fx('remove-lockin-policy', 'delete', THERE, 'the hidden drives'),
  'lockin.block-drives': fx('remove-lockin-policy', 'delete', THERE, 'the blocked drives'),
  'lockin.taskbar-settings': fx('remove-lockin-policy', 'delete', THERE, 'taskbar settings'),
  'lockin.settings-folders': fx('remove-lockin-policy', 'delete', THERE, 'Settings on the Start menu'),
  'lockin.disallow-run': fx('remove-lockin-policy', 'delete', THERE, 'the blocked programs'),
  'lockin.restrict-run': fx('remove-lockin-policy', 'delete', THERE, 'the programs that were not on the allowed list'),

  'proxy.enable': fx('remove-proxy', 'set-dword', { numberIs: [1] }, 'the proxy', 0),
  'proxy.server': fx('remove-proxy', 'delete', THERE, 'the proxy address'),
  'proxy.auto-config': fx('remove-proxy', 'delete', THERE, 'the proxy script'),
  'proxy.chrome-mode': fx('remove-proxy', 'delete', THERE, 'the proxy forced on Chrome'),
  'proxy.chrome-server': fx('remove-proxy', 'delete', THERE, 'the proxy forced on Chrome'),
  'proxy.chrome-auto-config': fx('remove-proxy', 'delete', THERE, 'the proxy forced on Chrome'),
  'proxy.edge-mode': fx('remove-proxy', 'delete', THERE, 'the proxy forced on Edge'),
  'proxy.edge-server': fx('remove-proxy', 'delete', THERE, 'the proxy forced on Edge'),
  'proxy.edge-auto-config': fx('remove-proxy', 'delete', THERE, 'the proxy forced on Edge'),
});
const SETTINGS_ACTIONS = deepFreeze(ACTION_IDS.filter((id) => ACTIONS[id].target.values === 'settings'));

/**
 * The fix for one `setting` row, or null with the reason there is none.
 * @param {object} row  a schema `setting` row
 * @returns {{fix: object|null, why: ''|'no-fix'|'not-as-expected'|'value-cut'|'secret'}}
 */
function settingFix(row) {
  if (!isPlainObject(row) || typeof row.settingId !== 'string' || !own(S.SETTINGS, row.settingId)) return { fix: null, why: 'no-fix' };
  if (S.SETTINGS[row.settingId].secret) return { fix: null, why: 'secret' };
  if (!own(SETTING_FIXES, row.settingId)) return { fix: null, why: 'no-fix' };
  const fix = SETTING_FIXES[row.settingId];
  if (row.present !== true) return { fix: null, why: 'not-as-expected' };
  if (fix.when.numberIs && !fix.when.numberIs.includes(row.number)) return { fix: null, why: 'not-as-expected' };
  // A value that was cut in the scan could not be written back whole, so it is not touched.
  if (row.textCut === true || row.valueKind === 'other' || row.valueKind === null) return { fix: null, why: 'value-cut' };
  return { fix, why: '' };
}

// ---------------------------------------------------------------------------
// 2. The safety rules, as statements a test can hold us to
// ---------------------------------------------------------------------------
// by: who must enforce it. 'contract' = a validator in this file (named in
// `check`); 'main' = the engine in the main process; 'powershell' = the action
// script. A rule with more than one is enforced by each of them separately:
// none may rely on another having checked.
const SAFETY_RULES = deepFreeze([
  { id: 'renderer-sends-ids-only', by: ['contract', 'main'], check: 'validateRendererRequest',
    rule: 'The renderer may only ever send { jobId, findingId, actionId } and an optional typed reason. Any other field is refused.' },
  { id: 'main-resolves-target', by: ['contract', 'main'], check: 'buildTarget',
    rule: 'Main resolves the real target from the scan it stored for that job, never from text the renderer sent. A finding offers an action only as { actionId, rows: [{ checkId, rowKey }] }; a key that matches no row, or more than one, is refused.' },
  { id: 'one-finding-one-confirmation', by: ['main'], check: null,
    rule: 'A fix only ever happens after the technician confirms that one finding. There is no "Fix all", and one request carries one action.' },
  { id: 'powershell-table-only', by: ['contract', 'powershell'], check: 'validatePsRequest',
    rule: 'The PowerShell side receives one validated JSON request in the environment variable TM_SCAM_ACTION and refuses anything that is not in its own copy of the action table and the settings-fix table. A request never carries a registry path to write or a command line to run that did not come from the stored scan.' },
  { id: 'recheck-first', by: ['contract', 'powershell', 'main'], check: 'RECHECK_FACTS',
    rule: 'The target is re-read first. If it differs from the scan the action stops with "changed-since-scan" and changes nothing.' },
  { id: 'journal-before-change', by: ['contract', 'main'], check: 'validateJournal',
    rule: 'The journal intent is written to the job folder BEFORE the change and the result after. If the intent cannot be written, nothing is changed. Main is the only writer of the journal: the action script never writes to the stick.' },
  { id: 'move-or-export-never-delete', by: ['contract', 'powershell'], check: 'lintActionSource',
    rule: 'Nothing is ever deleted that can be moved or exported instead: files are moved to quarantine; a registry value or hosts line is recorded in the journal before it is removed; services, tasks, firewall rules and accounts are disabled, never deleted. The one deletion is a quarantined file past its date.' },
  { id: 'process-must-match', by: ['contract', 'powershell'], check: 'ACTIONS',
    rule: 'A process is stopped only when its pid, path and start time all still match the scan.' },
  { id: 'protected-targets', by: ['contract', 'main', 'powershell'], check: 'protectedReason',
    rule: 'Nothing under the Windows folder, nothing signed by Microsoft as part of Windows, nothing belonging to the shop\'s own agent (owner label "ours") and nothing to do with this app is ever a valid target.' },
  { id: 'uninstaller-only-when-trusted', by: ['contract', 'main', 'powershell'], check: 'chooseRemovalMethod',
    rule: 'An untrusted program\'s own uninstaller is never run. It runs only when the program\'s identity is "certain" and the uninstaller has a valid signature, or the program is an MSI product code removed through Windows Installer. Otherwise removal means: stop, disable, quarantine its files and remove its start-up entries.' },
  { id: 'no-restart', by: ['contract', 'powershell'], check: 'lintActionSource',
    rule: 'No action restarts the PC, signs anyone out, or asks a tool to restart.' },
  { id: 'no-secrets-in-journal', by: ['contract', 'main'], check: 'validateJournalEntry',
    rule: 'The journal never holds a secret: no password, token, key or Syncro detail, and a setting marked secret can never be a target.' },
  { id: 'accounts-disable-only', by: ['contract', 'powershell'], check: 'buildTarget',
    rule: 'An unknown administrator account is only ever disabled: never deleted, never the customer\'s chosen account, never the account the app runs as, never the last enabled administrator.' },
  { id: 'bad-result-is-not-done', by: ['contract', 'main'], check: 'settleResult',
    rule: 'A result that is missing, malformed or for another request never reads as "done": it is "failed" and the finding is checked again.' },
  { id: 'stick-only', by: ['main'], check: null,
    rule: 'Customer PC facts (account names, paths, the job folder) stay on the USB stick: never synced, uploaded, logged or put in a Syncro note.' },
  { id: 'syncro-gate', by: ['contract', 'main'], check: 'maySendToSyncro',
    rule: 'Nothing is sent to Syncro for a scam job unless the job is sound and in state "clean". Anything unreadable or unexpected means no.' },
]);

// --- Protected targets ---------------------------------------------------------

/**
 * @typedef {object} Protect  what main tells every check and the action script to keep its hands off
 * @property {string[]} appRoots  folders of this app (where it runs from, its data folder)
 * @property {number[]} pids      this app's own processes
 * @property {string[]} paths     folders and files of findings whose owner label is 'ours'
 * @property {string} [windowsDir] the Windows folder as the scan's PC reports it, when known
 * @property {string[]} [sids]    accounts never to switch off: the job's chosen account (fix-and-join
 *                                change, review ADV2-05: the row's isChosen flag alone was the only guard)
 */

const under = (key, root) => !!root && (key === root || key.startsWith(root + '\\'));

/** A full path on a lettered drive: no UNC, no device path, no "..", no "/", no empty part, no wildcard, no stream, no control character. */
function isLocalPath(p) {
  if (typeof p !== 'string' || p.length < 4 || p.length > S.TEXT_MAX_CHARS) return false;
  if (!/^[A-Za-z]:\\[^\u0000-\u001f"<>|?*/]+$/.test(p)) return false;   // "/" is a separator to Windows too, so it is refused outright
  if (p.slice(2).includes(':')) return false;                       // an alternate data stream
  return !p.split('\\').some((seg, i) => i > 0 && (seg === '' || seg === '..' || seg === '.' || /[. ]$/.test(seg)));
}

/**
 * Why a path may never be a target, or '' when nothing here forbids it.
 * The static half of the rule: the action script re-checks on the PC with the
 * real Windows folder, the real (resolved) path and the file's signature.
 * @param {string} p
 * @param {Protect} [protect]
 * @returns {''|'bad-path'|'windows-folder'|'this-app'|'ours'}
 */
function protectedReason(p, protect) {
  if (!isLocalPath(p)) return 'bad-path';
  const key = S.pathKey(p);
  // Any drive's \Windows, so a second Windows on another drive is covered as well.
  if (/^[a-z]:\\windows(\\|$)/.test(key)) return 'windows-folder';
  const pr = isPlainObject(protect) ? protect : {};
  if (typeof pr.windowsDir === 'string' && under(key, S.pathKey(pr.windowsDir))) return 'windows-folder';
  for (const r of Array.isArray(pr.appRoots) ? pr.appRoots : []) if (typeof r === 'string' && under(key, S.pathKey(r))) return 'this-app';
  for (const r of Array.isArray(pr.paths) ? pr.paths : []) if (typeof r === 'string' && under(key, S.pathKey(r))) return 'ours';
  return '';
}

const PRODUCT_CODE = /^\{[0-9A-Fa-f]{8}-([0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}\}$/;

/**
 * How a program may be removed (rule 'uninstaller-only-when-trusted').
 * @param {object} f
 * @param {object} f.row            the `uninstall` row
 * @param {string|null} f.identity  the finding's identity level (schema.IDENTITY_LEVELS)
 * @param {string|null} f.owner     the finding's owner label
 * @param {object|null} f.uninstallerFile  the `file` row of the program the uninstall command starts, when the scan has one
 * @returns {{method: 'msi'|'own-uninstaller'|'dismantle'|'none', why: string}}
 *   'dismantle' = no uninstaller is run: offer the DISMANTLE_ORDER actions. 'none' = never touched (ours).
 */
function chooseRemovalMethod(f) {
  const o = isPlainObject(f) ? f : {};
  const row = o.row;
  if (o.owner === 'ours') return { method: 'none', why: 'ours' };
  if (!isPlainObject(row) || typeof row.keyName !== 'string') return { method: 'dismantle', why: 'no-uninstall-entry' };
  const cmd = typeof row.uninstallString === 'string' ? row.uninstallString : '';
  // An MSI: the key is the product code and the command is Windows Installer for that same code.
  const guid = PRODUCT_CODE.test(row.keyName) ? row.keyName : '';
  if (guid && /^\s*"?([A-Za-z]:\\Windows\\System32\\)?msiexec(\.exe)?"?\s+\/[XxIi]\s*\{/i.test(cmd) && cmd.toUpperCase().includes(guid.toUpperCase())) return { method: 'msi', why: 'windows-installer' };
  const file = o.uninstallerFile;
  if (o.identity === 'certain' && isPlainObject(file) && file.exists === true && file.sigStatus === 'Valid' && typeof file.signerSubject === 'string' && file.signerSubject && isLocalPath(file.path) && cmd) {
    return { method: 'own-uninstaller', why: 'certain-and-signed' };
  }
  return { method: 'dismantle', why: o.identity === 'certain' ? 'uninstaller-not-signed' : 'identity-not-certain' };
}

// --- Building a target from stored scan rows -------------------------------------

const firstDate = (row, source) => {
  const hit = Array.isArray(row.dates) ? row.dates.find((x) => isPlainObject(x) && x.source === source && S.isIsoUtc(x.utc)) : null;
  return hit ? hit.utc : null;
};
class Refuse extends Error {
  constructor(code) { super(code); this.code = code; }
}
const need = (ok, code) => { if (!ok) throw new Refuse(code); };
const seenState = (row) => ({ settingId: row.settingId, scope: row.scope, present: row.present, valueKind: row.valueKind, number: row.number, text: row.text });

function settingsTarget(actionId, rows, ctx) {
  const values = rows.map((r) => {
    const { fix, why } = settingFix(r);
    need(fix, why === 'value-cut' ? 'value-cut' : 'action-not-offered');
    need(fix.action === actionId, 'action-not-offered');
    return seenState(r);
  });
  const needsSid = values.some((v) => v.scope === 'profile');
  need(!needsSid || S.isSid(ctx.profileSid), 'bad-request');
  return { profileSid: needsSid ? ctx.profileSid : null, values };
}

const BUILDERS = {
  'stop-process': ([r]) => {
    const startUtc = firstDate(r, 'process-start');
    need(typeof r.path === 'string' && r.path && startUtc, 'cannot-match-process');
    need(r.isOsBinary !== true, 'protected-target');
    return { pid: r.pid, name: r.name, path: r.path, startUtc };
  },
  'stop-service': ([r]) => {
    need(typeof r.exePath === 'string' && r.exePath, 'cannot-match-process');
    return { name: r.name, pid: r.pid, exePath: r.exePath };
  },
  'disconnect-network': (rows) => ({ interfaceAliases: rows.map((r) => r.interfaceAlias) }),
  'remove-program': ([r], ctx) => {
    const m = chooseRemovalMethod({ row: r, identity: ctx.identity, owner: ctx.owner, uninstallerFile: ctx.uninstallerFile });
    need(m.method !== 'none', 'ours');
    need(m.method === 'msi' || m.method === 'own-uninstaller', 'uninstaller-not-trusted');
    const msi = m.method === 'msi';
    return {
      hive: r.hive, keyName: r.keyName, displayName: r.displayName, method: m.method,
      productCode: msi ? r.keyName : null,
      uninstallString: msi ? null : r.uninstallString,
      uninstallerPath: msi ? null : ctx.uninstallerFile.path,
      signerSubject: msi ? null : ctx.uninstallerFile.signerSubject,
    };
  },
  'quarantine-file': ([r]) => {
    need(r.exists === true && r.cloudOnly !== true, 'action-not-offered');
    need(r.isOsBinary !== true, 'protected-target');
    const createdUtc = firstDate(r, 'file-created');
    const modifiedUtc = firstDate(r, 'file-modified');
    need(typeof r.sizeBytes === 'number' && createdUtc && modifiedUtc, 'cannot-match-file');
    return { path: r.path, sizeBytes: r.sizeBytes, createdUtc, modifiedUtc };
  },
  'remove-defender-exclusion': ([r]) => ({ kind: r.kind, source: r.source, value: r.value }),
  'resume-windows-update': (rows, ctx) => settingsTarget('resume-windows-update', rows, ctx),
  'remove-lockin-policy': (rows, ctx) => settingsTarget('remove-lockin-policy', rows, ctx),
  'switch-off-remote-desktop': (rows, ctx) => settingsTarget('switch-off-remote-desktop', rows, ctx),
  'remove-proxy': (rows, ctx) => settingsTarget('remove-proxy', rows, ctx),
  'remove-startup-entry': ([r]) => {
    need(r.kind === 'run-key' || r.kind === 'runonce-key', 'action-not-offered');
    need(typeof r.command === 'string' && r.command && typeof r.exePath === 'string' && r.exePath, 'action-not-offered');
    need(r.exeExists === false, 'program-not-gone');
    return { kind: r.kind, scope: r.scope, location: r.location, name: r.name, command: r.command, exePath: r.exePath };
  },
  'remove-startup-shortcut': ([r]) => {
    need(r.kind === 'startup-folder', 'action-not-offered');
    need(typeof r.exePath === 'string' && r.exePath, 'action-not-offered');
    need(r.exeExists === false, 'program-not-gone');
    return { path: r.location, name: r.name, command: r.command, exePath: r.exePath };
  },
  'disable-scheduled-task': ([r]) => {
    need(r.kind === 'scheduled-task', 'action-not-offered');
    need(r.enabled !== false, 'already-so');
    return { taskPath: r.location, taskName: r.name, command: r.command };
  },
  'disable-service': ([r]) => {
    need(typeof r.imagePath === 'string' && r.imagePath && typeof r.exePath === 'string' && r.exePath, 'action-not-offered');
    need(r.startMode !== 'disabled', 'already-so');
    need(typeof r.startMode === 'string', 'action-not-offered');
    return { name: r.name, imagePath: r.imagePath, exePath: r.exePath, startMode: r.startMode };
  },
  'remove-hosts-line': ([r]) => {
    need(r.defaultPath === true, 'not-default-hosts');
    return { path: r.path, lineNumber: r.lineNumber, raw: r.raw };
  },
  'remove-port-proxy': ([r]) => ({ kind: r.kind, listen: r.listen, connect: r.connect }),
  'disable-firewall-rule': ([r]) => {
    need(r.active !== false, 'already-so');
    return { ruleId: r.ruleId, appPath: r.appPath };
  },
  'disable-account': ([r], c) => {
    need(r.accountExists === true && typeof r.name === 'string' && r.name, 'action-not-offered');
    need(r.isChosen !== true, 'chosen-account');
    // Review ADV2-05: never rely on the collector's flag alone.
    need(!(typeof c.profileSid === 'string' && r.sid === c.profileSid), 'chosen-account');
    need(r.isRunningAs !== true, 'running-account');
    need(r.enabled !== false, 'already-so');
    return { sid: r.sid, name: r.name };
  },
  // Built from quarantine records main read itself, not from scan rows: expiredQuarantineTarget().
  'delete-expired-quarantine': () => { throw new Refuse('action-not-offered'); },
};

/**
 * Find the one stored row a finding points at.
 * @param {object[]} checks  the scan's check results as main stored them
 * @param {string} checkId
 * @param {string} key       schema.rowKey() of the row
 * @returns {{ok: true, row: object}|{ok: false, error: 'row-not-found'|'row-ambiguous'}}
 */
function findRow(checks, checkId, key) {
  const check = (Array.isArray(checks) ? checks : []).filter((c) => isPlainObject(c) && c.id === checkId);
  if (check.length !== 1 || typeof key !== 'string' || !Array.isArray(check[0].rows)) return { ok: false, error: 'row-not-found' };
  const hits = check[0].rows.filter((r) => S.rowKey(checkId, r) === key);
  if (hits.length === 0) return { ok: false, error: 'row-not-found' };
  if (hits.length > 1) return { ok: false, error: 'row-ambiguous' };
  return { ok: true, row: hits[0] };
}

/**
 * Build an action's target from rows of the STORED scan (never from anything
 * the renderer sent). The result has been through validateTarget.
 * @param {string} actionId
 * @param {{checkId: string, row: object}[]} rows  the rows the finding points at, already found with findRow
 * @param {object} [ctx]
 * @param {string} [ctx.profileSid]        the job's chosen account
 * @param {string} [ctx.identity]          remove-program: the finding's identity level
 * @param {string} [ctx.owner]             the finding's owner label; 'ours' refuses every action
 * @param {object} [ctx.uninstallerFile]   remove-program: the `file` row of the uninstaller
 * @param {Protect} [ctx.protect]
 * @returns {{ok: true, target: object}|{ok: false, error: string}}  error is a key of ACTION_ERRORS
 */
function buildTarget(actionId, rows, ctx) {
  const c = isPlainObject(ctx) ? ctx : {};
  if (typeof actionId !== 'string' || !own(ACTIONS, actionId)) return { ok: false, error: 'not-in-table' };
  const def = ACTIONS[actionId];
  if (c.owner === 'ours') return { ok: false, error: 'ours' };
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MULTI_MAX || (def.rows === 'one' && rows.length !== 1)) return { ok: false, error: 'action-not-offered' };
  for (const r of rows) {
    if (!isPlainObject(r) || !isPlainObject(r.row) || !def.appliesTo.includes(r.checkId)) return { ok: false, error: 'action-not-offered' };
    // The stored row must itself be sound: a row the contract would refuse is never acted on.
    if (S.validateCheck({ id: r.checkId, status: 'failed', rows: [r.row], coverageFrom: null, ms: 0, error: 'error' }).length) return { ok: false, error: 'row-not-found' };
  }
  let target;
  try {
    target = BUILDERS[actionId](rows.map((r) => r.row), c);
  } catch (e) {
    return { ok: false, error: e instanceof Refuse ? e.code : 'bad-request' };
  }
  const problems = validateTarget(actionId, target, c.protect);
  if (problems.length) return { ok: false, error: problems.some((p) => p.startsWith('protected:')) ? 'protected-target' : 'bad-request' };
  return { ok: true, target };
}

/**
 * The target for deleting quarantined files past their date, from records main read itself.
 * @param {object[]} records  quarantine records
 * @param {string} nowUtc
 * @returns {{ok: true, target: {quarantineIds: string[]}}|{ok: false, error: 'not-expired'}}
 */
function expiredQuarantineTarget(records, nowUtc) {
  const ids = (Array.isArray(records) ? records : []).filter((r) => quarantineExpired(r, nowUtc)).map((r) => r.quarantineId);
  const unique = [...new Set(ids)];
  if (!unique.length) return { ok: false, error: 'not-expired' };
  return { ok: true, target: { quarantineIds: unique.slice(0, MULTI_MAX) } };
}

// Which target fields are paths the protection rule looks at.
const PROTECTED_FIELDS = deepFreeze({
  'stop-process': ['path'], 'stop-service': ['exePath'], 'quarantine-file': ['path'], 'remove-startup-shortcut': ['path'],
  'disable-service': ['exePath'], 'remove-program': ['uninstallerPath'],
  // Review ADV2-09: a firewall rule naming a Windows program or the shop's agent is never switched off.
  'disable-firewall-rule': ['appPath'],
});

function fieldFault(spec, v) {
  const text = (x) => typeof x === 'string' && x.length > 0 && x.length <= S.TEXT_MAX_CHARS && !CONTROL_BUT_TAB.test(x);
  if (typeof spec === 'string') {
    switch (spec) {
      case 'string': return text(v) ? '' : 'must be text';
      case 'string?': return v === null || text(v) ? '' : 'must be text or null';
      case 'number': return isInt(v) ? '' : 'must be a whole number, 0 or more';
      case 'path': return isLocalPath(v) ? '' : 'must be a full path on a local drive';
      case 'iso': return S.isIsoUtc(v) ? '' : 'must be an ISO date in UTC ending in Z';
      case 'sid': return S.isSid(v) ? '' : 'must be an account SID';
      case 'sid?': return v === null || S.isSid(v) ? '' : 'must be an account SID or null';
      case 'strings': return Array.isArray(v) && v.length >= 1 && v.length <= MULTI_MAX && v.every(text) && new Set(v).size === v.length ? '' : 'must be a short list of different texts';
      case 'quarantine-ids': return Array.isArray(v) && v.length >= 1 && v.length <= MULTI_MAX && v.every(isQuarantineId) && new Set(v).size === v.length ? '' : 'must be a short list of quarantine ids';
      case 'settings': return settingsFault(v);
      default: return 'has an unknown type in the contract';
    }
  }
  if (spec && spec.oneOf) return (v === null && spec.nullable) || spec.oneOf.includes(v) ? '' : 'is not one of the allowed values';
  return 'has an unknown type in the contract';
}

const SEEN_KEYS = ['settingId', 'scope', 'present', 'valueKind', 'number', 'text'];
function settingsFault(v) {
  if (!(Array.isArray(v) && v.length >= 1 && v.length <= MULTI_MAX)) return 'must be a short list of settings';
  const seen = new Set();
  for (const e of v) {
    if (!isPlainObject(e) || Object.keys(e).length !== SEEN_KEYS.length || !SEEN_KEYS.every((k) => own(e, k))) return 'has an entry with the wrong fields';
    if (typeof e.settingId !== 'string' || !own(SETTING_FIXES, e.settingId) || S.SETTINGS[e.settingId].secret) return 'names a setting that has no fix';
    if (!S.SETTINGS[e.settingId].scopes.includes(e.scope)) return 'names a setting in a place it is not read';
    if (seen.has(e.settingId + '|' + e.scope)) return 'names a setting twice';
    seen.add(e.settingId + '|' + e.scope);
    if (e.present !== true || !S.SETTING_KINDS.includes(e.valueKind) || e.valueKind === 'other') return 'has a setting that is not there to fix';
    if (!(e.number === null || (typeof e.number === 'number' && Number.isFinite(e.number)))) return 'has a number that is not a number';
    if (!(e.text === null || (typeof e.text === 'string' && e.text.length <= S.SETTING_TEXT_MAX_CHARS))) return 'has text that is too long';
  }
  return '';
}

/**
 * Is this target sound for this action? Lists the problems; [] means sound.
 * Problems name the field and the fault and never repeat a value. A problem
 * that starts "protected:" means the target is one we never touch.
 * @param {string} actionId
 * @param {any} target
 * @param {Protect} [protect]
 * @returns {string[]}
 */
function validateTarget(actionId, target, protect) {
  if (typeof actionId !== 'string' || !own(ACTIONS, actionId)) return ['action: is not in the table'];
  if (!isPlainObject(target)) return ['target: must be an object'];
  const def = ACTIONS[actionId];
  const problems = [];
  for (const k of Object.keys(def.target)) {
    if (!own(target, k)) { problems.push('target.' + k + ': is missing'); continue; }
    const fault = fieldFault(def.target[k], target[k]);
    if (fault) problems.push('target.' + k + ': ' + fault);
  }
  for (const k of Object.keys(target)) if (!own(def.target, k)) problems.push('target: unexpected field');
  if (problems.length) return problems;

  for (const k of PROTECTED_FIELDS[actionId] || []) {
    if (target[k] === null) continue;
    // A firewall rule's program is plain text (the collector expands what it can):
    // only a full local path is judged here; act.ps1 expands and re-checks it on the PC.
    if (actionId === 'disable-firewall-rule' && !isLocalPath(target[k])) {
      if (/^%(systemroot|windir)%/i.test(target[k])) problems.push('protected: target.' + k + ' (windows-folder)');
      continue;
    }
    const why = protectedReason(target[k], protect);
    if (why) problems.push('protected: target.' + k + ' (' + why + ')');
  }
  if (actionId === 'disable-account' && isPlainObject(protect) && Array.isArray(protect.sids) && protect.sids.includes(target.sid)) problems.push('protected: target.sid (chosen-account)');
  if (SETTINGS_ACTIONS.includes(actionId)) {
    if (target.values.some((v) => SETTING_FIXES[v.settingId].action !== actionId)) problems.push('target.values: has a setting that belongs to another action');
    if (target.values.some((v) => v.scope === 'profile') !== (target.profileSid !== null)) problems.push('target.profileSid: is needed when, and only when, a setting is the chosen account\'s');
  }
  if (actionId === 'remove-program') {
    const msi = target.method === 'msi';
    if (msi !== (target.productCode !== null) || msi === (target.uninstallString !== null) || msi === (target.uninstallerPath !== null) || msi === (target.signerSubject !== null)) problems.push('target: the fields do not go with the removal method');
    else if (msi && !PRODUCT_CODE.test(target.productCode)) problems.push('target.productCode: must be a product code');
    else if (msi && target.productCode !== target.keyName) problems.push('target.productCode: must be the entry\'s own key');
    else if (!msi && !isLocalPath(target.uninstallerPath)) problems.push('target.uninstallerPath: must be a full path on a local drive');
  }
  if (actionId === 'remove-hosts-line') {
    if (!/^[a-z]:\\windows\\system32\\drivers\\etc\\hosts$/.test(S.pathKey(target.path))) problems.push('target.path: must be the hosts file in the Windows folder');
    if (target.lineNumber < 1) problems.push('target.lineNumber: must be 1 or more');
    if (target.raw.length > S.HOSTS_LINE_MAX_CHARS) problems.push('target.raw: is too long');
  }
  if (actionId === 'remove-startup-entry' && !isRunKey(target.kind, target.scope, target.location)) problems.push('target.location: must be one of the start-up keys the scan reads');
  if (actionId === 'disable-scheduled-task') {
    const parts = target.taskPath.split('\\');
    if (!(target.taskPath.startsWith('\\') && parts.length >= 2 && parts.slice(1).every((x) => x && x !== '.' && x !== '..') && !/[/:*?"<>|]/.test(target.taskPath))) problems.push('target.taskPath: must be a task path that starts with a backslash');
    else if (parts[parts.length - 1] !== target.taskName) problems.push('target.taskName: must be the last part of the task path');
    // Windows keeps its own tasks under \Microsoft: those are never switched off here.
    else if (/^\\microsoft(\\|$)/i.test(target.taskPath)) problems.push('protected: target.taskPath (windows-component)');
  }
  // Process numbers 0 and 4 are Windows itself.
  if ((actionId === 'stop-process' || actionId === 'stop-service') && target.pid < 5) problems.push('protected: target.pid (windows-component)');
  return problems;
}

/**
 * The words for one action on one target. Values from the PC are returned as
 * text for textContent, never as HTML.
 * @returns {{label: string, confirm: string, kindSays: string}|null}
 */
function actionText(actionId, target) {
  if (typeof actionId !== 'string' || !own(ACTIONS, actionId) || !isPlainObject(target)) return null;
  const def = ACTIONS[actionId];
  let thing = '';
  if (def.thing && typeof target[def.thing] === 'string') thing = target[def.thing];
  else if (actionId === 'remove-lockin-policy' && Array.isArray(target.values)) {
    thing = [...new Set(target.values.map((v) => (isPlainObject(v) && typeof v.settingId === 'string' && own(SETTING_FIXES, v.settingId) ? SETTING_FIXES[v.settingId].plain : '')).filter(Boolean))].join(', ');
  } else if (actionId === 'remove-hosts-line') thing = String(target.raw || '').trim().split(/\s+/).slice(1).join(', ') || 'That name';
  const fill = (t) => t.replace(/\{thing\}/g, () => thing || 'this');
  return { label: fill(def.label), confirm: fill(def.confirm), kindSays: ACTION_KINDS[def.kind].says };
}

/** The action ids whose rows CAN come from this check (shape only; judgement decides what is offered). */
function actionsForCheck(checkId) {
  return ACTION_IDS.filter((id) => ACTIONS[id].appliesTo.includes(checkId));
}

// ---------------------------------------------------------------------------
// 3. Requests, results and the journal
// ---------------------------------------------------------------------------

const JOB_ID = /^scam-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
function isJobId(v) { return typeof v === 'string' && JOB_ID.test(v); }
const FINDING_ID = /^[a-z][a-z-]{1,20}:[^\u0000-\u001f\u007f]{1,300}$/;
function isFindingId(v) { return typeof v === 'string' && FINDING_ID.test(v); }
const reasonFault = (r) => (typeof r === 'string' && r.length <= REASON_MAX_CHARS && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(r) ? '' : 'must be text of ' + REASON_MAX_CHARS + ' characters or fewer');

/**
 * What the renderer may send to ask for a fix or record a decision. Exactly
 * these fields; anything else is refused, so no target, path or command can
 * ride along.
 * @typedef {object} ActionRequest
 * @property {string} jobId
 * @property {string} findingId   the finding's id, as judgement gave it
 * @property {string} actionId    a key of ACTIONS, or 'leave' / 'undo-leave'
 * @property {string} [reason]    typed by the technician; needed for 'leave'
 */
const RENDERER_KEYS = deepFreeze(['jobId', 'findingId', 'actionId', 'reason']);

/** @returns {string[]} problems; [] means sound */
function validateRendererRequest(obj) {
  if (!isPlainObject(obj)) return ['request: must be an object'];
  const problems = [];
  for (const k of Object.keys(obj)) if (!RENDERER_KEYS.includes(k)) problems.push('request: unexpected field');
  if (!isJobId(obj.jobId)) problems.push('request.jobId: is not a job id');
  if (!isFindingId(obj.findingId)) problems.push('request.findingId: is not a finding id');
  const known = typeof obj.actionId === 'string' && (own(ACTIONS, obj.actionId) || DECISION_IDS.includes(obj.actionId));
  if (!known) problems.push('request.actionId: is not in the table');
  if (own(obj, 'reason')) {
    const fault = reasonFault(obj.reason);
    if (fault) problems.push('request.reason: ' + fault);
  }
  if (obj.actionId === 'leave' && !(typeof obj.reason === 'string' && obj.reason.trim())) problems.push('request.reason: say why this is being left');
  return problems;
}

/**
 * What the renderer may send to put one fix back.
 * @typedef {object} PutBackRequest
 * @property {string} jobId
 * @property {number} entrySeq   the journal seq of the RESULT entry to reverse
 * @property {string} [reason]
 */
const PUT_BACK_KEYS = deepFreeze(['jobId', 'entrySeq', 'reason']);

/** @returns {string[]} problems; [] means sound */
function validatePutBackRequest(obj) {
  if (!isPlainObject(obj)) return ['request: must be an object'];
  const problems = [];
  for (const k of Object.keys(obj)) if (!PUT_BACK_KEYS.includes(k)) problems.push('request: unexpected field');
  if (!isJobId(obj.jobId)) problems.push('request.jobId: is not a job id');
  if (!isInt(obj.entrySeq, 1)) problems.push('request.entrySeq: must be a journal entry number');
  if (own(obj, 'reason')) {
    const fault = reasonFault(obj.reason);
    if (fault) problems.push('request.reason: ' + fault);
  }
  return problems;
}

// --- Main -> PowerShell ----------------------------------------------------------
// One JSON value in one environment variable (the same route as the collectors'
// TM_SCAM_INPUT, for the same reasons), every non-ASCII character as \uXXXX.
//
// TWO PHASES, so the journal can be written in between:
//   1. mode 'recheck'  reads only. Returns 'ready' with the full `before` state,
//                      or says why not. Changes nothing.
//   2. main writes the journal intent (target and `before`) to the job folder.
//   3. mode 'apply'    re-reads, compares with `expect` (the `before` from step
//                      1), and only then changes. Returns `after`.
//   4. main writes the journal result.
// 'put-back' is one call: `expect` is the state the fix left (`after`), and
// `restore` is the state to write back (`before`). Main journals intent and
// result around it in the same way.
const ACTION_ENV = 'TM_SCAM_ACTION';
const ACTION_MODES = deepFreeze(['recheck', 'apply', 'put-back']);
const REQUEST_ID = /^[0-9a-f]{16}$/;
const PS_KEYS = deepFreeze(['schema', 'mode', 'requestId', 'jobId', 'seq', 'actionId', 'target', 'expect', 'restore', 'protect']);
const PROTECT_KEYS = deepFreeze(['appRoots', 'pids', 'paths', 'windowsDir', 'sids']);
const STATE_MAX_CHARS = 12000;
// Windows allows 32,767 characters for one environment variable, name included.
const ACTION_ENV_MAX_CHARS = 30000;

/**
 * @typedef {object} PsRequest
 * @property {number} schema       ACTIONS_SCHEMA_VERSION
 * @property {'recheck'|'apply'|'put-back'} mode
 * @property {string} requestId    16 hex; the result must echo it
 * @property {string} jobId
 * @property {number} seq          the journal seq of this action's intent (recheck: the seq it will get)
 * @property {string} actionId     a key of ACTIONS
 * @property {object} target       exactly ACTIONS[actionId].target
 * @property {object|null} expect  apply: the `before` that recheck returned. put-back: the `after` the fix left. recheck: null
 * @property {object|null} restore put-back: the `before` to write back. Otherwise null
 * @property {Protect} protect
 */

function protectFault(p) {
  if (!isPlainObject(p)) return 'must be an object';
  if (Object.keys(p).some((k) => !PROTECT_KEYS.includes(k))) return 'has an unexpected field';
  const paths = (v) => Array.isArray(v) && v.length <= 200 && v.every((x) => isLocalPath(x) || (typeof x === 'string' && /^[A-Za-z]:\\$/.test(x)));   // a drive root: the app at the top of the stick
  if (!paths(p.appRoots) || p.appRoots.length < 1) return 'must name this app\'s own folders';
  if (!paths(p.paths)) return 'paths must be a list of local paths';
  if (!(Array.isArray(p.pids) && p.pids.length >= 1 && p.pids.length <= 200 && p.pids.every((n) => isInt(n, 1)))) return 'must name this app\'s own processes';
  if (own(p, 'windowsDir') && !isLocalPath(p.windowsDir)) return 'windowsDir must be a local path';
  if (own(p, 'sids') && !(Array.isArray(p.sids) && p.sids.length <= 20 && p.sids.every((x) => S.isSid(x)))) return 'sids must be a short list of account SIDs';
  return '';
}

// Field names that must never appear anywhere in a journal entry or a state.
const SECRET_NAME = /pass(word|phrase|wd)?|secret|token|api[-_]?key|subdomain|credential|recovery[-_]?(key|password)|product[-_]?key|wifi|private[-_]?key|cookie/i;
function secretNameIn(v, depth) {
  const d = depth || 0;
  if (v === null || typeof v !== 'object') return false;
  if (d > 12) return true;
  if (Array.isArray(v)) return v.some((x) => secretNameIn(x, d + 1));
  return Object.keys(v).some((k) => SECRET_NAME.test(k) || secretNameIn(v[k], d + 1));
}

/**
 * Is this state object (a `before`, `after`, `expect` or `restore`) allowed for this action?
 * Only the action's own state fields, nothing that looks like a secret, and not large.
 * @returns {string} '' when sound
 */
function stateFault(actionId, state) {
  if (!isPlainObject(state)) return 'must be an object';
  const allowed = ACTIONS[actionId].state;
  if (Object.keys(state).some((k) => !allowed.includes(k))) return 'has a field this action does not record';
  if (secretNameIn(state)) return 'has a field that looks like a secret';
  let size = 0;
  try { size = JSON.stringify(state).length; } catch (e) { size = Infinity; }
  if (size > STATE_MAX_CHARS) return 'is larger than the contract allows';
  if (own(state, 'values')) {
    const v = state.values;
    if (!(Array.isArray(v) && v.length >= 1 && v.length <= MULTI_MAX && v.every((e) => isPlainObject(e) && typeof e.settingId === 'string' && own(SETTING_FIXES, e.settingId) && !S.SETTINGS[e.settingId].secret))) return 'names a setting that has no fix';
  }
  return '';
}

/** @returns {string[]} problems; [] means sound */
function validatePsRequest(obj) {
  if (!isPlainObject(obj)) return ['request: must be an object'];
  const problems = [];
  for (const k of Object.keys(obj)) if (!PS_KEYS.includes(k)) problems.push('request: unexpected field');
  for (const k of PS_KEYS) if (!own(obj, k)) problems.push('request.' + k + ': is missing');
  if (obj.schema !== ACTIONS_SCHEMA_VERSION) problems.push('request.schema: must be ' + ACTIONS_SCHEMA_VERSION);
  if (!ACTION_MODES.includes(obj.mode)) problems.push('request.mode: is not one of ' + ACTION_MODES.join(', '));
  if (!(typeof obj.requestId === 'string' && REQUEST_ID.test(obj.requestId))) problems.push('request.requestId: must be 16 hex characters');
  if (!isJobId(obj.jobId)) problems.push('request.jobId: is not a job id');
  if (!isInt(obj.seq, 1)) problems.push('request.seq: must be a journal entry number');
  const known = typeof obj.actionId === 'string' && own(ACTIONS, obj.actionId);
  if (!known) { problems.push('request.actionId: is not in the table'); return problems; }
  const pf = protectFault(obj.protect);
  if (pf) problems.push('request.protect: ' + pf);
  problems.push(...validateTarget(obj.actionId, obj.target, pf ? undefined : obj.protect).map((p) => 'request.' + p));
  const def = ACTIONS[obj.actionId];
  const state = (name, wanted) => {
    if (!wanted) { if (obj[name] !== null) problems.push('request.' + name + ': must be null in mode ' + obj.mode); return; }
    const fault = stateFault(obj.actionId, obj[name]);
    if (fault) problems.push('request.' + name + ': ' + fault);
  };
  if (ACTION_MODES.includes(obj.mode)) {
    state('expect', obj.mode !== 'recheck');
    state('restore', obj.mode === 'put-back');
    if (obj.mode === 'put-back' && def.putBack === null) problems.push('request.mode: this action cannot be put back');
  }
  let size = Infinity;
  try { size = asciiJson(obj).length; } catch (e) { size = Infinity; }
  if (size > ACTION_ENV_MAX_CHARS) problems.push('request: is too large to hand to PowerShell');
  return problems;
}

/**
 * The `env` object for ps-runner. Throws when the request is not sound, so an
 * unsound request can never reach PowerShell.
 * @param {PsRequest} request
 * @returns {{ TM_SCAM_ACTION: string }}
 */
function actionEnv(request) {
  const problems = validatePsRequest(request);
  if (problems.length) throw new Error('The fix request is not valid: ' + problems.slice(0, 3).join('; '));
  return { [ACTION_ENV]: asciiJson(request) };
}

// --- PowerShell -> main -----------------------------------------------------------

// The five outcomes of a fix or a put-back, and 'ready' (recheck only: nothing
// has been done yet).
const RESULT_STATUSES = deepFreeze(['done', 'nothing-to-do', 'changed-since-scan', 'refused', 'failed']);
const RECHECK_READY = 'ready';

// error: null for done / ready; otherwise "<code>" or "<code>: detail". `says`
// is what the technician reads: what went wrong and what to do. The detail is
// written on the customer's PC: shown to the technician, never logged or synced.
const ACTION_ERRORS = deepFreeze({
  // nothing-to-do
  'already-so': { status: 'nothing-to-do', says: 'It was already that way, so nothing was changed. Scan again to bring the list up to date.' },
  // changed-since-scan
  changed: { status: 'changed-since-scan', says: 'This has changed since the scan, so nothing was done. Scan again and look at it afresh.' },
  // refused: nothing was changed, by rule
  'bad-request': { status: 'refused', says: 'The request was not one this app makes, so nothing was done. Close the job screen, open it again and try once more.' },
  'not-in-table': { status: 'refused', says: 'That is not something this app can do, so nothing was done.' },
  'job-not-open': { status: 'refused', says: 'This job is not open, so nothing can be changed. Open the job, or start a new one.' },
  'no-job-folder': { status: 'refused', says: 'The job folder on the USB stick cannot be written, so nothing was changed. Check the stick is plugged in and not full, then try again.' },
  'journal-not-written': { status: 'refused', says: 'The record of this fix could not be written to the USB stick first, so nothing was changed. Check the stick, then try again.' },
  'finding-not-found': { status: 'refused', says: 'That finding is not in this job\'s latest scan. Scan again.' },
  'action-not-offered': { status: 'refused', says: 'That fix is not offered for this finding, so nothing was done.' },
  'row-not-found': { status: 'refused', says: 'The scan no longer holds what this fix points at. Scan again.' },
  'row-ambiguous': { status: 'refused', says: 'The scan holds more than one thing this fix could mean, so nothing was done. Deal with it by hand.' },
  'reason-needed': { status: 'refused', says: 'Type why this is being left, then try again.' },
  'protected-target': { status: 'refused', says: 'This is part of Windows or of this app, so it is never changed here.' },
  ours: { status: 'refused', says: 'This belongs to the shop\'s own support agent, so it is never changed here.' },
  'uninstaller-not-trusted': { status: 'refused', says: 'This program\'s own uninstaller is not trusted enough to run. Stop it, switch off what starts it and quarantine its files instead.' },
  'program-not-gone': { status: 'refused', says: 'The program this entry starts is still on the PC. Quarantine the program first, then remove the entry.' },
  'cannot-match-process': { status: 'refused', says: 'Windows did not give enough about this program to be sure of stopping the right one. Disconnect the PC, then restart it instead.' },
  'cannot-match-file': { status: 'refused', says: 'The scan did not record enough about this file to be sure of moving the right one. Scan again.' },
  'too-large': { status: 'refused', says: 'This is too long to be handled safely here, so nothing was done. Change it by hand.' },
  'value-cut': { status: 'refused', says: 'This setting\'s value was too long to record in full, so it could not be put back afterwards. Change it by hand.' },
  'not-default-hosts': { status: 'refused', says: 'Windows has been pointed at a different hosts file. Put that right by hand first.' },
  'removable-drive': { status: 'refused', says: 'The file is not on a fixed drive inside this PC, so it is not moved.' },
  'chosen-account': { status: 'refused', says: 'This is the customer\'s own account, so it is never switched off here.' },
  'running-account': { status: 'refused', says: 'This app is running as that account, so it cannot be switched off.' },
  'last-administrator': { status: 'refused', says: 'This is the only administrator account that is switched on. Switching it off would lock the PC.' },
  'not-admin': { status: 'refused', says: 'This app is not running as administrator, so nothing was changed. Close it and start it again from the stick.' },
  'constrained-language': { status: 'refused', says: 'PowerShell is locked down on this PC, so fixes cannot run here.' },
  'cannot-undo': { status: 'refused', says: 'This kind of fix cannot be put back.' },
  'already-put-back': { status: 'refused', says: 'This has already been put back.' },
  'not-a-fix': { status: 'refused', says: 'That journal entry is not a finished fix, so there is nothing to put back.' },
  'changed-since-fix': { status: 'refused', says: 'This has been changed again since the fix, so it was not put back. Look at it by hand.' },
  'original-place-taken': { status: 'refused', says: 'Something else is now where the file used to be, so it was not put back.' },
  'quarantine-expired': { status: 'refused', says: 'The 30 days are up, so the file is no longer put back.' },
  'quarantine-missing': { status: 'refused', says: 'The quarantined file or its record is no longer there.' },
  'hash-mismatch': { status: 'refused', says: 'The quarantined file is not the file that was put there, so it was not put back.' },
  'not-expired': { status: 'refused', says: 'No quarantined file is past its 30 days yet.' },
  // failed: tried, or could not tell
  'access-denied': { status: 'failed', says: 'Windows refused. Security software may be protecting it: check, then try again.' },
  'in-use': { status: 'failed', says: 'It is in use. Stop the program first, then try again.' },
  'tool-failed': { status: 'failed', says: 'Windows\' own tool reported a failure. Scan again to see what state it is in.' },
  'partly-done': { status: 'failed', says: 'Only part of this was done. Scan again to see what is left.' },
  'script-timeout': { status: 'failed', says: 'The fix took too long and was stopped. Scan again to see what state it is in.' },
  'script-failed': { status: 'failed', says: 'The fix did not run (PowerShell crashed, was blocked, or is missing). Nothing is known to have changed: scan again.' },
  'malformed-result': { status: 'failed', says: 'The fix did not report back properly, so it is not known whether it worked. Scan again.' },
  error: { status: 'failed', says: 'Something unexpected went wrong. Scan again to see what state it is in.' },
});

const RESULT_KEYS = deepFreeze(['schema', 'requestId', 'actionId', 'mode', 'status', 'error', 'differs', 'before', 'after', 'ms', 'notes']);

/**
 * What the action script prints (one JSON object on stdout).
 * @typedef {object} ActionResult
 * @property {number} schema
 * @property {string} requestId       echoed
 * @property {string} actionId        echoed
 * @property {'recheck'|'apply'|'put-back'} mode  echoed
 * @property {'ready'|'done'|'nothing-to-do'|'changed-since-scan'|'refused'|'failed'} status  'ready' only in mode recheck
 * @property {string|null} error      null for ready / done; otherwise a key of ACTION_ERRORS, optionally ": detail"
 * @property {string[]} differs       keys of RECHECK_FACTS that no longer hold (names only, never values)
 * @property {object|null} before     the state found (fields: ACTIONS[actionId].state). Needed with ready and done
 * @property {object|null} after      the state left. Needed with done; with failed when anything may have changed
 * @property {number} ms
 * @property {string[]} notes         short remarks (at most 8 of 300 characters)
 */

const errorCodeOf = (error) => (typeof error === 'string' ? error.split(':')[0].trim() : '');

/** @returns {string[]} problems; [] means sound */
function validateResult(obj) {
  if (!isPlainObject(obj)) return ['result: must be an object'];
  const problems = [];
  for (const k of Object.keys(obj)) if (!RESULT_KEYS.includes(k)) problems.push('result: unexpected field');
  for (const k of RESULT_KEYS) if (!own(obj, k)) problems.push('result.' + k + ': is missing');
  if (obj.schema !== ACTIONS_SCHEMA_VERSION) problems.push('result.schema: must be ' + ACTIONS_SCHEMA_VERSION);
  if (!(typeof obj.requestId === 'string' && REQUEST_ID.test(obj.requestId))) problems.push('result.requestId: must be 16 hex characters');
  const known = typeof obj.actionId === 'string' && own(ACTIONS, obj.actionId);
  if (!known) problems.push('result.actionId: is not in the table');
  if (!ACTION_MODES.includes(obj.mode)) problems.push('result.mode: is not one of ' + ACTION_MODES.join(', '));
  const st = obj.status;
  const ready = st === RECHECK_READY;
  if (!(ready || RESULT_STATUSES.includes(st))) problems.push('result.status: is not a known status');
  if (ready && obj.mode !== 'recheck') problems.push('result.status: ready is only for a recheck');
  if (st === 'done' && obj.mode === 'recheck') problems.push('result.status: a recheck changes nothing, so it cannot be done');
  if (!(typeof obj.ms === 'number' && Number.isFinite(obj.ms) && obj.ms >= 0)) problems.push('result.ms: must be a number, 0 or more');
  if (!(Array.isArray(obj.notes) && obj.notes.length <= S.NOTES_MAX && obj.notes.every((x) => typeof x === 'string' && x.length > 0 && x.length <= S.NOTE_MAX_CHARS))) problems.push('result.notes: must be a list of at most ' + S.NOTES_MAX + ' short texts');
  if (!(Array.isArray(obj.differs) && obj.differs.length <= 30 && obj.differs.every((x) => typeof x === 'string' && own(RECHECK_FACTS, x)))) problems.push('result.differs: must be a list of known facts');
  else if (known && obj.differs.some((x) => !ACTIONS[obj.actionId].recheck.includes(x))) problems.push('result.differs: names a fact this action does not check');

  if (ready || st === 'done') {
    if (obj.error !== null) problems.push('result.error: must be null when status is ' + st);
  } else if (RESULT_STATUSES.includes(st)) {
    if (!(typeof obj.error === 'string' && obj.error.trim() && obj.error.length <= S.ERROR_MAX_CHARS)) problems.push('result.error: status ' + st + ' must say why');
    else {
      const code = errorCodeOf(obj.error);
      if (!own(ACTION_ERRORS, code)) problems.push('result.error: must start with a known code');
      else if (ACTION_ERRORS[code].status !== st) problems.push('result.error: that code does not go with status ' + st);
    }
  }
  if (st === 'changed-since-scan' && Array.isArray(obj.differs) && obj.differs.length === 0) problems.push('result.differs: changed-since-scan must name what changed');
  if (known) {
    for (const name of ['before', 'after']) {
      if (obj[name] === null || obj[name] === undefined) continue;
      const fault = stateFault(obj.actionId, obj[name]);
      if (fault) problems.push('result.' + name + ': ' + fault);
    }
    if ((ready || st === 'done') && obj.before === null) problems.push('result.before: is needed with status ' + st);
    if (st === 'done' && obj.after === null) problems.push('result.after: is needed with status done');
    if (obj.mode === 'recheck' && obj.after !== null) problems.push('result.after: a recheck changes nothing, so it has no state after');
    if ((st === 'refused' || st === 'changed-since-scan' || st === 'nothing-to-do') && obj.after !== null) problems.push('result.after: nothing was changed, so there is no state after');
  }
  return problems;
}

/**
 * A result for a request that did not get a sound one.
 * @param {PsRequest} request
 * @param {string} error  a key of ACTION_ERRORS with status 'failed' or 'refused', optionally ": detail"
 * @returns {ActionResult}
 */
function failedResult(request, error) {
  const r = isPlainObject(request) ? request : {};
  const code = errorCodeOf(error);
  const def = own(ACTION_ERRORS, code) && (ACTION_ERRORS[code].status === 'failed' || ACTION_ERRORS[code].status === 'refused') ? ACTION_ERRORS[code] : null;
  return {
    schema: ACTIONS_SCHEMA_VERSION, requestId: typeof r.requestId === 'string' ? r.requestId : '', actionId: typeof r.actionId === 'string' ? r.actionId : '',
    mode: typeof r.mode === 'string' ? r.mode : '', status: def ? def.status : 'failed', error: def ? String(error).slice(0, S.ERROR_MAX_CHARS) : 'error',
    differs: [], before: null, after: null, ms: 0, notes: [],
  };
}

/**
 * Exactly one result for a request, whatever the script printed. A sound
 * result for THIS request passes through. Anything else is 'failed' with
 * 'malformed-result': it never reads as done (rule 'bad-result-is-not-done').
 * @param {PsRequest} request  the request that was sent
 * @param {any} raw            what ps-runner resolved with
 * @returns {ActionResult}
 */
function settleResult(request, raw) {
  if (!isPlainObject(raw)) return failedResult(request, 'malformed-result: the script did not return an object');
  // PowerShell 5.1 prints a one-item list as a bare value and an empty one as null.
  const fixed = Object.assign({}, raw, { differs: S.asArray(raw.differs), notes: S.asArray(raw.notes) });
  const problems = validateResult(fixed);
  if (isPlainObject(request)) {
    if (fixed.requestId !== request.requestId) problems.unshift('result.requestId: is not the request that was sent');
    if (fixed.actionId !== request.actionId) problems.unshift('result.actionId: is not the action that was asked for');
    if (fixed.mode !== request.mode) problems.unshift('result.mode: is not the mode that was asked for');
  } else problems.unshift('request: is missing');
  if (problems.length) return failedResult(request, 'malformed-result: ' + problems.slice(0, 3).join('; '));
  return fixed;
}

// --- The journal -------------------------------------------------------------------
// <job folder>\journal.jsonl: one JSON object per line, appended and never
// rewritten. Main is its only writer.
//
//   phase 'intent'    written BEFORE the change: what is about to be done, to
//                     what, and the state found. result is null.
//   phase 'result'    written after: the state left and how it went. intentSeq
//                     is its intent's seq.
//   phase 'decision'  the technician left a finding alone (or took that back).
//                     actionId is 'leave' or 'undo-leave'; nothing was changed.
// An intent with no result means the app or the PC stopped mid-fix: the state
// is NOT known, the finding is checked again, and the job cannot be clean.
// A put-back is an intent/result pair like any other, with actionId
// 'put-back' and `reverses` = the seq of the RESULT entry it puts back.
const JOURNAL_FILE = 'journal.jsonl';
const JOURNAL_VERSION = 1;
const JOURNAL_PHASES = deepFreeze(['intent', 'result', 'decision']);
const PUT_BACK_ID = 'put-back';
const JOURNAL_MAX_ENTRIES = 20000;
const JOURNAL_KEYS = deepFreeze(['v', 'jobId', 'seq', 'atUtc', 'phase', 'intentSeq', 'actionId', 'findingId', 'target', 'before', 'after', 'result', 'reverses', 'reason']);

/**
 * @typedef {object} JournalEntry
 * @property {number} v                JOURNAL_VERSION
 * @property {string} jobId
 * @property {number} seq              1, 2, 3 ... with no gap
 * @property {string} atUtc            ISO UTC, from the app's clock
 * @property {'intent'|'result'|'decision'} phase
 * @property {number|null} intentSeq   result: the seq of its intent. Otherwise null
 * @property {string} actionId         a key of ACTIONS, 'put-back', 'leave' or 'undo-leave'
 * @property {string} findingId
 * @property {object|null} target      the action's target (for a put-back: the target of the fix it reverses). null for a decision
 * @property {object|null} before      the state found before the change (ACTIONS[..].state fields)
 * @property {object|null} after       result only: the state left
 * @property {{status: string, error: string|null, differs: string[]}|null} result  result only
 * @property {number|null} reverses    put-back only: the seq of the result entry it reverses
 * @property {string|null} reason      what the technician typed, if anything
 */

/**
 * Is this one journal entry sound? Lists the problems; [] means sound.
 * `stateActionId` is the action whose target and state fields a put-back entry
 * must follow (the action being reversed): validateJournal works it out.
 * @param {any} e
 * @param {string} [stateActionId]
 * @returns {string[]}
 */
function validateJournalEntry(e, stateActionId) {
  if (!isPlainObject(e)) return ['entry: must be an object'];
  const problems = [];
  for (const k of Object.keys(e)) if (!JOURNAL_KEYS.includes(k)) problems.push('entry: unexpected field');
  for (const k of JOURNAL_KEYS) if (!own(e, k)) problems.push('entry.' + k + ': is missing');
  if (e.v !== JOURNAL_VERSION) problems.push('entry.v: must be ' + JOURNAL_VERSION);
  if (!isJobId(e.jobId)) problems.push('entry.jobId: is not a job id');
  if (!isInt(e.seq, 1)) problems.push('entry.seq: must be a whole number, 1 or more');
  if (!S.isIsoUtc(e.atUtc)) problems.push('entry.atUtc: must be an ISO date in UTC ending in Z');
  if (!JOURNAL_PHASES.includes(e.phase)) problems.push('entry.phase: is not one of ' + JOURNAL_PHASES.join(', '));
  if (!isFindingId(e.findingId)) problems.push('entry.findingId: is not a finding id');
  if (!(e.reason === null || !reasonFault(e.reason))) problems.push('entry.reason: must be short text or null');
  if (secretNameIn(e)) problems.push('entry: has a field that looks like a secret');

  const putBack = e.actionId === PUT_BACK_ID;
  if (e.phase === 'decision') {
    if (!DECISION_IDS.includes(e.actionId)) problems.push('entry.actionId: a decision is leave or undo-leave');
    for (const k of ['intentSeq', 'target', 'before', 'after', 'result', 'reverses']) if (e[k] !== null) problems.push('entry.' + k + ': must be null for a decision');
    if (e.actionId === 'leave' && !(typeof e.reason === 'string' && e.reason.trim())) problems.push('entry.reason: leaving a finding needs a reason');
    return problems;
  }
  const stateOf = putBack ? stateActionId : e.actionId;
  const known = typeof stateOf === 'string' && own(ACTIONS, stateOf);
  if (!putBack && !known) problems.push('entry.actionId: is not in the table');
  if (putBack ? !isInt(e.reverses, 1) : e.reverses !== null) problems.push('entry.reverses: is the entry a put-back reverses, and null otherwise');
  if (known) {
    if (validateTarget(stateOf, e.target).length) problems.push('entry.target: is not a sound target for this action');
    for (const name of ['before', 'after']) {
      if (e[name] === null || e[name] === undefined) continue;
      const fault = stateFault(stateOf, e[name]);
      if (fault) problems.push('entry.' + name + ': ' + fault);
    }
  } else if (!isPlainObject(e.target)) problems.push('entry.target: must be an object');

  if (e.phase === 'intent') {
    if (e.intentSeq !== null) problems.push('entry.intentSeq: must be null for an intent');
    if (e.result !== null || e.after !== null) problems.push('entry: an intent is written before the change, so it has no result and no state after');
    if (e.before === null) problems.push('entry.before: an intent records the state found');
  }
  if (e.phase === 'result') {
    if (!(isInt(e.intentSeq, 1) && isInt(e.seq, 1) && e.intentSeq < e.seq)) problems.push('entry.intentSeq: must be the seq of an earlier intent');
    const r = e.result;
    if (!isPlainObject(r) || Object.keys(r).sort().join() !== 'differs,error,status') problems.push('entry.result: must be { status, error, differs }');
    else {
      if (!RESULT_STATUSES.includes(r.status)) problems.push('entry.result.status: is not a known status');
      const code = errorCodeOf(r.error);
      if (r.status === 'done' ? r.error !== null : !(typeof r.error === 'string' && r.error.length <= S.ERROR_MAX_CHARS && own(ACTION_ERRORS, code) && ACTION_ERRORS[code].status === r.status)) problems.push('entry.result.error: does not go with the status');
      if (!(Array.isArray(r.differs) && r.differs.every((x) => typeof x === 'string' && own(RECHECK_FACTS, x)))) problems.push('entry.result.differs: must be a list of known facts');
      if (r.status === 'done' && e.after === null) problems.push('entry.after: a finished fix records the state it left');
    }
  }
  return problems;
}

/**
 * Is this whole journal sound, read in order? Lists the problems; [] means sound.
 * Holds the journal to: seq 1, 2, 3 with no gap; one job; every result has its
 * own earlier intent for the same action, finding and target, and no intent
 * has two results; a put-back reverses a finished fix of a kind that can be
 * put back, once.
 * @param {any[]} entries
 * @returns {string[]}
 */
function validateJournal(entries) {
  if (!Array.isArray(entries)) return ['journal: must be a list'];
  if (entries.length > JOURNAL_MAX_ENTRIES) return ['journal: has more entries than the contract allows'];
  const problems = [];
  const bySeq = new Map();
  const closed = new Set();      // intents that have their result
  const reversed = new Set();    // result seqs a finished put-back has reversed
  const jobId = entries.length && isPlainObject(entries[0]) ? entries[0].jobId : null;
  // The action a put-back entry's target and state belong to: the action of the fix it reverses.
  const reversedAction = (x) => {
    const fix = isInt(x.reverses, 1) ? bySeq.get(x.reverses) : null;
    return fix && fix.actionId !== PUT_BACK_ID && typeof fix.actionId === 'string' && own(ACTIONS, fix.actionId) ? fix.actionId : undefined;
  };
  entries.forEach((e, i) => {
    const at = 'journal[' + i + ']';
    const stateAction = isPlainObject(e) && e.actionId === PUT_BACK_ID ? reversedAction(e) : undefined;
    const faults = validateJournalEntry(e, stateAction);
    problems.push(...faults.slice(0, 3).map((p) => at + ' ' + p));
    if (!isPlainObject(e)) return;
    if (e.seq !== i + 1) problems.push(at + '.seq: must be ' + (i + 1) + ' (no gaps, nothing out of order)');
    if (e.jobId !== jobId) problems.push(at + '.jobId: every entry belongs to the same job');
    bySeq.set(e.seq, e);
    if (e.phase === 'result') {
      const intent = bySeq.get(e.intentSeq);
      if (!intent || intent.phase !== 'intent') problems.push(at + '.intentSeq: there is no intent with that seq');
      else {
        if (closed.has(e.intentSeq)) problems.push(at + '.intentSeq: that intent already has a result');
        closed.add(e.intentSeq);
        if (intent.actionId !== e.actionId || intent.findingId !== e.findingId || intent.reverses !== e.reverses || JSON.stringify(intent.target) !== JSON.stringify(e.target)) problems.push(at + ': does not match its intent (action, finding, target)');
      }
      if (e.actionId === PUT_BACK_ID && isPlainObject(e.result) && e.result.status === 'done') reversed.add(e.reverses);
    }
    if (e.actionId === PUT_BACK_ID && e.phase === 'intent') {
      const fix = bySeq.get(e.reverses);
      if (!fix || fix.seq >= e.seq || fix.phase !== 'result' || fix.actionId === PUT_BACK_ID || !isPlainObject(fix.result) || fix.result.status !== 'done') problems.push(at + '.reverses: is not a finished fix');
      else if (!own(ACTIONS, fix.actionId) || ACTIONS[fix.actionId].putBack === null) problems.push(at + '.reverses: that kind of fix cannot be put back');
      else if (reversed.has(e.reverses)) problems.push(at + '.reverses: that fix has already been put back');
      else if (JSON.stringify(fix.target) !== JSON.stringify(e.target)) problems.push(at + '.target: must be the target of the fix it reverses');
    }
  });
  return problems;
}

/** One journal line: ASCII-only JSON and a line feed. Throws when the entry is not sound on its own. */
function journalLine(entry, stateActionId) {
  const problems = validateJournalEntry(entry, stateActionId);
  if (problems.length) throw new Error('The journal entry is not valid: ' + problems.slice(0, 3).join('; '));
  return asciiJson(entry) + '\n';
}

/** Intents that have no result: a fix that was interrupted. Their state is not known. */
function openIntents(entries) {
  const list = Array.isArray(entries) ? entries.filter(isPlainObject) : [];
  const closed = new Set(list.filter((e) => e.phase === 'result').map((e) => e.intentSeq));
  return list.filter((e) => e.phase === 'intent' && !closed.has(e.seq));
}

/**
 * May the fix recorded at this seq be put back? Answers from the journal alone
 * (the PC is still re-read at put-back time, like any fix).
 * @param {JournalEntry[]} entries  the whole journal, in order
 * @param {number} seq              the seq of a RESULT entry
 * @returns {{ok: true, entry: JournalEntry}|{ok: false, error: string}}  error is a key of ACTION_ERRORS
 */
function canPutBack(entries, seq) {
  if (validateJournal(entries).length) return { ok: false, error: 'bad-request' };
  const e = entries.find((x) => x.seq === seq);
  if (!e || e.phase !== 'result' || e.actionId === PUT_BACK_ID || !e.result || e.result.status !== 'done') return { ok: false, error: 'not-a-fix' };
  if (ACTIONS[e.actionId].putBack === null) return { ok: false, error: 'cannot-undo' };
  const tries = entries.filter((x) => x.actionId === PUT_BACK_ID && x.reverses === seq);
  if (tries.some((x) => x.phase === 'result' && x.result.status === 'done')) return { ok: false, error: 'already-put-back' };
  // An interrupted put-back leaves the state unknown: not offered again until someone has looked.
  if (openIntents(entries).some((x) => x.actionId === PUT_BACK_ID && x.reverses === seq)) return { ok: false, error: 'changed-since-fix' };
  return { ok: true, entry: e };
}

// ---------------------------------------------------------------------------
// 4. The job folder on the USB stick, and the quarantine folder on the PC
// ---------------------------------------------------------------------------

// Everything about one scam job lives in ONE folder under the app's portable
// data folder on the stick:
//
//   <data folder>\scam\<jobId>\
//     job.json                  the job itself (validateJob)
//     scan-001.json, scan-002.json ...   each scan's settled checks, main-only fields stripped
//     journal.jsonl             every fix, put-back and decision (validateJournal)
//     evidence\manifest.json    one entry per evidence file (validateManifest; CR-12)
//     evidence\files\0001-<name>.evidence ...   copies of tool logs and the hosts file
//     report\                   the customer handout, when one is made
//
// Naming: the folder is the job id and nothing else. No customer name, PC name
// or ticket number appears in any file or folder NAME, so a look at the stick
// in Explorer gives nothing away.
// Never synced, uploaded or logged: logs record counts only.
const JOB_FOLDER = deepFreeze({
  root: 'scam',                         // under the app's data folder on the stick
  jobFile: 'job.json',
  scanFile: 'scan-NNN.json',            // scanFileName(n)
  journalFile: JOURNAL_FILE,
  evidenceDir: 'evidence',
  manifestFile: 'evidence\\manifest.json',
  evidenceFilesDir: 'evidence\\files',
  reportDir: 'report',
  caps: {
    scans: 99,                           // scan files per job
    scanBytes: 50 * 1024 * 1024,         // one scan file
    evidenceFileBytes: 50 * 1024 * 1024, // one evidence file; a bigger one is not copied and the manifest says so
    evidenceBytes: 500 * 1024 * 1024,    // all evidence of one job
    evidenceFiles: 2000,
    journalEntries: JOURNAL_MAX_ENTRIES,
  },
  // Kept for this many days after the job is closed, then the whole folder is
  // deleted the next time the app starts from the stick. An open or clean job
  // is never deleted by the app.
  retentionDaysAfterClose: 90,
  rules: [
    'The job folder is on the USB stick. If the app\'s data folder is not on the stick it runs from, a scam job cannot be started (no-job-folder).',
    'Scan results are stored with main-only fields stripped (storableScan), so the stick never holds what the renderer may not see.',
    'Executables are never copied to the stick: evidence is tool logs and the hosts file only (evidenceSourceAllowed). An installer that was found stays on the PC in quarantine and is listed in the manifest with its SHA-256.',
    'An evidence file is copied by main (never by the action script), its SHA-256 is worked out from the COPY and checked against the original, and its manifest entry is written before any fix touches the original.',
    'Nothing in the folder is synced, uploaded or logged. Logs carry counts only.',
  ],
});

const pad = (n, w) => String(n).padStart(w, '0');
/** "scan-007.json" */
function scanFileName(n) {
  if (!isInt(n, 1) || n > JOB_FOLDER.caps.scans) throw new Error('A job holds scans 1 to ' + JOB_FOLDER.caps.scans);
  return 'scan-' + pad(n, 3) + '.json';
}

/**
 * A new job id: "scam-20261220T101500Z-3fa9c2d1". Says when, and nothing about who.
 * @param {string} nowUtc    ISO UTC
 * @param {string} [hex8]    8 hex characters; random when left out
 */
function newJobId(nowUtc, hex8) {
  if (!S.isIsoUtc(nowUtc)) throw new Error('A job id needs the time in UTC');
  const tail = hex8 === undefined ? crypto.randomBytes(4).toString('hex') : hex8;
  if (!/^[0-9a-f]{8}$/.test(tail)) throw new Error('A job id ends in 8 hex characters');
  return 'scam-' + nowUtc.slice(0, 10).replace(/-/g, '') + 'T' + nowUtc.slice(11, 19).replace(/:/g, '') + 'Z-' + tail;
}

/**
 * Tells "the same PC" across jobs: 16 hex characters from the computer name
 * and the machine part of a local account's SID. (An online-only account's
 * SID is not tied to the PC, so then it is the name alone.) Not a secret and
 * not proof: a hint for "is there an open job for this PC".
 */
function pcKeyFor(computerName, profileSid) {
  const name = typeof computerName === 'string' ? computerName.trim().toLowerCase() : '';
  const m = typeof profileSid === 'string' ? /^(S-1-5-21-\d+-\d+-\d+)-\d+$/.exec(profileSid) : null;
  return crypto.createHash('sha256').update(name + '|' + (m ? m[1] : '')).digest('hex').slice(0, 16);
}

/** The settled checks of a scan as they may be written to the stick: main-only fields stripped. */
function storableScan(checks) {
  return (Array.isArray(checks) ? checks : []).map((c) => S.stripMainOnly(c));
}

// --- The job itself (its states are the Syncro gate: section 5) --------------------

// open    scanning and fixing. Syncro is switched off for this PC.
// clean   every finding is fixed or left with a reason, a scan AFTER the last
//         change agrees, and the technician has said so. The one state in
//         which anything may go to Syncro.
// closed  finished. Nothing more is changed or sent. closedAs says how:
//         'clean' (it was clean first) or 'abandoned' (closed while open).
const JOB_STATES = deepFreeze(['open', 'clean', 'closed']);
const JOB_TRANSITIONS = deepFreeze({
  open: ['clean', 'closed'],     // open -> closed is "abandoned"
  clean: ['open', 'closed'],     // clean -> open when a later scan finds something, or a fix is put back
  closed: [],
});
const JOB_VERSION = 1;
const JOB_KEYS = deepFreeze(['v', 'jobId', 'state', 'createdUtc', 'updatedUtc', 'cleanUtc', 'closedUtc', 'closedAs', 'pcKey', 'computerName', 'profileSid', 'profileName', 'sinceUtc', 'ticketNumber', 'scans', 'journalSeq', 'syncro', 'purgeAfterUtc']);

/**
 * job.json
 * @typedef {object} Job
 * @property {number} v
 * @property {string} jobId
 * @property {'open'|'clean'|'closed'} state
 * @property {string} createdUtc
 * @property {string} updatedUtc
 * @property {string|null} cleanUtc      when it was last marked clean; null while open
 * @property {string|null} closedUtc
 * @property {'clean'|'abandoned'|null} closedAs
 * @property {string} pcKey              pcKeyFor()
 * @property {string|null} computerName  customer PC fact: stays on the stick
 * @property {string} profileSid         the chosen account
 * @property {string|null} profileName   customer PC fact: stays on the stick
 * @property {string} sinceUtc           the chosen date
 * @property {number|null} ticketNumber  the Syncro ticket number the technician typed, if any
 * @property {number} scans              how many scan files the job has
 * @property {number} journalSeq         the last journal seq written (0 = none)
 * @property {{notePostedUtc: string|null}} syncro
 * @property {string|null} purgeAfterUtc closed only: the folder may be deleted after this
 */

/** @returns {string[]} problems; [] means sound */
function validateJob(job) {
  if (!isPlainObject(job)) return ['job: must be an object'];
  const p = [];
  for (const k of Object.keys(job)) if (!JOB_KEYS.includes(k)) p.push('job: unexpected field');
  for (const k of JOB_KEYS) if (!own(job, k)) p.push('job.' + k + ': is missing');
  if (job.v !== JOB_VERSION) p.push('job.v: must be ' + JOB_VERSION);
  if (!isJobId(job.jobId)) p.push('job.jobId: is not a job id');
  if (!JOB_STATES.includes(job.state)) p.push('job.state: is not one of ' + JOB_STATES.join(', '));
  for (const k of ['createdUtc', 'updatedUtc', 'sinceUtc']) if (!S.isIsoUtc(job[k])) p.push('job.' + k + ': must be an ISO date in UTC ending in Z');
  for (const k of ['cleanUtc', 'closedUtc', 'purgeAfterUtc']) if (!(job[k] === null || S.isIsoUtc(job[k]))) p.push('job.' + k + ': must be null or an ISO date in UTC ending in Z');
  if (!(typeof job.pcKey === 'string' && /^[0-9a-f]{16}$/.test(job.pcKey))) p.push('job.pcKey: must be 16 hex characters');
  for (const k of ['computerName', 'profileName']) if (!(job[k] === null || (typeof job[k] === 'string' && job[k].length <= 260 && !CONTROL.test(job[k])))) p.push('job.' + k + ': must be short text or null');
  if (!S.isSid(job.profileSid)) p.push('job.profileSid: must be an account SID');
  if (!(job.ticketNumber === null || (isInt(job.ticketNumber, 1) && job.ticketNumber <= 999999999))) p.push('job.ticketNumber: must be a ticket number or null');
  if (!(isInt(job.scans) && job.scans <= JOB_FOLDER.caps.scans)) p.push('job.scans: must be a count of scan files');
  if (!(isInt(job.journalSeq) && job.journalSeq <= JOURNAL_MAX_ENTRIES)) p.push('job.journalSeq: must be the last journal entry number');
  if (!(isPlainObject(job.syncro) && Object.keys(job.syncro).join() === 'notePostedUtc' && (job.syncro.notePostedUtc === null || S.isIsoUtc(job.syncro.notePostedUtc)))) p.push('job.syncro: must be { notePostedUtc }');
  if (!(job.closedAs === null || job.closedAs === 'clean' || job.closedAs === 'abandoned')) p.push('job.closedAs: must be clean, abandoned or null');
  if (p.length) return p;

  // The state and its dates must tell one story.
  if (job.state === 'open' && (job.cleanUtc !== null || job.closedUtc !== null || job.closedAs !== null || job.purgeAfterUtc !== null)) p.push('job: an open job has no clean or closed date');
  if (job.state === 'clean' && (job.cleanUtc === null || job.closedUtc !== null || job.closedAs !== null || job.purgeAfterUtc !== null)) p.push('job: a clean job has a clean date and no closed date');
  if (job.state === 'closed') {
    if (job.closedUtc === null || job.closedAs === null || job.purgeAfterUtc === null) p.push('job: a closed job says when and how it was closed and when it may be deleted');
    else if ((job.closedAs === 'clean') !== (job.cleanUtc !== null)) p.push('job: closed as clean needs a clean date, and abandoned has none');
  }
  // A note can only ever have been posted from a job that was clean.
  if (job.syncro.notePostedUtc !== null && job.cleanUtc === null) p.push('job: a Syncro note can only have been posted after the job was clean');
  if (job.state === 'clean' && job.scans < 1) p.push('job: a job cannot be clean without a scan');
  return p;
}

/** May a job move from one state to another? */
function canMove(from, to) {
  return typeof from === 'string' && own(JOB_TRANSITIONS, from) && JOB_TRANSITIONS[from].includes(to);
}

/**
 * May this job be marked clean? Every answer must be right; anything missing means no.
 * @param {object} s
 * @param {object} s.counts            findings by status, from the latest judgement (every schema.FINDING_STATUSES key)
 * @param {number} s.openIntents       fixes that were interrupted and not yet followed by a finished scan (fix-and-join change,
 *                                     review ADV2-03: a later scan settles an interrupted fix, so the refusal below can be cleared)
 * @param {string} s.lastScanUtc       when the latest scan finished
 * @param {string|null} s.lastChangeUtc  when the last fix or put-back result was journalled (null = none)
 * @param {boolean} s.couldNotCheckAccepted  the technician has seen the checks that could not run and accepts them
 * @param {boolean} s.confirmed        the technician has said the PC is clean
 * @returns {{ok: boolean, why: string[]}}  why: plain UK English, one line per thing still in the way
 */
function mayMarkClean(s) {
  const why = [];
  const o = isPlainObject(s) ? s : {};
  const c = isPlainObject(o.counts) ? o.counts : null;
  const n = (k) => (c && isInt(c[k]) ? c[k] : -1);
  if (!c || S.FINDING_STATUSES.some((k) => n(k) < 0)) why.push('The findings have not been counted.');
  else {
    if (n('needs-decision') > 0) why.push('Some findings still need a decision: fix each one, or leave it with a reason.');
    if (n('could-not-check') > 0 && o.couldNotCheckAccepted !== true) why.push('Some checks could not run. Look at them and accept them first.');
  }
  if (!isInt(o.openIntents) || o.openIntents > 0) why.push('A fix was interrupted after the last scan. Scan again to see what state it left.');
  if (!S.isIsoUtc(o.lastScanUtc)) why.push('There is no scan yet.');
  else if (o.lastChangeUtc !== null && !(S.isIsoUtc(o.lastChangeUtc) && Date.parse(o.lastScanUtc) > Date.parse(o.lastChangeUtc))) why.push('Scan again: the last scan is older than the last change.');
  if (o.confirmed !== true) why.push('The technician has not confirmed the PC is clean.');
  return { ok: why.length === 0, why };
}

// ---------------------------------------------------------------------------
// 5. The Syncro gate
// ---------------------------------------------------------------------------

/**
 * THE rule: may anything be sent to Syncro for this job now?
 * Yes only when the job is sound and its state is 'clean'. Open: no (posting
 * is switched off until the PC is clean). Closed: no (it is finished).
 * Unreadable, malformed, or anything unexpected: no. Never throws.
 * What may then be sent is one private note, counts only (validateSyncroNote),
 * once: when job.syncro.notePostedUtc is set the answer is no again.
 * @param {any} job  the parsed job.json, or whatever was read in its place
 * @returns {boolean}
 */
function maySendToSyncro(job) {
  try {
    if (validateJob(job).length !== 0) return false;
    return job.state === 'clean' && job.syncro.notePostedUtc === null;
  } catch (e) {
    return false;
  }
}

/**
 * Is Syncro posting switched off for this PC, for every tab of the app?
 * Off while any scam job for this PC is open, and off when any job that might
 * be for this PC cannot be read. Pass every job whose pcKey matches AND every
 * job file that could not be read or parsed (as null).
 * @param {any[]} jobs
 * @returns {boolean} true = off
 */
function syncroOffForPc(jobs) {
  try {
    if (!Array.isArray(jobs)) return true;
    return jobs.some((j) => validateJob(j).length !== 0 || j.state === 'open');
  } catch (e) {
    return true;
  }
}

// The whole of what the one private note may carry: these counts, as whole
// numbers. No name, path, program, account, date or free text. Main builds the
// note's words around them; the renderer never supplies any of it.
const SYNCRO_NOTE_COUNTS = deepFreeze([
  'remoteToolsFound', 'remoteToolsRemoved', 'newProgramsFound', 'programsRemoved', 'filesQuarantined',
  'settingsPutRight', 'accountsSwitchedOff', 'findingsLeft', 'checksNotRun', 'reinstallAdvised',
]);

/** @returns {string[]} problems; [] means sound */
function validateSyncroNote(counts) {
  if (!isPlainObject(counts)) return ['note: must be an object of counts'];
  const p = [];
  for (const k of Object.keys(counts)) if (!SYNCRO_NOTE_COUNTS.includes(k)) p.push('note: unexpected field');
  for (const k of SYNCRO_NOTE_COUNTS) if (!(isInt(counts[k]) && counts[k] <= 100000)) p.push('note.' + k + ': must be a whole number');
  if (isInt(counts.reinstallAdvised) && counts.reinstallAdvised > 1) p.push('note.reinstallAdvised: is 0 or 1');
  return p;
}

// --- Evidence (CR-12) ------------------------------------------------------------

const SHA256 = /^[0-9a-f]{64}$/;
const MANIFEST_VERSION = 1;
const MANIFEST_ENTRY_KEYS = deepFreeze(['n', 'kind', 'file', 'originalPath', 'sizeBytes', 'sha256', 'createdUtc', 'modifiedUtc', 'zoneText', 'copiedAtUtc', 'computerName', 'source', 'quarantineId', 'seq', 'note']);
// copied       a copy is in evidence\files (tool logs, the hosts file).
// quarantined  the file itself is in quarantine ON THE PC; the manifest records it and its hash.
// not-copied   it should have been copied but was too big or unreadable; `note` says which.
const EVIDENCE_KINDS = deepFreeze(['copied', 'quarantined', 'not-copied']);
const EVIDENCE_SOURCES = deepFreeze(['tool-log', 'hosts-file', 'quarantine']);

/**
 * One entry of evidence\manifest.json ({ v, jobId, entries }).
 * @typedef {object} ManifestEntry
 * @property {number} n                  1, 2, 3 ...
 * @property {'copied'|'quarantined'|'not-copied'} kind
 * @property {string|null} file          copied: "evidence\\files\\0001-<name>.evidence"; otherwise null
 * @property {string} originalPath       where it was on the PC
 * @property {number|null} sizeBytes
 * @property {string|null} sha256        of the copy (checked against the original), or of the quarantined file
 * @property {string|null} createdUtc    the original's times
 * @property {string|null} modifiedUtc
 * @property {string|null} zoneText      the original's Zone.Identifier, when it had one
 * @property {string} copiedAtUtc        when it was copied or quarantined
 * @property {string|null} computerName  the PC it came from
 * @property {'tool-log'|'hosts-file'|'quarantine'} source
 * @property {string|null} quarantineId  quarantined: the record's id
 * @property {number|null} seq           the journal seq it belongs to, when it was made for a fix
 * @property {string|null} note
 */

/** "0007-Supremo.00.Incoming.log.evidence": a name that cannot run, built from letters, digits, dot, dash and underscore only. */
function evidenceFileName(n, originalPath) {
  if (!isInt(n, 1) || n > JOB_FOLDER.caps.evidenceFiles) throw new Error('Evidence files are numbered 1 to ' + JOB_FOLDER.caps.evidenceFiles);
  const base = String(originalPath == null ? '' : originalPath).split(/[\\/]/).pop() || '';
  const safe = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 60) || 'file';
  return pad(n, 4) + '-' + safe + '.evidence';
}

/**
 * May this scan row be copied to the stick as evidence? Only a remote tool's
 * own log that the contract reads as lines, or the hosts file. Never a program.
 * @param {string} checkId
 * @param {object} row
 * @returns {''|'tool-log'|'hosts-file'}  '' = no
 */
function evidenceSourceAllowed(checkId, row) {
  if (!isPlainObject(row)) return '';
  if (checkId === 'remote.toollogs' && typeof row.artefact === 'string' && own(S.TOOLLOG_ARTEFACTS, row.artefact)) {
    const a = S.TOOLLOG_ARTEFACTS[row.artefact];
    return a.kind === 'file' && a.read === 'lines' && isLocalPath(row.path) ? 'tool-log' : '';
  }
  if (checkId === 'accounts.hosts' && row.defaultPath === true && isLocalPath(row.path)) return 'hosts-file';
  return '';
}

/** @returns {string[]} problems; [] means sound */
function validateManifest(m) {
  if (!isPlainObject(m)) return ['manifest: must be an object'];
  const p = [];
  if (Object.keys(m).sort().join() !== 'entries,jobId,v') p.push('manifest: must be { v, jobId, entries }');
  if (m.v !== MANIFEST_VERSION) p.push('manifest.v: must be ' + MANIFEST_VERSION);
  if (!isJobId(m.jobId)) p.push('manifest.jobId: is not a job id');
  if (!Array.isArray(m.entries)) { p.push('manifest.entries: must be a list'); return p; }
  if (m.entries.length > JOB_FOLDER.caps.evidenceFiles) p.push('manifest.entries: has more entries than a job may hold');
  let bytes = 0;
  const files = new Set();
  m.entries.slice(0, JOB_FOLDER.caps.evidenceFiles).forEach((e, i) => {
    const at = 'manifest.entries[' + i + ']';
    if (!isPlainObject(e)) { p.push(at + ': must be an object'); return; }
    if (Object.keys(e).some((k) => !MANIFEST_ENTRY_KEYS.includes(k)) || MANIFEST_ENTRY_KEYS.some((k) => !own(e, k))) { p.push(at + ': does not have exactly the fields of an entry'); return; }
    if (e.n !== i + 1) p.push(at + '.n: must be ' + (i + 1));
    if (!EVIDENCE_KINDS.includes(e.kind)) p.push(at + '.kind: is not one of ' + EVIDENCE_KINDS.join(', '));
    if (!EVIDENCE_SOURCES.includes(e.source)) p.push(at + '.source: is not one of ' + EVIDENCE_SOURCES.join(', '));
    if (!isLocalPath(e.originalPath)) p.push(at + '.originalPath: must be a full path on a local drive');
    if (!S.isIsoUtc(e.copiedAtUtc)) p.push(at + '.copiedAtUtc: must be an ISO date in UTC ending in Z');
    for (const k of ['createdUtc', 'modifiedUtc']) if (!(e[k] === null || S.isIsoUtc(e[k]))) p.push(at + '.' + k + ': must be null or an ISO date in UTC ending in Z');
    if (!(e.sizeBytes === null || isInt(e.sizeBytes))) p.push(at + '.sizeBytes: must be a size or null');
    if (!(e.zoneText === null || (typeof e.zoneText === 'string' && e.zoneText.length <= S.ZONE_TEXT_MAX_CHARS))) p.push(at + '.zoneText: must be short text or null');
    if (!(e.computerName === null || (typeof e.computerName === 'string' && e.computerName.length <= 260))) p.push(at + '.computerName: must be short text or null');
    if (!(e.seq === null || isInt(e.seq, 1))) p.push(at + '.seq: must be a journal entry number or null');
    if (!(e.note === null || (typeof e.note === 'string' && e.note.length <= S.NOTE_MAX_CHARS))) p.push(at + '.note: must be short text or null');
    const hashed = typeof e.sha256 === 'string' && SHA256.test(e.sha256);
    if (e.kind === 'copied') {
      if (!(isInt(e.n, 1) && e.n <= JOB_FOLDER.caps.evidenceFiles && e.file === JOB_FOLDER.evidenceFilesDir + '\\' + evidenceFileName(e.n, e.originalPath))) p.push(at + '.file: must be the evidence file name for this entry');
      else if (files.has(e.file)) p.push(at + '.file: is listed twice');
      else files.add(e.file);
      if (!hashed || !isInt(e.sizeBytes)) p.push(at + ': a copied file needs its size and SHA-256');
      else {
        if (e.sizeBytes > JOB_FOLDER.caps.evidenceFileBytes) p.push(at + '.sizeBytes: is over the cap for one evidence file');
        bytes += e.sizeBytes;
      }
      if (e.source === 'quarantine' || e.quarantineId !== null) p.push(at + ': a quarantined file is never copied to the stick');
    } else {
      if (e.file !== null) p.push(at + '.file: must be null when nothing was copied');
      if (e.kind === 'quarantined' && !(hashed && isQuarantineId(e.quarantineId) && e.source === 'quarantine')) p.push(at + ': a quarantined file needs its SHA-256 and its quarantine id');
      if (e.kind === 'not-copied' && !(e.sha256 === null || hashed)) p.push(at + '.sha256: must be a SHA-256 or null');
      if (e.kind === 'not-copied' && !(typeof e.note === 'string' && e.note)) p.push(at + '.note: must say why it was not copied');
      if (e.kind === 'not-copied' && e.quarantineId !== null) p.push(at + '.quarantineId: must be null');
    }
  });
  if (bytes > JOB_FOLDER.caps.evidenceBytes) p.push('manifest: the evidence is over the cap for one job');
  return p;
}

/** May the app delete this job's folder now? Only a sound, closed job past its date. Never throws. */
function purgeDue(job, nowUtc) {
  try {
    if (validateJob(job).length || job.state !== 'closed' || !S.isIsoUtc(nowUtc)) return false;
    return Date.parse(nowUtc) > Date.parse(job.purgeAfterUtc);
  } catch (e) {
    return false;
  }
}

/** The purgeAfterUtc for a job closed at this time. */
function purgeAfter(closedUtc) {
  if (!S.isIsoUtc(closedUtc)) throw new Error('The closing time must be in UTC');
  return new Date(Date.parse(closedUtc) + JOB_FOLDER.retentionDaysAfterClose * 86400000).toISOString();
}

// --- Quarantine, on the PC -----------------------------------------------------------
// Quarantined files stay on the customer's PC (owner decision), on the SAME
// drive they were on, so the move is a rename and nothing is copied:
//   system drive   %ProgramData%\TM Toolset\Quarantine\<jobId>\
//   other drives   <drive>:\TM Toolset Quarantine\<jobId>\
// Only fixed drives inside the PC: a file on the stick, another USB drive or a
// network drive is refused ('removable-drive').
//
// LOCKED: each folder is created with inheritance switched off and exactly two
// entries, by SID so it holds on a non-English Windows: SYSTEM and the
// built-in Administrators group, full control. A standard user (and a program
// running as one) cannot read, run or list it. [SDDL from memory: VERIFY.]
//
// INERT: the file is renamed <quarantineId>.tmq. That is not a type Windows
// runs or the scan lists, so a later scan does not flag it; judgement also
// skips our own quarantine roots.
//
// RECORD: <quarantineId>.json beside each file (QuarantineRecord). It is
// written BEFORE the file is moved, so a file is never in quarantine without
// its record.
//
// THE 30 DAYS, with nothing left running: no scheduled task, no service, no
// start-up entry, nothing a later scan would flag. The record carries
// keepUntilUtc. Until that date the file can be put back from the job. After
// it, put-back is refused ('quarantine-expired'), and the next time TM Toolset
// runs a scam job on that PC it finds the expired records and offers "Delete
// expired files" (one confirmed action, journalled). If the app never comes
// back to that PC, the files stay where they are: locked, renamed and inert.
// So the promise is "kept for 30 days", never "deleted after 30 days".
const QUARANTINE = deepFreeze({
  days: 30,
  systemDriveFolder: '%ProgramData%\\TM Toolset\\Quarantine',
  otherDriveFolder: '<drive>:\\TM Toolset Quarantine',
  fileExtension: '.tmq',
  recordExtension: '.json',
  aclSddl: 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)',
  aclSids: ['S-1-5-18', 'S-1-5-32-544'],
  maxFileBytes: 4 * 1024 * 1024 * 1024,   // bigger than this is refused: hashing it would stall the fix
  leavesBehind: [],                       // no scheduled task, service or start-up entry. A test holds this empty.
});
const QUARANTINE_ID = /^q-[0-9a-f]{16}$/;
function isQuarantineId(v) { return typeof v === 'string' && QUARANTINE_ID.test(v); }
const QUARANTINE_RECORD_KEYS = deepFreeze(['v', 'quarantineId', 'jobId', 'seq', 'originalPath', 'sizeBytes', 'sha256', 'createdUtc', 'modifiedUtc', 'sddl', 'zoneText', 'quarantinedAtUtc', 'keepUntilUtc']);

/**
 * <quarantineId>.json, beside <quarantineId>.tmq in the quarantine folder on the PC.
 * @typedef {object} QuarantineRecord
 * @property {number} v
 * @property {string} quarantineId      "q-" and 16 hex characters
 * @property {string} jobId             the job that put it there
 * @property {number} seq               that job's journal seq (the intent)
 * @property {string} originalPath
 * @property {number} sizeBytes
 * @property {string} sha256            of the file, worked out before the move
 * @property {string} createdUtc        the file's own times, so they can be put back
 * @property {string} modifiedUtc
 * @property {string|null} sddl         the file's permissions before the move
 * @property {string|null} zoneText     its Zone.Identifier, when it had one
 * @property {string} quarantinedAtUtc
 * @property {string} keepUntilUtc      quarantinedAtUtc + 30 days
 */

/** @returns {string[]} problems; [] means sound */
function validateQuarantineRecord(r) {
  if (!isPlainObject(r)) return ['record: must be an object'];
  const p = [];
  if (Object.keys(r).some((k) => !QUARANTINE_RECORD_KEYS.includes(k)) || QUARANTINE_RECORD_KEYS.some((k) => !own(r, k))) return ['record: does not have exactly the fields of a quarantine record'];
  if (r.v !== 1) p.push('record.v: must be 1');
  if (!isQuarantineId(r.quarantineId)) p.push('record.quarantineId: is not a quarantine id');
  if (!isJobId(r.jobId)) p.push('record.jobId: is not a job id');
  if (!isInt(r.seq, 1)) p.push('record.seq: must be a journal entry number');
  if (!isLocalPath(r.originalPath)) p.push('record.originalPath: must be a full path on a local drive');
  else if (protectedReason(r.originalPath)) p.push('record.originalPath: is a place nothing is ever quarantined from');
  if (!(isInt(r.sizeBytes) && r.sizeBytes <= QUARANTINE.maxFileBytes)) p.push('record.sizeBytes: must be a size');
  if (!(typeof r.sha256 === 'string' && SHA256.test(r.sha256))) p.push('record.sha256: must be a SHA-256');
  for (const k of ['createdUtc', 'modifiedUtc', 'quarantinedAtUtc', 'keepUntilUtc']) if (!S.isIsoUtc(r[k])) p.push('record.' + k + ': must be an ISO date in UTC ending in Z');
  if (!(r.sddl === null || (typeof r.sddl === 'string' && r.sddl.length <= 8192))) p.push('record.sddl: must be text or null');
  if (!(r.zoneText === null || (typeof r.zoneText === 'string' && r.zoneText.length <= S.ZONE_TEXT_MAX_CHARS))) p.push('record.zoneText: must be short text or null');
  if (!p.length && Date.parse(r.keepUntilUtc) !== Date.parse(r.quarantinedAtUtc) + QUARANTINE.days * 86400000) p.push('record.keepUntilUtc: must be ' + QUARANTINE.days + ' days after it was quarantined');
  return p;
}

/** The keepUntilUtc for a file quarantined at this time. */
function keepUntil(quarantinedAtUtc) {
  if (!S.isIsoUtc(quarantinedAtUtc)) throw new Error('The quarantine time must be in UTC');
  return new Date(Date.parse(quarantinedAtUtc) + QUARANTINE.days * 86400000).toISOString();
}

/** Is this record past its date? An unsound record, or a time that cannot be read, is NOT expired: nothing is deleted on a guess. */
function quarantineExpired(record, nowUtc) {
  try {
    if (validateQuarantineRecord(record).length || !S.isIsoUtc(nowUtc)) return false;
    return Date.parse(nowUtc) > Date.parse(record.keepUntilUtc);
  } catch (e) {
    return false;
  }
}

/**
 * The quarantine folder for a file, from where the file is.
 * @param {string} filePath     the file to be quarantined
 * @param {string} jobId
 * @param {object} pc
 * @param {string} pc.systemDrive  e.g. "C:"
 * @param {string} pc.programData  e.g. "C:\\ProgramData"
 * @returns {string|null}  null when the inputs are not sound
 */
function quarantineFolderFor(filePath, jobId, pc) {
  if (!isLocalPath(filePath) || !isJobId(jobId) || !isPlainObject(pc)) return null;
  if (!(typeof pc.systemDrive === 'string' && /^[A-Za-z]:$/.test(pc.systemDrive)) || !isLocalPath(pc.programData)) return null;
  const drive = filePath.slice(0, 2).toUpperCase();
  if (drive === pc.systemDrive.toUpperCase()) return pc.programData.replace(/\\+$/, '') + '\\TM Toolset\\Quarantine\\' + jobId;
  return drive + '\\TM Toolset Quarantine\\' + jobId;
}

// ---------------------------------------------------------------------------
// 6. What the action script carries, and its lint
// ---------------------------------------------------------------------------

const psQuote = (t) => '\'' + String(t).replace(/'/g, '\'\'') + '\'';

/**
 * The two tables the action script carries, as exact PowerShell text, between
 * "# ==== action-tables-begin ====" and "# ==== action-tables-end ====". A
 * test compares the script's block with this, so the script cannot drift and
 * cannot act on anything that is not here (rule 'powershell-table-only').
 *   $ActionDefs    one line per action: id, kind, whether it can be put back, the facts it re-checks.
 *   $SettingFixes  one line per fixable setting and scope: where it is and what the fix writes.
 *   $RunKeys       the only registry keys a start-up entry may be removed from ('<SID>' = the chosen account).
 * @returns {string}  lines joined with "\n", no line ending after the last
 */
function psActionTables() {
  const a = ACTION_IDS.map((id) => '  @{ id = ' + psQuote(id) + '; kind = ' + psQuote(ACTIONS[id].kind) + '; putBack = ' + (ACTIONS[id].putBack === null ? '$false' : '$true')
    + '; recheck = ' + psQuote(ACTIONS[id].recheck.join(',')) + ' }');
  const f = [];
  for (const id of Object.keys(SETTING_FIXES)) {
    const s = S.SETTINGS[id];
    const fix = SETTING_FIXES[id];
    for (const scope of s.scopes) {
      f.push('  @{ id = ' + psQuote(id) + '; scope = ' + psQuote(scope) + '; action = ' + psQuote(fix.action) + '; key = ' + psQuote(s.key) + '; value = ' + psQuote(s.value)
        + '; op = ' + psQuote(fix.op) + '; number = ' + (fix.number === null ? '$null' : String(fix.number)) + ' }');
    }
  }
  const r = RUN_KEYS.map((k) => '  @{ kind = ' + psQuote(k.kind) + '; scope = ' + psQuote(k.scope) + '; key = ' + psQuote(k.key) + ' }');
  return ['$ActionDefs = @('].concat(a, [')', '$SettingFixes = @('], f, [')', '$RunKeys = @('], r, [')']).join('\n');
}

// What the action script must never contain, on top of the collector bans
// that still apply to it (it reads the same PC, as the same administrator).
// Same matching as schema.lintCollectorSource: per line, comments removed.
const ACTION_BANS = deepFreeze([
  { id: 'restart', re: '\\b(Restart|Stop)-Computer\\b|\\bshutdown(\\.exe)?\\b|\\blogoff(\\.exe)?\\b|/forcerestart|/promptrestart|\\bExitWindows|-Restart\\b', why: 'No action restarts the PC or signs anyone out.' },
  { id: 'delete-not-disable', re: '\\bRemove-LocalUser\\b|\\bnet1?(\\.exe)?\\s+user\\b|\\bRemove-Service\\b|\\bsc(\\.exe)?\\s+delete\\b|\\bUnregister-ScheduledTask\\b|\\bschtasks(\\.exe)?\\s+/delete\\b|\\bRemove-NetFirewallRule\\b|\\bRemove-LocalGroupMember\\b|\\bSet-LocalUser\\b', why: 'Accounts, services, tasks and firewall rules are disabled, never deleted, and a password is never changed.' },
  { id: 'wide-delete', re: '\\bRemove-Item\\b.*-Recurse|\\b(rd|rmdir|del|erase)\\s+/|\\bFormat-Volume\\b|\\bClear-Disk\\b|\\bcipher(\\.exe)?\\s+/w|\\bClear-RecycleBin\\b|\\bvssadmin\\b|\\bwevtutil(\\.exe)?\\s+(cl|clear-log)\\b|\\bClear-EventLog\\b', why: 'Nothing is deleted that can be moved. The one deletion is a single quarantined file past its date, by its full path.' },
  { id: 'eval', re: '\\bInvoke-Expression\\b|\\biex\\b|\\bAdd-Type\\b|\\[ScriptBlock\\]::Create|-EncodedCommand\\b|\\bInvoke-Command\\b|\\bcmd(\\.exe)?[\'"]?\\s+/c\\b', why: 'The script runs nothing it was handed as text. The one program it starts is a trusted uninstaller, by its full path.' },
  { id: 'writes-to-stick', re: '\\b(Out-File|Set-Content|Add-Content|Export-Csv|Export-Clixml|Tee-Object|Start-Transcript)\\b', why: 'The script writes only the quarantine record and the hosts file (with [IO.File]) and its result on stdout. Main writes the journal and the evidence.' },
]);
// The collector bans that hold for the action script too.
const SHARED_BAN_IDS = deepFreeze(['win32-product', 'event-message-text', 'usn-readjournal', 'network', 'elevated-user-path', 'account-by-name', 'secret-read']);

/**
 * Lint the action script's source. Lists the problems; [] means none found.
 * A safety net, not proof.
 * @param {string} source
 * @returns {string[]}
 */
function lintActionSource(source) {
  const problems = [];
  const text = String(source == null ? '' : source).replace(/<#[\s\S]*?#>/g, (m) => m.replace(/[^\n]/g, ''));
  const bans = ACTION_BANS.concat(S.COLLECTOR_BANS.filter((b) => SHARED_BAN_IDS.includes(b.id))).map((b) => ({ id: b.id, why: b.why, re: new RegExp(b.re, 'i') }));
  text.split('\n').forEach((raw, i) => {
    const n = i + 1;
    if (/[^\u0009\u000d\u0020-\u007e]/.test(raw)) problems.push('line ' + n + ': non-ascii: .ps1 files are ASCII only (Windows PowerShell 5.1 misreads anything else).');
    if (/^\s*#/.test(raw)) return;
    for (const b of bans) if (b.re.test(raw)) problems.push('line ' + n + ': ' + b.id + ': ' + b.why);
  });
  return problems;
}

module.exports = {
  ACTIONS_SCHEMA_VERSION,
  // actions
  ACTION_KINDS, RECHECK_FACTS, ACTIONS, ACTION_IDS, DECISION_IDS, DISMANTLE_ORDER, MULTI_MAX, REASON_MAX_CHARS, EXPIRED_QUARANTINE_FINDING,
  SETTING_FIXES, SETTINGS_ACTIONS, PROTECTED_FIELDS, RUN_KEYS, isRunKey,
  settingFix, chooseRemovalMethod, findRow, buildTarget, expiredQuarantineTarget, validateTarget, actionText, actionsForCheck,
  // safety rules
  SAFETY_RULES, protectedReason, isLocalPath,
  // requests and results
  RENDERER_KEYS, PUT_BACK_KEYS, validateRendererRequest, validatePutBackRequest, isJobId, isFindingId,
  ACTION_ENV, ACTION_ENV_MAX_CHARS, ACTION_MODES, PS_KEYS, PROTECT_KEYS, STATE_MAX_CHARS, validatePsRequest, actionEnv,
  RESULT_STATUSES, RECHECK_READY, ACTION_ERRORS, RESULT_KEYS, validateResult, failedResult, settleResult,
  // journal
  JOURNAL_FILE, JOURNAL_VERSION, JOURNAL_PHASES, JOURNAL_KEYS, JOURNAL_MAX_ENTRIES, PUT_BACK_ID,
  validateJournalEntry, validateJournal, journalLine, openIntents, canPutBack,
  // job folder and evidence
  JOB_FOLDER, JOB_VERSION, JOB_KEYS, scanFileName, newJobId, pcKeyFor, storableScan, validateJob, purgeDue, purgeAfter,
  MANIFEST_VERSION, MANIFEST_ENTRY_KEYS, EVIDENCE_KINDS, EVIDENCE_SOURCES, evidenceFileName, evidenceSourceAllowed, validateManifest,
  // quarantine
  QUARANTINE, QUARANTINE_RECORD_KEYS, isQuarantineId, validateQuarantineRecord, keepUntil, quarantineExpired, quarantineFolderFor,
  // job states and the Syncro gate
  JOB_STATES, JOB_TRANSITIONS, canMove, mayMarkClean, maySendToSyncro, syncroOffForPc, SYNCRO_NOTE_COUNTS, validateSyncroNote,
  // the action script
  psActionTables, ACTION_BANS, SHARED_BAN_IDS, lintActionSource,
};
