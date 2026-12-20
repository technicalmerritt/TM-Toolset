'use strict';

// Scam recovery: the data behind the customer report and the three side panels.
//
// buildReport({ job, answers, typeId, scanResult, journal, technician, options })
// returns plain data (no HTML, no I/O, no clock) for:
//   page1   "What to do now": the facts block, "In short", the reinstall advice
//           with its printed reasons, the plan's steps in the plan's order, the
//           bank box and the recovery-scam warning
//   page2   "What we found": "You told us" (answers only) and "The computer's
//           own records show" (findings only), never mixed; the table of
//           findings and what was done to each; the remote-control programs
//           still on the computer with their owner labels; the could-not-check
//           list in full; the disclaimer; the signature lines
//   page3   "How this scam works", how to spot it, next time, the safe phrase
//           cards (all from the library)
//   panels  the results screen's "For the customer to check", "Evidence and
//           putting things back" and "After the fixes"
//   syncro  the ten counts of the one private note (syncro-gate.noteCounts) and
//           whether the job may send it now (actions-schema.maySendToSyncro)
// A later stage turns this into the PDF and the screen without deciding
// anything of its own.
//
// THE JOIN. The engine (judge.js) and the library (library/advice-plan.js)
// have never met. planFindings() is the one mapping from a judgement (plus the
// journal and what the technician noted) to the `findings` object buildPlan
// reads. What the plan wants and the engine cannot give is taken from the
// technician's notes and marked as such (see PLAN_FIELD_SOURCES).
//
// CR-04, caveats beside claims. These rules are held by tests:
//   - Nothing is called safe, clean, secure or virus-free (OWN_TEXT_BANS).
//   - "Nothing found" is always "nothing found in what we checked", and the
//     could-not-check list is on the same page (page 2).
//   - A date from a source that moves when a program updates, or that has only
//     a day, is written "About ...".
//   - A count of sessions names the log it came from and says such a log can
//     be incomplete.
//   - A removal, quarantine or change is claimed only from a journal RESULT
//     entry whose status is 'done' and that has not been put back. An
//     unsound journal gives no claims at all.
//   - The report speaks to the customer only and says nothing about who the
//     scammer was beyond what the customer said (the plan's "You told us").
//   - A sum of money comes only from the answers.
// Text this file writes is checked against those rules by ownText(). Text that
// comes from the reviewed library is carried in objects marked
// { from: 'library' } and is checked only by the narrower PC_CLAIM_BAN.
//
// LOCAL EXTENSIONS (the contract files are not changed; each is named in the
// hand-over):
//   - Second-stage findings. judge.js judges only the first-stage checks. A
//     finding of any other kind (for example 'setting') is read when it has
//     { id, kind, checkId (a check in schema.CHECKS), title, status,
//     firstSeen?, settingIds?, exclusionKind? }. CUSTOMER_WHAT says what it is
//     in the customer's words.
//   - A 'check' finding may carry coverageFrom (ISO UTC). judge.js keeps that
//     date only inside its `why` text, so without it the report says "does
//     not go back far enough" with no date.
//   - answers.amountPaid: a sum in pounds the customer gave. It is the only
//     sum of money that can appear, and only in "You told us".
//   - options.earlierJudgements: judgements of earlier scans of this job, so a
//     finding that a fix removed (and that a later scan no longer shows) still
//     has its name and date in the table.
//
// Nothing here logs. Customer PC facts (names, paths, the job) stay in the
// returned object, which belongs on the USB stick.
//
// NOTHING HERE HAS RUN ON WINDOWS. It is pure Node and was tested on Linux.

const S = require('./schema.js');
const A = require('./actions-schema.js');
const G = require('./syncro-gate.js');
const P = require('./library/advice-plan.js');
const JS = require('./judge-settings.js');

const REPORT_SCHEMA = 'tm-scam-report/1';

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const upperFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const MINUTE = 60000;

// ---------------------------------------------------------------------------
// 1. The join: engine findings -> the plan's findings
// ---------------------------------------------------------------------------

// Where each field of the plan's `findings` comes from.
//   engine      worked out from the judgement (and the journal)
//   technician  the engine cannot see it: web history, saved passwords and
//               which accounts were open are not read in this stage, so the
//               technician's note is used and is false when there is none
const PLAN_FIELD_SOURCES = Object.freeze({
  remoteToolFound: 'engine',
  sessionsWithNobodyThere: 'engine',
  reinstallAdvice: 'engine',
  reinstallReasons: 'engine',
  emailWasOpen: 'technician',
  savedPasswords: 'technician',
  paymentPageSeen: 'technician',
  bankSiteSeen: 'technician',
});

// Owner labels that mean "this remote tool is not evidence of the scam".
const NOT_EVIDENCE_OWNERS = Object.freeze(['ours', 'customers-own', 'work', 'makers-support-tool', 'old']);

// The engine's reinstall reasons the plan has no words for (they would be
// dropped by the plan with a 'findings.reinstallReasons' problem). The report
// prints them on page 1 with REINSTALL_WORDS below.
function planKnowsReason(id) { return own(P.REINSTALL_REASONS, id); }

/** Did this journal entry finish a fix that still stands? */
function standingFixes(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const putBack = new Set(list.filter((e) => e.phase === 'result' && e.actionId === A.PUT_BACK_ID && e.result && e.result.status === 'done').map((e) => e.reverses));
  return list.filter((e) => e.phase === 'result' && e.actionId !== A.PUT_BACK_ID && own(A.ACTIONS, e.actionId)
    && e.result && e.result.status === 'done' && !putBack.has(e.seq));
}

function isEvidenceTool(f) {
  if (!plain(f) || f.kind !== 'remote-tool') return false;
  const o = plain(f.owner) ? f.owner : {};
  if (o.syncroState === 'someone-elses') return true;
  return !NOT_EVIDENCE_OWNERS.includes(o.owner);
}

/**
 * The one mapping from the engine to the plan.
 * @param {object} judgement   judge.js output (findings, reinstall)
 * @param {object} [extra]
 * @param {object[]} [extra.journal]   the job's journal; a sound one adds remote tools a finished fix was made to
 * @param {object} [extra.observed]    what the technician noted: emailWasOpen, savedPasswords (a count), paymentPageSeen, bankSiteSeen
 * @returns {{findings: object, droppedReasons: string[], sources: object}}
 */
function planFindings(judgement, extra) {
  const j = plain(judgement) ? judgement : {};
  const x = plain(extra) ? extra : {};
  const findings = Array.isArray(j.findings) ? j.findings.filter(plain) : [];
  const journal = Array.isArray(x.journal) && !A.validateJournal(x.journal).length ? x.journal : [];
  const obs = plain(x.observed) ? x.observed : {};
  const advice = plain(j.reinstall) ? j.reinstall : {};
  const reasonIds = Array.isArray(advice.reasons) ? advice.reasons.filter(plain).map((r) => r.id).filter(isStr) : [];

  const fixedTool = standingFixes(journal).some((e) => e.findingId.startsWith('tool:') && !findings.some((f) => f.id === e.findingId && !isEvidenceTool(f)));
  // Only the engine's own 'no-reason-found' is "none"; a level this file does not know is read as 'offer'.
  const level = advice.level === 'recommend' || advice.level === 'offer' ? advice.level : advice.level === 'no-reason-found' ? 'none' : 'offer';
  const count = (v) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : v === true ? true : false);
  return {
    findings: {
      remoteToolFound: findings.some(isEvidenceTool) || fixedTool,
      sessionsWithNobodyThere: reasonIds.includes('unattended-sessions-outside-call'),
      emailWasOpen: obs.emailWasOpen === true,
      savedPasswords: count(obs.savedPasswords),
      paymentPageSeen: obs.paymentPageSeen === true,
      bankSiteSeen: obs.bankSiteSeen === true,
      reinstallAdvice: level,
      reinstallReasons: reasonIds.filter(planKnowsReason),
    },
    // Engine reasons (not the grounds for "no reason found") the plan has no words for.
    // Fix-and-join (logic ADV2-20): the second-stage reasons are listed here too.
    droppedReasons: reasonIds.filter((id) => !planKnowsReason(id) && ((own(S.REINSTALL_REASONS, id) && S.REINSTALL_REASONS[id].level !== 'no-reason-found') || own(JS.REINSTALL_REASONS_STAGE2, id))),
    sources: PLAN_FIELD_SOURCES,
  };
}

// ---------------------------------------------------------------------------
// 2. Words. Everything the customer reads that this file writes is here.
// ---------------------------------------------------------------------------

const TITLES = Object.freeze({
  report: 'Scam check report',
  subtitle: 'What to do now, what we found on your computer, and how to spot this scam next time.',
  page1: 'What to do now',
  page2: 'What we found',
  page3: 'How this scam works, and the safe phrase cards',
  inShort: 'In short',
  youToldUs: 'You told us',
  pcRecords: 'The computer\'s own records show',
  table: 'What we found and what we did',
  remoteTools: 'Remote-control programs still on this computer',
  couldNotCheck: 'What we could not check',
});

const FACT_LABELS = Object.freeze({ customer: 'Customer', computer: 'Computer', windows: 'Windows', checkedFrom: 'Checked from' });

// What each finished fix did, in the table's Result column.
const RESULT_WORDS = Object.freeze({
  'remove-program': 'Removed',
  'quarantine-file': 'Moved to a locked folder on this computer, kept for 30 days',
  'remove-startup-shortcut': 'Start-up shortcut moved to a locked folder on this computer, kept for 30 days',
  'stop-process': 'Stopped',
  'stop-service': 'Stopped',
  'disable-service': 'Switched off',
  'disable-scheduled-task': 'Switched off',
  'disable-firewall-rule': 'Firewall rule switched off',
  'remove-startup-entry': 'No longer starts with Windows',
  'remove-defender-exclusion': 'Exclusion removed',
  'resume-windows-update': 'Resumed',
  'remove-lockin-policy': 'Switched back on',
  'switch-off-remote-desktop': 'Switched off',
  'remove-proxy': 'Proxy removed',
  'remove-hosts-line': 'Line removed',
  'remove-port-proxy': 'Forwarding removed',
  'disable-account': 'Account switched off',
});
// Fixes that are about the job, not a finding: never a row of the table.
const NOT_A_ROW = Object.freeze(['disconnect-network', 'delete-expired-quarantine']);
const REMOVALS = Object.freeze(['remove-program']);
const QUARANTINES = Object.freeze(['quarantine-file', 'remove-startup-shortcut']);
const SWITCH_OFFS = Object.freeze(['disable-service', 'disable-scheduled-task', 'disable-firewall-rule', 'remove-startup-entry', 'disable-account']);
const SETTING_CHANGES = Object.freeze(['remove-defender-exclusion', 'resume-windows-update', 'remove-lockin-policy', 'switch-off-remote-desktop', 'remove-proxy', 'remove-hosts-line', 'remove-port-proxy']);

const RESULT_TEXT = Object.freeze({
  left: 'Left as it is',
  leftReasonHidden: 'Left as it is. The reason is in our job notes.',
  couldNotCheck: 'Could not check: see "What we could not check" below',
  nothingFound: 'Nothing found in what we checked',
  undecided: 'Not decided yet',
  interrupted: 'A change was started but not confirmed. We will check it again.',
  undone: 'Changed, then put back as it was',
});

// "When" column words.
const WHEN_TEXT = Object.freeze({ before: 'Before', unknown: 'Date not known', about: 'About ' });

// What a second-stage finding is, in the customer's words (local extension).
const CUSTOMER_WHAT = Object.freeze({
  'settings.windows': 'Windows changed',
  'settings.defender': 'Virus protection switched off or changed',
  'settings.exclusions': 'Virus protection told to ignore {exclusion}',
  'settings.defenderevents': 'Virus protection settings changed',
  'settings.antivirus': 'Virus protection removed or changed',
  'settings.antivirushistory': 'Virus protection removed or changed',
  'settings.update': 'Windows Update paused or switched off',
  'settings.services': 'A security or update service switched off',
  'settings.remote': 'Remote Desktop or Remote Assistance is on',
  'settings.firewall': 'Windows Firewall switched off',
  'settings.smartscreen': 'Download checking (SmartScreen) switched off',
  'settings.uac': 'The "Do you want to allow this app" prompt switched off',
  'settings.lockin': 'A Windows tool switched off',
  'settings.blockedtools': 'A program blocked or swapped for another',
  'settings.winlogon': 'What runs when you sign in was changed',
  'settings.recovery': 'Start-up password or System Restore settings changed',
  'settings.boot': 'How this computer starts was changed',
  'settings.safeboot': 'What can run in Safe Mode was changed',
  'settings.encryption': 'Drive encryption changed',
  'settings.devices': 'A device switched off or removed',
  'settings.recyclebin': 'Files deleted',
  'accounts.local': 'A new Windows account',
  'accounts.groups': 'An account made an administrator',
  'accounts.audit': 'Windows told to stop recording sign-ins',
  'accounts.events': 'An account created or changed',
  'accounts.signins': 'A sign-in from another computer',
  'accounts.remotesignins': 'A Remote Desktop sign-in',
  'accounts.logscleared': 'Windows records wiped',
  'accounts.autologon': 'Signing in without a password switched on',
  'accounts.proxy': 'Internet traffic sent through a proxy',
  'accounts.hosts': 'A website redirected in the hosts file',
  'accounts.dns': 'Name servers (DNS) changed',
  'accounts.portproxy': 'Network traffic forwarded to another computer',
  'accounts.extensions': 'A browser extension added',
});
// Fix-and-join (logic ADV2-19): what a second-stage finding is, by its id, where
// the check alone does not say (a password change is not "a new account", and a
// service switched ON is not "switched off"). Looked up before CUSTOMER_WHAT.
const FINDING_WHAT = Object.freeze([
  [/^change:password:/, 'A Windows password changed'],
  [/^change:service-on:/, 'A remote-access service switched on'],
  [/^change:service-missing:/, 'A security or update service missing'],
  [/^change:account-event:4725:/, 'A Windows account switched off'],
  [/^change:account-event:4726:/, 'A Windows account removed'],
  [/^change:account-event:4733:/, 'An account taken out of the administrators'],
  [/^change:account-event:4781:/, 'A Windows account renamed'],
  [/^change:account-gone:/, 'A Windows account removed'],
  [/^change:made-admin:/, 'An account made an administrator'],
  [/^change:antivirus-new:/, 'New virus protection that arrived in this period'],
  [/^change:antivirus-removed:/, 'Virus protection removed'],
  [/^change:defender-passive$/, 'Virus protection not running'],
  [/^change:defender-out-of-date$/, 'Virus protection out of date'],
  [/^change:tamper-blocked$/, 'Something tried to change virus protection settings'],
  [/^change:windows-support$/, 'This version of Windows no longer gets security updates'],
  [/^change:smart-app-control$/, 'Smart App Control is off'],
  [/^change:failed-signins$/, 'Many failed sign-ins'],
  [/^change:encryption-locked:/, 'A drive is locked'],
]);
// Accounts: the title the judge wrote says which kind of account row it is.
const ACCOUNT_WHAT = Object.freeze([
  [/^A new administrator account/, 'A new administrator account'],
  [/^A new Windows account/, 'A new Windows account'],
  [/^A hidden administrator account/, 'A hidden administrator account'],
  [/^A hidden account/, 'A hidden account'],
  [/was made an administrator$/, 'An account made an administrator'],
  [/^An account we cannot date/, 'An account we could not date'],
]);
// Programs a "debugger" can stand in for, in the customer's words.
const PROGRAM_WORDS = Object.freeze({ 'taskmgr.exe': 'Task Manager', 'regedit.exe': 'Registry Editor', 'cmd.exe': 'Command Prompt', 'powershell.exe': 'PowerShell',
  'msconfig.exe': 'System Configuration', 'mmc.exe': 'Windows management tools', 'control.exe': 'Control Panel', 'systemsettings.exe': 'Settings', 'rstrui.exe': 'System Restore',
  'msmpeng.exe': 'Microsoft Defender', 'mrt.exe': 'Windows\' malware removal tool' });
const EXCLUSION_WORDS = Object.freeze({ path: 'a folder or file', process: 'a program', extension: 'a type of file', ip: 'a network address' });
// One registry value that has a name of its own for the customer.
const SETTING_WORDS = Object.freeze({
  'lockin.task-manager': 'Task Manager switched off',
  'lockin.registry-editor': 'Registry Editor switched off',
  'lockin.command-prompt': 'Command Prompt switched off',
  'lockin.control-panel': 'Control Panel and Settings switched off',
  'lockin.run': 'The Run box switched off',
  'lockin.lock-workstation': 'Locking the computer switched off',
  'lockin.change-password': 'Changing the password switched off',
  'lockin.shut-down': 'Shutting down switched off',
  'update.pause-expiry': 'Windows Update paused',
  'update.pause-start': 'Windows Update paused',
  'update.pause-feature-start': 'Windows Update paused',
  'update.pause-feature-end': 'Windows Update paused',
  'update.pause-quality-start': 'Windows Update paused',
  'update.pause-quality-end': 'Windows Update paused',
  'update.policy-no-auto-update': 'Windows Update switched off by a policy',
  'update.policy-disable-access': 'Windows Update switched off by a policy',
  'rdp.deny-connections': 'Remote Desktop is on',
  'rdp.policy-deny-connections': 'Remote Desktop is on',
  'assist.allow-help': 'Remote Assistance is on',
  'assist.allow-full-control': 'Remote Assistance is on',
});

// The checks, in words that finish "We could not check ...".
const CHECK_WORDS = Object.freeze({
  'quick.online': 'whether this computer was online',
  'quick.processes': 'the programs running at the time',
  'quick.services': 'the background services running at the time',
  'remote.uninstall': 'the list of installed programs',
  'remote.services': 'the background services',
  'remote.autoruns': 'what starts with Windows',
  'remote.files': 'the details of program files',
  'remote.prefetch': 'Windows\' record of programs that have been run',
  'remote.toollogs': 'the records remote-control programs keep',
  'remote.syncro': 'our own support agent',
  'newprog.uninstall': 'the programs installed since the date we checked from',
  'newprog.services': 'the background services added since that date',
  'newprog.files': 'new program files in your folders',
  'newprog.prefetch': 'the programs run for the first time since that date',
  'newprog.pca': 'Windows\' record of programs opened',
  'newprog.firewall': 'the firewall rules for programs',
  'settings.windows': 'which version of Windows this is',
  'settings.defender': 'Microsoft Defender\'s settings',
  'settings.exclusions': 'what virus protection was told to ignore',
  'settings.defenderevents': 'changes to virus protection settings',
  'settings.antivirus': 'which virus protection is installed',
  'settings.antivirushistory': 'which virus protection has been on this computer',
  'settings.update': 'whether Windows Update was paused or switched off',
  'settings.services': 'the security and update services',
  'settings.remote': 'Remote Desktop and Remote Assistance',
  'settings.firewall': 'Windows Firewall',
  'settings.smartscreen': 'download checking (SmartScreen)',
  'settings.uac': 'the "Do you want to allow this app" prompt',
  'settings.lockin': 'Windows tools that may have been switched off',
  'settings.blockedtools': 'programs that may have been blocked',
  'settings.winlogon': 'what runs when you sign in',
  'settings.recovery': 'the start-up password and System Restore settings',
  'settings.boot': 'how this computer is set to start',
  'settings.safeboot': 'what is allowed to run in Safe Mode',
  'settings.encryption': 'drive encryption',
  'settings.devices': 'devices switched off or removed',
  'settings.recyclebin': 'what was deleted to the Recycle Bin',
  'accounts.local': 'the accounts on this computer',
  'accounts.groups': 'who is an administrator',
  'accounts.audit': 'whether Windows records sign-ins',
  'accounts.events': 'accounts created, changed or removed',
  'accounts.signins': 'sign-in records',
  'accounts.remotesignins': 'Remote Desktop sign-in records',
  'accounts.logscleared': 'whether Windows records were wiped',
  'accounts.autologon': 'signing in without a password',
  'accounts.proxy': 'internet proxy settings',
  'accounts.hosts': 'the hosts file, which can send a website to the wrong place',
  'accounts.dns': 'the name servers (DNS)',
  'accounts.portproxy': 'network forwarding',
  'accounts.extensions': 'Chrome and Edge extensions',
});

// Fix-and-join (logic ADV2-17, ADV2-18): what a second-stage "nothing found" row
// lists is built from the parts its clear row really claims. A phrase is used
// only when every part it names is in that clear row; the last phrase of a group
// (no parts) stands for the rest of that group's clear row.
const STAGE2_NOTHING_WORDS = Object.freeze({
  security: [[[], 'other security settings']],
  damage: [[[], 'other signs of damage or lock-in']],
  'accounts-network': [[['new-accounts'], 'new accounts'], [['password-changes'], 'password changes'], [['proxy', 'hosts', 'dns'], 'internet settings'], [[], 'other account and network settings']],
});
// What a row of "Nothing found in what we checked" lists, by group.
const GROUP_WORDS = Object.freeze({
  'remote-tools': 'other remote-control programs on our list',
  'new-programs': 'other new programs',
  security: 'other security settings',
  damage: 'other signs of damage or lock-in',
  'accounts-network': 'new accounts, password changes and internet settings',
});

// Why Windows should be reinstalled, finishing "because ...". The plan's own
// words are used where it has them; these cover the engine's other reasons.
const REINSTALL_WORDS = Object.freeze(Object.assign({}, P.REINSTALL_REASONS, {
  'unidentified-program-persists': 'a program they left could not be identified, and it was set to start by itself',
  'grounds-not-confirmed': 'we could not confirm that nothing else was done',
  // Fix-and-join (logic ADV2-20, ADV2-21): the four second-stage reasons.
  'new-or-hidden-admin-account': 'an administrator account was made, or an account was made an administrator, in this period, or an administrator account is hidden from the sign-in screen',
  'exclusion-holds-unknown-program': 'virus protection was told to ignore a folder that holds a program we could not identify',
  'debugger-or-shell-replaced': 'a program was set to start in place of a part of Windows',
  'windows-out-of-support': 'this version of Windows no longer gets security updates. Reinstalling the same version would not fix that: it needs updating to a version that still gets them, or the computer replacing (see "Windows updates" above)',
}));
const REINSTALL_LEVEL_TEXT = Object.freeze({
  recommend: { title: 'We recommend reinstalling Windows', text: 'We recommend it for this computer, for these reasons:' },
  offer: { title: 'Reinstalling Windows is your choice', text: 'It is your choice, not our recommendation. You might choose it because:' },
  'no-reason-found': { title: 'We found no reason to recommend reinstalling Windows', text: 'That does not prove nothing was changed. See what we could not check on page 2.' },
});

const LIMITS = Object.freeze({
  accounts: 'Nothing on this computer can show what happened inside your online accounts, such as your email.',
  files: (name) => name + '\'s own records may not show every file that was copied.',
});

const DISCLAIMER = Object.freeze({
  found: 'This check reduces the risk from the remote access we found. It cannot prove that nothing else was done or taken, and someone who saw your screen may have seen anything shown on it.',
  none: 'This check looked for remote-control programs and for changes to this computer. It cannot prove that nothing else was done or taken.',
  reinstall: 'That is why we recommend reinstalling Windows on this computer (see page 1).',
});

const QUICK_ASSIST = 'Quick Assist is part of Windows. Nobody can use it unless you start it yourself and type in a code they give you.';

const OWNER_WORDS = Object.freeze({
  ours: (names, many) => names + (many ? ' are ours. We use them' : ' is ours. We use it') + ' to look after this computer for you.',
  'customers-own': (names, many) => names + (many ? ' are' : ' is') + ' your own: you told us you use ' + (many ? 'them' : 'it') + '.',
  work: (names, many) => names + (many ? ' belong' : ' belongs') + ' to your work.',
  'makers-support-tool': (names, many) => names + (many ? ' came' : ' came') + ' with the computer from its maker.',
  old: (names, many) => names + (many ? ' have' : ' has') + ' been on this computer for a long time and ' + (many ? 'have' : 'has') + ' not been used recently. You can ask us to remove ' + (many ? 'them' : 'it') + '.',
  'not-recognised': (names, many) => names + (many ? ' are' : ' is') + ' still on this computer.',
});

// ---------------------------------------------------------------------------
// 3. CR-04 as rules (also exported for the tests)
// ---------------------------------------------------------------------------

// Words this file never writes about the computer or the check.
const OWN_TEXT_BANS = Object.freeze([
  { id: 'safe', re: /\bsafe(r|st|ty)?\b/i },
  { id: 'clean', re: /\bclean(ed|er|ing|ly)?\b/i },
  { id: 'secure', re: /\bsecur(e|ed|ely)\b/i },   // 'security settings' names a thing; it claims nothing
  { id: 'virus-free', re: /\b(virus|malware)[- ]?free\b/i },
  { id: 'guarantee', re: /\bguarantee\w*|\bcertif\w*/i },
  { id: 'all-clear', re: /\ball clear\b|\bno (longer )?(at )?risk\b|\bfully protected\b/i },
  // Who the scammer is: only the customer's words (the plan) may say that.
  { id: 'who', re: /\bscammers?\b|\bfraudsters?\b|\bcriminals?\b|\bcrooks?\b|\bthie(f|ves)\b|\bnot the real\b|\bpretend(ed|ing)\b/i },
  { id: 'who', re: /\b(was|were|is) not [A-Z][A-Za-z]*\b(?! [a-z])/ },
  // Money: only answers.amountPaid, written by this file in one place.
  { id: 'money', re: /\u00a3|\bpounds?\b|\bGBP\b/i },
  // Addressed to the customer, never about them.
  { id: 'third-person', re: /\bthe customer\b/i },
]);
// Phrases that hold a banned word without making the claim.
const OWN_TEXT_ALLOWED = Object.freeze([/\bsafe phrase\b/gi, /\bsafe mode\b/gi]);
// Every line on the pages, the library's included: nothing says the computer is safe or clean.
const PC_CLAIM_BAN = /\b(computer|pc|laptop|windows|it|device)\b[^.!?]{0,40}\b(is|was|now|are)\b[^.!?]{0,20}\b(safe|clean|secure|virus[- ]?free|malware[- ]?free|fixed for good)\b/i;
const NOTHING_FOUND = /\bnothing (was )?found\b|\bfound nothing\b|\bfound no\b(?! reason)/i;
const IN_WHAT_WE_CHECKED = /\bin what we checked\b/i;

/** Which ban, if any, a line of this file's own text breaks. `only` limits the bans tested (by id). */
function ownTextFault(line, only) {
  if (!isStr(line)) return null;
  let s = line;
  for (const re of OWN_TEXT_ALLOWED) s = s.replace(re, '');
  for (const ban of OWN_TEXT_BANS) if ((!only || only.includes(ban.id)) && ban.re.test(s)) return ban.id;
  if (!only && NOTHING_FOUND.test(line) && !IN_WHAT_WE_CHECKED.test(line)) return 'nothing-found';
  return null;
}
// A reason the technician typed is printed in quotes as theirs. It may speak of
// "the customer", but it may not make a claim the report itself may not make.
const TYPED_BANS = Object.freeze(['safe', 'clean', 'secure', 'virus-free', 'guarantee', 'all-clear', 'who', 'money']);

/**
 * Every string in `node`, skipping objects marked { from: 'library' } (and,
 * with skipTyped, { from: 'technician' } typed reasons). Keys are not text.
 */
function collectText(node, opts) {
  const o = plain(opts) ? opts : {};
  const out = [];
  const walk = (v) => {
    if (isStr(v)) { out.push(v); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!plain(v)) return;
    if (v.from === 'library' && o.skipLibrary) return;
    if ((v.from === 'technician' || v.from === 'answers') && o.skipTyped) return;
    for (const k of Object.keys(v)) {
      if (k === 'from' || k === 'id' || k === 'findingId' || k === 'checkId' || k === 'contactId' || k === 'kind' || k === 'stepId' || k === 'source' || k === 'level' || k === 'actionId') continue;
      walk(v[k]);
    }
  };
  walk(node);
  return out;
}

/** The text this file wrote on the customer's pages (not the library's, not typed reasons). */
function ownText(report) {
  const r = plain(report) ? report : {};
  return collectText({ meta: r.meta, page1: r.page1, page2: r.page2, page3: r.page3 }, { skipLibrary: true, skipTyped: true });
}

/** Every line on the customer's pages. */
function pageText(report) {
  const r = plain(report) ? report : {};
  return collectText({ meta: r.meta, page1: r.page1, page2: r.page2, page3: r.page3 });
}

// ---------------------------------------------------------------------------
// 4. Dates and times
// ---------------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n) => String(n).padStart(2, '0');

function clock(offset) {
  const shift = (utc) => { const ms = S.isIsoUtc(utc) ? Date.parse(utc) : NaN; return Number.isFinite(ms) ? new Date(ms + (offset || 0) * MINUTE) : null; };
  return {
    date: (utc) => { const d = shift(utc); return d ? DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear() : 'an unknown date'; },
    day: (utc) => { const d = shift(utc); return d ? DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] : 'an unknown day'; },
    longDay: (utc) => { const d = shift(utc); return d ? d.getUTCDate() + ' ' + MONTHS_LONG[d.getUTCMonth()] : 'an unknown day'; },
    short: (utc) => { const d = shift(utc); return d ? d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] : 'an unknown day'; },
    time: (utc) => { const d = shift(utc); return d ? two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) : '--:--'; },
  };
}

/** A date is weak when its source moves when a program updates, or it has only a day. */
function weakDate(source, precision) {
  const def = isStr(source) && own(S.DATE_SOURCES, source) ? S.DATE_SOURCES[source] : null;
  if (!def) return true;
  return def.resets === true || def.precision === 'day' || precision === 'day';
}

/**
 * Fix-and-join (logic ADV2-15, ADV2-16): when a finding happened. First-stage
 * findings carry firstSeen; second-stage findings carry `when` (judge-settings).
 * A `when` that rests only on a registry key's last change ("possibly inside")
 * or a weak date is shown as "About".
 */
function seenOf(f) {
  if (!plain(f)) return null;
  if (plain(f.firstSeen)) return f.firstSeen;
  if (!plain(f.when)) return null;
  const w = f.when;
  return { timing: w.timing, utc: w.utc, source: w.source, approximate: w.strength === 'weak' || w.timing === 'possibly-inside' };
}
const seenIn = (f) => { const x = seenOf(f); return !!x && (x.timing === 'inside' || x.timing === 'possibly-inside') && S.isIsoUtc(x.utc); };

function whenCell(firstSeen, c) {
  const fs = plain(firstSeen) ? firstSeen : null;
  if (!fs || fs.timing === 'unknown' || !S.isIsoUtc(fs.utc)) return { text: WHEN_TEXT.unknown, approximate: false };
  if (fs.timing === 'before') return { text: WHEN_TEXT.before, approximate: false };
  const weak = typeof fs.approximate === 'boolean' ? fs.approximate : weakDate(fs.source, fs.precision);
  const day = fs.precision === 'day' || (own(S.DATE_SOURCES, fs.source) && S.DATE_SOURCES[fs.source].precision === 'day');
  const text = day ? c.short(fs.utc) : c.short(fs.utc) + ' ' + c.time(fs.utc);
  return { text: (weak ? WHEN_TEXT.about : '') + text, approximate: weak };
}

function duration(startUtc, endUtc) {
  const mins = Math.round((Date.parse(endUtc) - Date.parse(startUtc)) / MINUTE);
  if (!(mins >= 1)) return 'under a minute';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const hp = h ? h + (h === 1 ? ' hour' : ' hours') : '';
  const mp = m ? m + (m === 1 ? ' minute' : ' minutes') : '';
  return [hp, mp].filter(Boolean).join(' ');
}

const count = (n, one, many) => (n === 1 ? 'one ' + one : n + ' ' + many);
const countCap = (n, one, many) => upperFirst(count(n, one, many));
function listPhrase(items) {
  const xs = items.filter(Boolean);
  if (xs.length <= 1) return xs.join('');
  return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
}

// ---------------------------------------------------------------------------
// 5. The journal, read once
// ---------------------------------------------------------------------------

/**
 * What the journal says about each finding.
 * @returns {{sound: boolean, byFinding: Map<string, object>, standing: object[], interrupted: object[], putBackable: object[]}}
 */
function readJournal(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const sound = A.validateJournal(list).length === 0;
  const byFinding = new Map();
  const get = (id) => { if (!byFinding.has(id)) byFinding.set(id, { fixes: [], undone: [], decision: null, interrupted: false, lastChange: null }); return byFinding.get(id); };
  if (!sound) return { sound, byFinding, standing: [], interrupted: [], putBackable: [] };
  const standing = standingFixes(list);
  const standingSeqs = new Set(standing.map((e) => e.seq));
  const putBackDone = new Set(list.filter((e) => e.phase === 'result' && e.actionId === A.PUT_BACK_ID && e.result.status === 'done').map((e) => e.reverses));
  for (const e of list) {
    if (e.phase === 'result' && e.result.status === 'done' && (own(A.ACTIONS, e.actionId) || e.actionId === A.PUT_BACK_ID) && !NOT_A_ROW.includes(e.actionId)) {
      // Wiring review (end-to-end C): a change made to a finding after it was
      // left replaces that decision. The PC is no longer as it was when the
      // technician decided, so the row is decided again if it is still found.
      const g = get(e.findingId);
      g.lastChange = e;
      if (g.decision && g.decision.seq < e.seq) g.decision = null;
    }
    if (e.phase === 'result' && own(A.ACTIONS, e.actionId) && e.result.status === 'done') {
      if (standingSeqs.has(e.seq)) get(e.findingId).fixes.push(e);
      else if (putBackDone.has(e.seq)) get(e.findingId).undone.push(e);
    }
    if (e.phase === 'decision') get(e.findingId).decision = e.actionId === 'leave' ? e : null;
  }
  const interrupted = A.openIntents(list);
  for (const e of interrupted) get(e.findingId).interrupted = true;
  const putBackable = standing.filter((e) => A.canPutBack(list, e.seq).ok);
  return { sound, byFinding, standing, interrupted, putBackable };
}

// ---------------------------------------------------------------------------
// 6. Findings in the customer's words
// ---------------------------------------------------------------------------

function settingsWhat(f) {
  const ids = Array.isArray(f.settingIds) ? f.settingIds.filter((id) => isStr(id) && own(SETTING_WORDS, id)) : [];
  const words = Array.from(new Set(ids.map((id) => SETTING_WORDS[id])));
  return words.length ? listPhrase(words) : null;
}

/** What one finding is, for the table's What column. */
function customerWhat(f) {
  if (f.kind === 'remote-tool') {
    const o = plain(f.owner) ? f.owner : {};
    if (o.syncroState === 'someone-elses') return f.title + ' remote-support program linked to another Syncro account';
    const arrived = plain(f.firstSeen) && f.firstSeen.timing === 'inside' ? ' installed' : ' found';
    const p = Array.isArray(f.persistence) ? f.persistence : [];
    const starts = p.includes('unattended-access') || p.includes('service') || p.includes('starts-with-windows');
    return f.title + ' remote-control program' + arrived + (starts ? ' and set to start with Windows' : '');
  }
  if (f.kind === 'new-program') {
    const during = plain(f.severityFrom) && f.severityFrom.duringSession === true;
    const p = Array.isArray(f.persistence) ? f.persistence : [];
    const starts = p.length > 0;
    const installed = isStr(f.id) && f.id.startsWith('prog:installed:');
    if (installed) return '"' + f.title + '" installed' + (during ? ' during the session' : '');
    const lead = f.group === 'acts-like-remote-control' ? 'A program that behaves like a remote-control program (' + f.title + ')' : 'A program we could not identify (' + f.title + ')';
    return lead + (starts ? ', set to start with Windows' : '') + (during ? ', added during the session' : '');
  }
  const checkId = isStr(f.checkId) ? f.checkId : null;
  const fromSettings = settingsWhat(f);
  if (fromSettings) return fromSettings;
  if (f.kind === 'change' && isStr(f.id)) {
    const hit = FINDING_WHAT.find(([re]) => re.test(f.id));
    if (hit) return hit[1];
    if (f.id.startsWith('change:account:') && isStr(f.title)) { const a = ACCOUNT_WHAT.find(([re]) => re.test(f.title)); if (a) return a[1]; }
    if (f.id.startsWith('change:blocked:') && isStr(f.blockedTarget) && own(PROGRAM_WORDS, f.blockedTarget.toLowerCase())) {
      const name = PROGRAM_WORDS[f.blockedTarget.toLowerCase()];
      return f.blockedKind === 'silent-exit-monitor' ? 'A program set to start whenever ' + name + ' closes' : name + ' swapped for another program';
    }
  }
  if (checkId && own(CUSTOMER_WHAT, checkId)) {
    const ex = isStr(f.exclusionKind) && own(EXCLUSION_WORDS, f.exclusionKind) ? EXCLUSION_WORDS[f.exclusionKind] : 'part of this computer';
    return CUSTOMER_WHAT[checkId].replace('{exclusion}', ex);
  }
  return checkId && own(S.CHECKS, checkId) ? S.CHECKS[checkId].title : (isStr(f.title) ? f.title : 'Something we found');
}

// The name of a thing a fix was made to, when the judgement no longer has it.
function targetName(e) {
  const def = A.ACTIONS[e.actionId];
  const t = plain(e.target) ? e.target : {};
  if (def && def.thing && isStr(t[def.thing])) { const v = t[def.thing]; const i = v.lastIndexOf('\\'); return i === -1 ? v : v.slice(i + 1); }
  return null;
}

// A typed reason is printed only when it breaks none of the rules; otherwise
// the row says the reason is in the job notes and the screen is told.
function typedReason(text, problems, findingId) {
  if (!isStr(text) || !text.trim()) return null;
  const t = text.replace(/\s+/g, ' ').trim();
  if (ownTextFault(t, TYPED_BANS) || PC_CLAIM_BAN.test(t) || /https?:|www\.|@|\d{5,}/i.test(t)) { problems.push({ code: 'typed-reason-not-printed', findingId }); return null; }
  return t;
}

/**
 * The findings of the latest scan merged with the journal: the journal wins
 * over the scan (a finished fix that still stands is 'fixed', a 'leave' with
 * a reason is 'left', an interrupted fix needs a decision), and findings a
 * standing fix was made to that the latest scan no longer shows are added as
 * 'fixed'. The report and the engine (markClean, the Syncro note) both count
 * from this, so the tiles on screen, in the report and in the note agree.
 * @param {object[]} findingsIn          judge.js findings of the latest scan
 * @param {object[]} [journal]           the job's journal entries
 * @param {object[]} [earlierJudgements] judgements of earlier scans (for the titles of findings now gone)
 * @param {string} [scanUtc]             when the judged scan finished (a fix is 'fixed' unless a later scan still finds it)
 * @returns {{jr: object, merged: {f: object, out: object}[], tiles: object, findings: object[], findFinding: Function}}
 */
function mergeWithJournal(findingsIn, journal, earlierJudgements, scanUtc) {
  const jr = readJournal(journal);
  const findings = (Array.isArray(findingsIn) ? findingsIn : []).filter(plain);
  const earlier = (Array.isArray(earlierJudgements) ? earlierJudgements : []).filter((x) => plain(x) && Array.isArray(x.findings));
  const findFinding = (id) => findings.find((f) => f.id === id) || earlier.map((x) => x.findings.find((f) => plain(f) && f.id === id)).filter(Boolean).pop() || null;
  const scanMs = isStr(scanUtc) && S.isIsoUtc(scanUtc) ? Date.parse(scanUtc) : null;
  const inLatest = new Set(findings.map((f) => f.id));
  const ownerOf = (f) => (plain(f.owner) && isStr(f.owner.owner) ? f.owner.owner : isStr(f.owner) ? f.owner : null);

  // The merged status of one finding: the journal wins over the scan.
  const outcome = (f) => {
    const jf = jr.byFinding.get(f.id) || { fixes: [], undone: [], decision: null, interrupted: false, lastChange: null };
    const fixes = jf.fixes.filter((e) => !NOT_A_ROW.includes(e.actionId));
    if (jf.interrupted) return { status: 'needs-decision', kind: 'interrupted', fixes: [], decision: null };
    if (fixes.length) {
      // Wiring review (end-to-end C): one fix does not make the whole finding
      // fixed when a scan that finished after the last change still finds it
      // needing a decision (say the service still runs after its start mode
      // was changed). It needs a decision again; the fixes made stay listed
      // and can still be put back.
      const last = jf.lastChange && S.isIsoUtc(jf.lastChange.atUtc) ? Date.parse(jf.lastChange.atUtc) : null;
      const stillFound = scanMs !== null && last !== null && scanMs > last && inLatest.has(f.id) && f.status === 'needs-decision';
      if (!stillFound) return { status: 'fixed', kind: 'fixed', fixes, decision: null };
      if (jf.decision) return { status: 'left', kind: 'left', fixes, decision: jf.decision };
      return { status: 'needs-decision', kind: 'still-found', fixes, decision: null };
    }
    if (jf.decision) return { status: 'left', kind: 'left', fixes: [], decision: jf.decision, undone: jf.undone.length > 0 };
    if (f.status === 'fixed') return { status: 'needs-decision', kind: 'undecided', fixes: [], decision: null };   // a fix the journal cannot show is not claimed
    // Wiring review (end-to-end A): our own tools (Syncro, Splashtop) are not
    // "left as it is" by anyone; the approved sample shows them as "No action"
    // and counts only what the technician left. They count as nothing to do.
    if (f.status === 'left' && ownerOf(f) === 'ours' && !(plain(f.owner) && plain(f.owner.override))) return { status: 'clear', kind: 'ours', fixes: [], decision: null };
    return { status: f.status, kind: jf.undone.length ? 'undone' : f.status, fixes: [], decision: null, undone: jf.undone.length > 0 };
  };

  const ids = new Set(findings.map((f) => f.id));
  // Findings a standing fix was made to that the latest scan no longer shows.
  const gone = [];
  for (const e of jr.standing) {
    if (NOT_A_ROW.includes(e.actionId) || ids.has(e.findingId)) continue;
    ids.add(e.findingId);
    const f = findFinding(e.findingId);
    gone.push(f ? Object.assign({}, f, { status: 'fixed' }) : { id: e.findingId, kind: 'gone', title: targetName(e) || 'Something we found', status: 'fixed', firstSeen: null });
  }
  const all = findings.concat(gone);
  const merged = all.map((f) => ({ f, out: outcome(f) }));
  const tiles = Object.fromEntries(S.FINDING_STATUSES.map((s) => [s, 0]));
  for (const m of merged) tiles[own(tiles, m.out.status) ? m.out.status : 'needs-decision'] += 1;
  tiles.total = merged.length;
  return { jr, merged, tiles, findings, findFinding, all };
}

// ---------------------------------------------------------------------------
// 7. The report
// ---------------------------------------------------------------------------

/**
 * @param {object} input
 * @param {object} input.job         job.json (actions-schema validateJob must pass)
 * @param {object} [input.answers]   the interview answers (advice-plan buildPlan), plus amountPaid (local extension)
 * @param {string|null} [input.typeId]  the scam type, or 'not-on-list'
 * @param {object} input.scanResult  judge.js output of the latest scan (findings, counts, reinstall, sessions, partOfWindowsUnused)
 * @param {object[]} [input.journal] the job's journal entries, in order
 * @param {object} [input.technician]  { name, observed: { emailWasOpen, savedPasswords, paymentPageSeen, bankSiteSeen } }
 * @param {object} [input.options]
 *   reportDateUtc       the date printed on the report (default: job.updatedUtc). No clock is read.
 *   utcOffsetMinutes    the PC's time zone from a collector's host block; times are UTC when it is missing
 *   customerName        printed in the facts block
 *   computer            { model, serial, windows } for the facts block
 *   recheck             { atUtc, afterRestart, judgement } the "Check again" scan
 *   earlierJudgements   judgements of earlier scans (local extension)
 *   scanUtc             when the latest scan finished (local extension; see mergeWithJournal)
 *   manifest            evidence\manifest.json, for the evidence panel's counts
 *   largePrint, safePhraseCards, walletFooter, library
 * @returns {{ok: true, data: object}|{ok: false, error: string}}
 */
function buildReport(input) {
  const inp = plain(input) ? input : {};
  const job = inp.job;
  if (A.validateJob(job).length) return { ok: false, error: 'The job record could not be read soundly, so no report was made. Open the job again, then make the report.' };
  const j = inp.scanResult;
  if (!plain(j) || !Array.isArray(j.findings) || !plain(j.reinstall)) return { ok: false, error: 'There is no finished scan for this job, so no report was made. Run the checks first.' };
  const o = plain(inp.options) ? inp.options : {};
  const tech = plain(inp.technician) ? inp.technician : {};
  const answers = plain(inp.answers) ? inp.answers : {};
  const problems = [];

  const offset = typeof o.utcOffsetMinutes === 'number' && Number.isFinite(o.utcOffsetMinutes) && o.utcOffsetMinutes >= -720 && o.utcOffsetMinutes <= 840 ? o.utcOffsetMinutes : null;
  const c = clock(offset);
  if (isStr(j.sinceUtc) && j.sinceUtc !== job.sinceUtc) problems.push({ code: 'since-differs' });

  // --- the journal and the findings, merged (mergeWithJournal: the engine counts the same way) ---
  const mj = mergeWithJournal(j.findings, inp.journal, o.earlierJudgements, o.scanUtc);
  const jr = mj.jr;
  if (!jr.sound && Array.isArray(inp.journal) && inp.journal.length) problems.push({ code: 'journal-unsound' });
  const merged = mj.merged;
  const tiles = mj.tiles;
  const findings = mj.findings;
  const findFinding = mj.findFinding;
  const all = mj.all;

  // --- the plan ---
  const pf = planFindings(j, { journal: jr.sound ? inp.journal : [], observed: tech.observed });
  const plan = P.buildPlan({ typeId: inp.typeId, answers, findings: pf.findings }, { safePhraseCards: o.safePhraseCards, walletFooter: o.walletFooter, library: o.library });

  // --- remote tools and sessions ---
  const tools = merged.filter((m) => m.f.kind === 'remote-tool');
  const evidenceTools = tools.filter((m) => isEvidenceTool(m.f) || (m.out.status === 'fixed' && m.f.kind === 'remote-tool' && !(plain(m.f.owner) && m.f.owner.owner === 'ours')));
  const toolIds = new Set(evidenceTools.map((m) => m.f.id));
  const sessions = (Array.isArray(j.sessions) ? j.sessions : []).filter((s) => plain(s) && toolIds.has(s.findingId) && s.inWindow !== false && S.isIsoUtc(s.startUtc) && S.isIsoUtc(s.endUtc))
    .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc));

  const sessionLines = [];
  for (const m of evidenceTools) {
    const mine = sessions.filter((s) => s.findingId === m.f.id);
    if (!mine.length) continue;
    const list = mine.map((s) => {
      const about = s.approximate === true ? 'about ' : '';
      return c.day(s.startUtc) + ' from ' + about + c.time(s.startUtc) + ' to ' + about + c.time(s.endUtc) + ' (' + (s.approximate === true ? 'about ' : '') + duration(s.startUtc, s.endUtc) + ')';
    });
    sessionLines.push({ id: 'sessions-' + m.f.id, text: m.f.title + '\'s own log shows ' + count(mine.length, 'remote session', 'remote sessions') + ': ' + listPhrase(list) + '. A log like this can be incomplete: it may not record every session.' });
  }

  // --- what the journal says was done, in counts ---
  const done = jr.standing.filter((e) => !NOT_A_ROW.includes(e.actionId));
  const nameOf = (e) => { const f = findFinding(e.findingId); return f && isStr(f.title) ? f.title : targetName(e); };
  const removedNames = Array.from(new Set(done.filter((e) => REMOVALS.includes(e.actionId)).map(nameOf).filter(Boolean)));
  const quarantined = new Set(done.filter((e) => QUARANTINES.includes(e.actionId)).map((e) => e.findingId)).size;
  const switchedOff = new Set(done.filter((e) => SWITCH_OFFS.includes(e.actionId)).map((e) => e.findingId)).size;
  const settingsPutRight = done.filter((e) => SETTING_CHANGES.includes(e.actionId)).length;

  const couldNot = merged.filter((m) => m.f.kind === 'check' && m.out.status === 'could-not-check');
  const advice = j.reinstall;
  // An advice level this file does not know is read as 'offer': never as "no reason".
  const level = ['recommend', 'offer', 'no-reason-found'].includes(advice.level) ? advice.level : 'offer';

  // --- page 1: In short ---
  const inShort = [];
  const told = plan.youToldUs && Array.isArray(plan.youToldUs.sentences) ? plan.youToldUs.sentences : [];
  for (const s of told.filter((x) => x.id === 'started' || x.id === 'who' || x.id === 'connected')) inShort.push({ id: 'told-' + s.id, text: s.text, from: 'library' });
  if (evidenceTools.length) {
    const names = listPhrase(evidenceTools.map((m) => m.f.title));
    inShort.push({ id: 'tools', text: 'This computer\'s own records show ' + (evidenceTools.length === 1 ? 'a remote-control program called ' + names : 'remote-control programs called ' + names) + '.' });
    for (const s of sessionLines) inShort.push({ id: s.id, text: s.text });
  } else {
    const remoteChecks = merged.filter((m) => m.f.kind === 'check' && own(S.CHECKS, m.f.checkId) && S.CHECKS[m.f.checkId].group === 'remote-tools');
    const failed = remoteChecks.some((m) => m.out.status === 'could-not-check');
    inShort.push({ id: 'tools', text: 'In what we checked, we found no remote-control program used on this computer since ' + c.date(job.sinceUtc) + (failed ? ', but some of those checks could not be completed (see page 2).' : '.') });
  }
  const did = [];
  if (removedNames.length) did.push('removed ' + listPhrase(removedNames));
  if (quarantined) did.push('moved ' + count(quarantined, 'other program', 'other programs') + ' to a locked folder on this computer');
  if (switchedOff) did.push('stopped ' + count(switchedOff, 'thing', 'things') + ' from starting by itself');
  if (settingsPutRight) did.push('put right ' + count(settingsPutRight, 'setting that had been changed', 'settings that had been changed'));
  inShort.push({ id: 'done', text: did.length ? 'We ' + listPhrase(did) + '.' : 'We did not remove or change anything on this computer.' });
  if (level === 'recommend') inShort.push({ id: 'reinstall', text: 'We also recommend reinstalling Windows, for the reasons below.' });
  else if (level === 'offer') inShort.push({ id: 'reinstall', text: 'Reinstalling Windows is your choice. The reasons you might are below.' });
  else inShort.push({ id: 'reinstall', text: 'We found no reason to recommend reinstalling Windows.' });
  if (couldNot.length) inShort.push({ id: 'could-not-check', text: countCap(couldNot.length, 'check', 'checks') + ' could not be completed. ' + (couldNot.length === 1 ? 'It is' : 'They are') + ' listed on page 2.' });

  // --- page 1: reinstall block ---
  // A reason with no customer words here is not printed, and the screen is told (problem 'reinstall-reason-no-words').
  for (const r of (Array.isArray(advice.reasons) ? advice.reasons : [])) if (plain(r) && isStr(r.id) && !own(REINSTALL_WORDS, r.id)) problems.push({ code: 'reinstall-reason-no-words', id: r.id });
  const reasonRows = (Array.isArray(advice.reasons) ? advice.reasons : []).filter((r) => plain(r) && isStr(r.id) && own(REINSTALL_WORDS, r.id))
    .map((r) => ({ id: r.id, text: upperFirst(REINSTALL_WORDS[r.id]) + '.' }));
  const ov = plain(advice.override) ? advice.override : null;
  let overrideText = null;
  if (ov && ov.lowered) {
    const why = typedReason(ov.reason, problems, 'reinstall');
    overrideText = { from: 'technician', text: why ? 'Our technician changed this advice. Their reason: "' + why + '"' : 'Our technician changed this advice. The reason is in our job notes.' };
  } else if (ov) overrideText = { from: 'report', text: 'Our technician raised this advice.' };
  const reinstallBlock = {
    level,
    title: REINSTALL_LEVEL_TEXT[level].title,
    text: level === 'no-reason-found' ? REINSTALL_LEVEL_TEXT[level].text : (reasonRows.length ? REINSTALL_LEVEL_TEXT[level].text : (level === 'recommend' ? 'We recommend it for this computer.' : 'It is your choice, not our recommendation.')),
    reasons: level === 'no-reason-found' ? [] : reasonRows,
    override: overrideText,
  };

  // --- page 1: facts ---
  const comp = plain(o.computer) ? o.computer : {};
  const cleanText = (v, max) => (isStr(v) && v.trim() && !/[\u0000-\u001f\u007f]/.test(v) ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null);
  const computer = [cleanText(comp.model, 80), cleanText(comp.serial, 40)].filter(Boolean).join(' \u00b7 ') || null;
  const facts = [
    { id: 'customer', label: FACT_LABELS.customer, value: cleanText(o.customerName, 80) },
    { id: 'computer', label: FACT_LABELS.computer, value: computer },
    { id: 'windows', label: FACT_LABELS.windows, value: cleanText(comp.windows, 80) },
    { id: 'checked-from', label: FACT_LABELS.checkedFrom, value: c.date(job.sinceUtc) + ', ' + c.time(job.sinceUtc) },
  ].filter((f) => f.value !== null);

  const reportUtc = S.isIsoUtc(o.reportDateUtc) ? o.reportDateUtc : job.updatedUtc;
  const meta = {
    title: TITLES.report,
    subtitle: TITLES.subtitle,
    jobLabel: (job.ticketNumber ? 'Job ' + job.ticketNumber + ' \u00b7 ' : '') + c.date(reportUtc),
    technician: cleanText(tech.name, 60) ? 'Technician: ' + cleanText(tech.name, 60) : null,
    largePrint: o.largePrint === true,
    timesNote: offset === null ? 'Times are in UTC, because this computer\'s time zone could not be read.' : 'Times are from this computer\'s own clock.',
  };

  // Fix-and-join (logic ADV2-21): Windows out of support is its own block on page 1,
  // with what to do about it. Reinstalling the same version would not fix it.
  const ws = merged.map((m) => m.f).find((f) => f.id === 'change:windows-support' && plain(f.windowsSupport));
  const windowsUpdates = ws ? {
    title: ws.windowsSupport.status === 'ended' ? 'Windows updates: this version no longer gets security updates' : 'Windows updates: only with Extended Security Updates',
    text: [ws.windowsSupport.sentence, ws.windowsSupport.advice].filter(isStr).join(' ').replace(/\bthe PC\b/g, 'the computer'),
  } : null;

  const page1 = {
    title: TITLES.page1,
    facts,
    inShort: { title: TITLES.inShort, sentences: inShort },
    reinstall: reinstallBlock,
    windowsUpdates,
    steps: { from: 'library', title: TITLES.page1, items: plan.whatToDoNow, generalInformation: plan.generalInformation },
    bankReminder: plan.bankReminder ? Object.assign({ from: 'library' }, plan.bankReminder) : null,
    warning: Object.assign({ from: 'library' }, plan.warning),
  };

  // --- page 2: You told us (answers only) ---
  const youToldUs = told.map((s) => ({ id: s.id, text: s.text, from: 'library' }));
  const amount = typeof answers.amountPaid === 'number' && Number.isFinite(answers.amountPaid) && answers.amountPaid > 0 && answers.amountPaid < 1000000 ? answers.amountPaid : null;
  if (answers.amountPaid !== undefined && answers.amountPaid !== null && amount === null) problems.push({ code: 'answers.amountPaid' });
  if (amount !== null) youToldUs.push({ id: 'amount', text: 'You told us the amount was \u00a3' + (Number.isInteger(amount) ? String(amount) : amount.toFixed(2)) + '.', from: 'answers' });

  // --- page 2: the computer's records (findings only) ---
  const records = [];
  for (const m of evidenceTools) {
    const fs = plain(m.f.firstSeen) ? m.f.firstSeen : {};
    let line;
    if (fs.timing === 'inside' && S.isIsoUtc(fs.utc)) line = m.f.title + ' first appeared on ' + c.date(fs.utc) + ' at ' + (weakDate(fs.source, fs.precision) ? 'about ' : '') + c.time(fs.utc) + '.';
    else if (fs.timing === 'before') line = m.f.title + ' was already on this computer before ' + c.date(job.sinceUtc) + '.';
    else line = m.f.title + ' is a remote-control program. We could not tell when it arrived.';
    records.push({ id: 'tool-' + m.f.id, text: line });
  }
  for (const s of sessionLines) records.push({ id: s.id, text: s.text });
  const newProgs = merged.filter((m) => m.f.kind === 'new-program' && plain(m.f.firstSeen) && m.f.firstSeen.timing === 'inside');
  if (newProgs.length) records.push({ id: 'new-programs', text: countCap(newProgs.length, 'other program was', 'other programs were') + ' added since ' + c.date(job.sinceUtc) + ': ' + listPhrase(newProgs.map((m) => m.f.title)) + '.' });
  const isChange = (m) => !['remote-tool', 'context-tool', 'new-program', 'check', 'gone'].includes(m.f.kind);
  const changed = merged.filter((m) => isChange(m) && seenIn(m.f) && seenOf(m.f).timing === 'inside');
  const maybe = merged.filter((m) => isChange(m) && seenIn(m.f) && seenOf(m.f).timing === 'possibly-inside');
  const accountsToo = changed.some((m) => m.f.group === 'accounts-network' && /^change:(account|made-admin|password)/.test(String(m.f.id)));
  const thing = accountsToo ? ['Windows setting or account was', 'Windows settings or accounts were'] : ['Windows setting was', 'Windows settings were'];
  if (changed.length) records.push({ id: 'settings', text: countCap(changed.length, thing[0], thing[1]) + ' changed in the same period. ' + (changed.length === 1 ? 'It is' : 'They are') + ' in the table below.' });
  if (maybe.length) records.push({ id: 'settings-maybe', text: countCap(maybe.length, 'more setting', 'more settings') + (maybe.length === 1 ? ' may have been' : ' may have been') + ' changed in the same period: Windows only shows that ' + (maybe.length === 1 ? 'it' : 'they') + ' changed on or after ' + c.date(job.sinceUtc) + '. ' + (maybe.length === 1 ? 'It is' : 'They are') + ' in the table below.' });
  if (!records.length) records.push({ id: 'none', text: 'In what we checked, this computer\'s records show no remote-control program and no other change since ' + c.date(job.sinceUtc) + '.' + (couldNot.length ? ' Some checks could not be completed: see "What we could not check" below.' : '') });
  records.push({ id: 'times', text: meta.timesNote });

  // --- page 2: the table ---
  const rows = [];
  for (const m of merged) {
    const f = m.f;
    if (f.kind === 'check' || f.kind === 'context-tool') continue;
    if (f.kind === 'remote-tool' && !evidenceTools.includes(m) && m.out.kind !== 'left') continue;   // ours and the like go under "still on this computer"
    if (f.kind === 'remote-tool' && plain(f.owner) && f.owner.owner === 'ours') continue;
    let result;
    if (m.out.kind === 'fixed') {
      const words = Array.from(new Set(m.out.fixes.map((e) => RESULT_WORDS[e.actionId]).filter(Boolean)));
      result = { kind: m.out.fixes.some((e) => QUARANTINES.includes(e.actionId)) && !m.out.fixes.some((e) => REMOVALS.includes(e.actionId)) ? 'quarantined' : 'fixed', text: words.join('; ') };
    } else if (m.out.kind === 'left') {
      const why = typedReason(m.out.decision && m.out.decision.reason, problems, f.id);
      result = why ? { kind: 'left', text: RESULT_TEXT.left + '. Reason given: "' + why + '"', from: 'technician' } : { kind: 'left', text: RESULT_TEXT.leftReasonHidden };
    } else if (f.status === 'left' && plain(f.owner) && plain(f.owner.override)) {
      const why = typedReason(f.owner.override.reason, problems, f.id);
      result = why ? { kind: 'left', text: RESULT_TEXT.left + '. Reason given: "' + why + '"', from: 'technician' } : { kind: 'left', text: RESULT_TEXT.left };
    } else if (m.out.kind === 'interrupted') result = { kind: 'interrupted', text: RESULT_TEXT.interrupted };
    else if (m.out.kind === 'undone') result = { kind: 'undone', text: RESULT_TEXT.undone };
    else if (m.out.status === 'left') result = { kind: 'left', text: RESULT_TEXT.left };
    else if (m.out.status === 'clear') continue;
    else result = { kind: 'needs-decision', text: RESULT_TEXT.undecided };
    rows.push({ findingId: f.id, when: whenCell(seenOf(f), c), what: customerWhat(f), result });
  }
  const order = (r) => (r.when.text === WHEN_TEXT.before ? 2 : r.when.text === WHEN_TEXT.unknown ? 3 : 1);
  const firstUtc = (id) => { const f = all.find((x) => x.id === id); const fs = seenOf(f); return fs && S.isIsoUtc(fs.utc) ? Date.parse(fs.utc) : 0; };
  rows.sort((a, b) => order(a) - order(b) || firstUtc(a.findingId) - firstUtc(b.findingId));
  const clearRows = merged.filter((m) => m.f.kind === 'check' && m.out.status === 'clear' && own(S.CHECKS, m.f.checkId));
  // First-stage groups by their check; second-stage groups by the parts their clear row claims.
  const clearGroups = Array.from(new Set(clearRows.filter((m) => !Array.isArray(m.f.parts)).map((m) => S.CHECKS[m.f.checkId].group)));
  const stage2Words = new Map();
  for (const m of clearRows.filter((x) => Array.isArray(x.f.parts) && own(STAGE2_NOTHING_WORDS, x.f.group))) {
    const parts = new Set(m.f.parts.map((p) => p && p.part));
    const phrases = STAGE2_NOTHING_WORDS[m.f.group];
    const named = phrases.filter(([need]) => need.length && need.every((p) => parts.has(p)));
    const covered = new Set(named.flatMap(([need]) => need));
    const rest = phrases.find(([need]) => !need.length);
    const words = named.map(([, w]) => w);
    if (rest && Array.from(parts).some((p) => !covered.has(p))) words.push(rest[1]);
    if (words.length) stage2Words.set(m.f.group, words);
  }
  if (clearGroups.length || stage2Words.size) {
    const ordered = Object.keys(GROUP_WORDS).filter((g) => clearGroups.includes(g) || stage2Words.has(g));
    const what = ordered.flatMap((g) => (stage2Words.has(g) ? stage2Words.get(g) : [GROUP_WORDS[g]]));
    rows.push({ findingId: null, when: { text: '\u2014', approximate: false }, what: upperFirst(listPhrase(what)), result: { kind: 'nothing-found', text: RESULT_TEXT.nothingFound } });
  }
  if (couldNot.length) rows.push({ findingId: null, when: { text: '\u2014', approximate: false }, what: countCap(couldNot.length, 'check', 'checks') + ' that could not be completed', result: { kind: 'could-not-check', text: RESULT_TEXT.couldNotCheck } });

  // --- page 2: remote-control programs still on this computer ---
  const still = [];
  const present = tools.filter((m) => m.f.present !== false && !m.out.fixes.some((e) => REMOVALS.includes(e.actionId)));
  const byOwner = new Map();
  for (const m of present) {
    const owner = plain(m.f.owner) && OWNER_WORDS[m.f.owner.owner] ? m.f.owner.owner : 'not-recognised';
    const key = m.f.owner && m.f.owner.syncroState === 'someone-elses' ? 'someone-elses' : owner;
    if (!byOwner.has(key)) byOwner.set(key, []);
    byOwner.get(key).push(m);
  }
  for (const [owner, list] of byOwner) {
    const names = listPhrase(list.map((m) => m.f.title));
    let text;
    if (owner === 'someone-elses') text = names + ' is linked to a Syncro account that is not ours.';
    else text = OWNER_WORDS[owner](names, list.length > 1);
    const done2 = list.flatMap((m) => m.out.fixes.map((e) => RESULT_WORDS[e.actionId])).filter(Boolean);
    if (done2.length) text += ' What we did: ' + Array.from(new Set(done2)).join('; ').toLowerCase() + '.';
    still.push({ ownerLabel: owner, findingIds: list.map((m) => m.f.id), names: list.map((m) => m.f.title), text });
  }
  const quickAssistUsed = tools.some((m) => m.f.tool === 'quick-assist');
  if (!quickAssistUsed) still.push({ ownerLabel: 'part-of-windows', findingIds: [], names: ['Quick Assist'], text: QUICK_ASSIST });

  // --- page 2: what we could not check, in full ---
  const cnc = [];
  for (const m of couldNot) {
    const f = m.f;
    const noun = own(CHECK_WORDS, f.checkId) ? CHECK_WORDS[f.checkId] : (isStr(f.title) ? f.title.toLowerCase() : 'one part of the check');
    const reasons = Array.isArray(f.reasons) ? f.reasons : [];
    let text;
    if (f.notApplicable) text = 'We could not check ' + noun + ': it is not part of this version of Windows.';
    else if (reasons.some((r) => ['failed', 'timedOut', 'skipped', 'missing', 'malformed'].includes(r))) text = 'We could not check ' + noun + '.';
    else if (reasons.includes('coverage-short')) text = S.isIsoUtc(f.coverageFrom) ? 'Windows only kept ' + noun + ' back to ' + c.longDay(f.coverageFrom) + '.' : 'Windows\' ' + noun + ' do not go back as far as ' + c.date(job.sinceUtc) + '.';
    else if (reasons.includes('truncated')) text = 'There was more in ' + noun + ' than we could list, so not all of it was checked.';
    else if (reasons.includes('coverage-unknown')) text = 'For ' + noun + ', we could not tell how far back the records go.';
    else if (reasons.includes('dates-not-known')) text = 'In ' + noun + ', some items had no date we could rely on, so we could not tell whether they arrived before or after ' + c.date(job.sinceUtc) + '.';
    else text = 'We could not check ' + noun + '.';
    cnc.push({ checkId: f.checkId, text });
  }
  for (const m of evidenceTools.filter((x) => sessions.some((s) => s.findingId === x.f.id))) cnc.push({ checkId: null, text: LIMITS.files(m.f.title) });
  cnc.push({ checkId: null, text: LIMITS.accounts });

  // --- page 2: disclaimer and the check again ---
  const disclaimer = [evidenceTools.length ? DISCLAIMER.found : DISCLAIMER.none];
  if (level === 'recommend') disclaimer.push(DISCLAIMER.reinstall);
  const re = plain(o.recheck) ? o.recheck : null;
  let recheck = null;
  if (re && S.isIsoUtc(re.atUtc) && plain(re.judgement) && Array.isArray(re.judgement.findings)) {
    const rf = re.judgement.findings.filter(plain);
    const open = rf.filter((f) => f.status === 'needs-decision').length;
    const failed = rf.filter((f) => f.status === 'could-not-check').length;
    const when = (re.afterRestart === true ? 'after a restart ' : '') + 'on ' + c.longDay(re.atUtc) + ' at ' + c.time(re.atUtc);
    if (open) recheck = 'We checked again ' + when + ' and found ' + count(open, 'thing', 'things') + ' still to deal with.';
    else recheck = 'We checked again ' + when + ' and found nothing new in what we checked' + (failed ? ', but ' + count(failed, 'check', 'checks') + ' could not be completed.' : '.');
  } else if (re) problems.push({ code: 'recheck-unreadable' });
  if (recheck) disclaimer.push(recheck);

  const page2 = {
    title: TITLES.page2,
    youToldUs: { title: TITLES.youToldUs, sentences: youToldUs },
    pcRecords: { title: TITLES.pcRecords, sentences: records },
    table: { title: TITLES.table, columns: ['When', 'What', 'Result'], rows },
    remoteTools: { title: TITLES.remoteTools, items: still },
    couldNotCheck: { title: TITLES.couldNotCheck, items: cnc },
    disclaimer,
    signatures: [
      { id: 'technician', label: 'Technician', name: cleanText(tech.name, 60) },
      { id: 'customer', label: 'Customer', name: null },
    ],
  };

  // --- page 3: from the library ---
  const page3 = {
    from: 'library',
    title: TITLES.page3,
    howItWorks: plan.howItWorks,
    howToSpot: plan.howToSpot,
    nextTime: plan.nextTime,
    alsoForThisScam: plan.alsoForThisScam,
    safePhrase: plan.safePhrase,
  };

  // --- panels (the technician's screen) ---
  const stepFor = (...ids) => { const s = plan.whatToDoNow.find((x) => ids.includes(x.id) || (x.id === 'also' && Array.isArray(x.merged) && x.merged.some((y) => ids.includes(y)))); return s ? s.id : null; };
  const obs = plain(tech.observed) ? tech.observed : {};
  const seen = Array.isArray(answers.seen) ? answers.seen : [];
  const check = [];
  const addCheck = (id, text, source, stepIds) => check.push({ id, text, source, stepId: stepFor(...stepIds) });
  if (obs.paymentPageSeen === true) addCheck('payment-page', 'A payment page was opened while they were connected (your note).', 'technician', ['card-dispute', 'card-check', 'card-seen', 'wallet-dispute']);
  if (obs.emailWasOpen === true) addCheck('email-open', 'Email was signed in while they were connected (your note).', 'technician', ['email-password', 'passwords']);
  if (typeof obs.savedPasswords === 'number' && obs.savedPasswords > 0) addCheck('saved-passwords', count(obs.savedPasswords, 'password is', 'passwords are').replace(/^one/, 'One') + ' saved in the browser (your note). Names of the sites only, never the passwords.', 'technician', ['email-password', 'passwords']);
  if (obs.bankSiteSeen === true) addCheck('bank-site', 'A bank\'s website was opened while they were connected (your note).', 'technician', ['bank-now']);
  if (seen.includes('card-number')) addCheck('card-number', 'The customer says they saw or were given the card number.', 'answers', ['card-dispute', 'card-seen']);
  if (seen.includes('bank-login') || seen.includes('code')) addCheck('bank-login', 'The customer says a bank log-in or a code was seen.', 'answers', ['bank-now']);
  if (seen.includes('photo-id')) addCheck('photo-id', 'The customer says photo ID was seen.', 'answers', ['photo-id']);
  if (answers.phoneInvolved === true) addCheck('phone', 'A phone or tablet was involved too.', 'answers', ['phone-device']);
  if (answers.workUse === 'employer' || answers.workUse === 'own-business' || answers.workUse === true || answers.workUse === 'yes') addCheck('work', 'This computer is used for work or a business.', 'answers', ['work-it', 'business-breach', 'work-check']);
  for (const item of check) if (!item.stepId) problems.push({ code: 'customer-check-without-step', id: item.id });

  const manifest = plain(o.manifest) && !A.validateManifest(o.manifest).length ? o.manifest : null;
  if (o.manifest !== undefined && o.manifest !== null && !manifest) problems.push({ code: 'manifest-unsound' });
  const ev = manifest ? manifest.entries : [];
  const evidenceLines = [
    'Before anything is removed, each change is written to this job\'s record on the USB stick, with how it was before.',
    manifest ? count(ev.filter((e) => e.kind === 'copied').length, 'file is', 'files are') + ' copied as evidence to this job\'s folder on the USB stick. No program is ever copied there.' : 'No evidence list was found for this job.',
    jr.putBackable.length ? countCap(jr.putBackable.length, 'change', 'changes') + ' can be put back from here.' : 'Nothing done in this job can be put back from here.',
    'Quarantined files stay on this PC in a locked folder for 30 days, not on the USB stick. They can be put back until then.',
    'Removed programs cannot be put back.',
  ].map(upperFirst);
  const putBack = jr.putBackable.map((e) => {
    const def = A.ACTIONS[e.actionId];
    const item = { seq: e.seq, findingId: e.findingId, actionId: e.actionId, what: customerWhatFor(e), kind: def.kind, putBack: def.putBack };
    if (def.kind === 'quarantine') item.keptUntilText = 'Kept on this PC until ' + c.date(A.keepUntil(e.atUtc));
    return item;
  });
  const cannot = done.filter((e) => A.ACTIONS[e.actionId].putBack === null).map((e) => ({ seq: e.seq, findingId: e.findingId, actionId: e.actionId, what: customerWhatFor(e), says: A.ACTION_KINDS['cannot-undo'].says }));
  function customerWhatFor(e) { const f = findFinding(e.findingId); return f ? customerWhat(f) : (targetName(e) || 'Something we changed'); }

  const needs = tiles['needs-decision'];
  const after = [
    'Run Malwarebytes, then restart.',
    'Check again repeats every check after the restart, to see whether anything came back.',
    'Our own agent is installed last, so it is never mixed up with what was left behind.',
    needs ? countCap(needs, 'row still needs', 'rows still need') + ' a decision. You confirm each one before it changes anything.' : 'Every row has a decision.',
  ];
  if (jr.interrupted.length) after.push(countCap(jr.interrupted.length, 'fix was', 'fixes were') + ' interrupted. Scan again to see what state ' + (jr.interrupted.length === 1 ? 'it' : 'they') + ' left.');
  if (answers.workUse === 'employer' || answers.workUse === true || answers.workUse === 'yes') after.push('This computer may belong to an employer: ask their IT support before reinstalling Windows or installing our agent.');
  after.push(recheck ? 'Check again has been run.' : 'Check again has not been run yet.');

  // --- Syncro: counts only ---
  const nc = G.noteCounts({ judgement: { findings: all, counts: tiles, reinstall: { level } }, entries: jr.sound ? inp.journal : [] });
  const syncro = {
    mayPost: A.maySendToSyncro(job),
    why: job.state === 'clean' ? (job.syncro.notePostedUtc ? G.WHY.sent : G.WHY.allowed) : job.state === 'open' ? G.WHY.open : G.WHY.closed,
    counts: nc.ok ? nc.data : null,
    error: nc.ok ? null : nc.error,
  };

  // --- a report made before the job is clean is a draft ---
  const draftWhy = [];
  if (job.state !== 'clean' && !(job.state === 'closed' && job.closedAs === 'clean')) draftWhy.push('The job is still open: this is a draft.');
  if (needs) draftWhy.push('Some rows still need a decision.');
  if (!jr.sound && Array.isArray(inp.journal) && inp.journal.length) draftWhy.push('The record of fixes could not be read, so nothing done is shown.');
  meta.draft = draftWhy.length > 0;
  meta.draftWhy = draftWhy;

  return {
    ok: true,
    data: {
      schema: REPORT_SCHEMA,
      jobId: job.jobId,
      meta,
      tiles,
      page1,
      page2,
      page3,
      panels: {
        customerToCheck: { title: 'For the customer to check', intro: 'Nothing here can be fixed from this PC. Each line is covered by a step in the report\'s "What to do now".', items: check },
        evidence: { title: 'Evidence and putting things back', lines: evidenceLines, putBack, cannotPutBack: cannot },
        afterFixes: { title: 'After the fixes', lines: after, needsDecision: needs, interrupted: jr.interrupted.length, recheckDone: !!recheck },
      },
      syncro,
      plan: { typeId: plan.typeId, typeKnown: plan.typeKnown, problems: plan.problems, findings: pf.findings, droppedReasons: pf.droppedReasons },
      problems,
    },
  };
}

module.exports = {
  REPORT_SCHEMA,
  PLAN_FIELD_SOURCES, NOT_EVIDENCE_OWNERS,
  TITLES, RESULT_WORDS, RESULT_TEXT, CUSTOMER_WHAT, SETTING_WORDS, EXCLUSION_WORDS, CHECK_WORDS, GROUP_WORDS,
  REINSTALL_WORDS, REINSTALL_LEVEL_TEXT, LIMITS, DISCLAIMER, QUICK_ASSIST, OWNER_WORDS,
  OWN_TEXT_BANS, OWN_TEXT_ALLOWED, PC_CLAIM_BAN,
  planFindings, buildReport, mergeWithJournal,
  ownText, pageText, ownTextFault, weakDate, customerWhat,
  TYPED_BANS,
  _internals: { readJournal, standingFixes, whenCell, duration, clock, isEvidenceTool, typedReason, collectText },
};
