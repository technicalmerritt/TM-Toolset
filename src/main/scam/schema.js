'use strict';

// Scam recovery checker: the one shared contract.
//
// Every other module under src/main/scam/ imports this file: the collectors'
// builders work from the row fields named here, the runner uses the
// validators, and the judgement code uses the lists (identity, tier, owner,
// status, severity, reinstall advice). Data shapes only: no I/O and no
// judgement.
//
// First stage (what is running, remote-control programs, new programs):
//   collect-quick.ps1, collect-remote.ps1, collect-new.ps1
// Second stage (Windows settings, damage and lock-in, accounts and network):
//   collect-settings.ps1, collect-accounts.ps1    (section 1b)
// What a fix may do, the journal, the job folder and the Syncro gate are in
// actions-schema.js, which builds on this file.
//
// Rules that hold everywhere (they come from the review, not from taste):
//
//  1. A check that fails must never read as "nothing found" (CR-01). Every
//     check comes back as a CheckResult. Only status 'empty' means "we looked
//     properly and there is nothing". A check that could read only part of its
//     sources (for example the machine keys but not the user's hive) is
//     'failed' and keeps the rows it did get.
//  2. Collectors are READ-ONLY and thin: they read facts and print them. They
//     never match against the tool list and never decide anything. See
//     COLLECTOR_BANS and lintCollectorSource().
//  3. Dates are ISO 8601 UTC strings ending in "Z". A row never has a bare date
//     field: every date sits in the row's `dates` list with the source it came
//     from, because "first seen" is the EARLIEST of several dates and some
//     sources reset when a program updates (DATE_SOURCES).
//  4. Per-user facts come from HKEY_USERS\<SID> and the chosen profile folder,
//     never from HKCU or %AppData% (those are the elevated administrator's).
//     Accounts are matched by SID, never by name. The hive is never loaded by
//     us: if it is not loaded the check is 'failed' with 'hive-not-loaded'.
//  5. Strings pass through unchanged. No "printable ASCII only" cleaning: a
//     profile called Zoe-with-an-accent or a non-English signer must survive.
//     (The .ps1 SOURCE is ASCII only; its OUTPUT is UTF-8.)
//  6. Nothing in a row is ever logged or synced: logs carry counts only. The
//     fields in MAIN_ONLY_FIELDS also never reach the renderer.
//  7. Validation problems name the place and the kind of fault and never repeat
//     a value, so they are safe to log. A field NAME is repeated only when it
//     is one of this contract's own names: a name a collector made up could
//     be anything, a value included.
//  8. A check's `error` and `notes` are written on the customer's PC and can
//     hold a folder or file name. Treat them like rows: shown to the
//     technician, never logged, never synced.
//  9. The contract enforces its own limits (rows per check, text length, tool
//     log lines, Zone.Identifier text). Output over a limit is refused, so the
//     check reads 'failed', never a cut-down success.
// 10. A secret never leaves PowerShell and is never read: no password, no
//     auto-logon password, no saved browser password, no Wi-Fi key, no product
//     key, no drive-encryption recovery key. Where it matters that one exists,
//     the row says true or false.
// 11. Where a fact cannot be read without changing something, it is left out
//     and the check's notes say so. Collectors never "try it and put it back".

const SCHEMA_VERSION = 1;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// ---------------------------------------------------------------------------
// 1. Check results
// ---------------------------------------------------------------------------

/**
 * @typedef {'ok'|'empty'|'failed'|'timedOut'|'skipped'} CheckStatus
 *
 * @typedef {object} DateEntry
 * @property {string} utc     ISO 8601 UTC, e.g. "2026-12-10T14:02:11Z" (up to 7 decimals allowed)
 * @property {string} source  a key of DATE_SOURCES
 *
 * @typedef {object} CheckResult
 * @property {string} id                 a key of CHECKS
 * @property {CheckStatus} status
 * @property {object[]} rows             fields per ROWS[CHECKS[id].row]
 * @property {string|null} coverageFrom  ISO UTC: how far back this source reaches on this PC, or null
 * @property {number} ms                 time the check took
 * @property {string|null} error         null for ok/empty; otherwise "<code>" or "<code>: detail" (FAIL_CODES)
 * @property {boolean} [truncated]       true when the row cap was hit: there is more that was not listed
 * @property {string[]} [notes]          short plain-English remarks about what this check could not tell
 *                                       (at most NOTES_MAX of NOTE_MAX_CHARS). A note never changes the status:
 *                                       anything that makes the result unsafe to rely on is a failure, not a note.
 */

// ok       looked properly, found rows (one or more).
// empty    looked properly, nothing there. The ONLY status that may be worded
//          as "nothing found". Needs zero rows and no error.
// failed   could not look, or could only look at part. Rows it did get are kept.
// timedOut ran out of time. Rows it did get are kept.
// skipped  deliberately not run (not applicable to this Windows, selftest).
//
// Decided, so nobody has to ask again:
//  - The chosen account's hive not being loaded is 'failed' (hive-not-loaded),
//    not 'skipped': the check did not look at that account's half.
//  - Windows not keeping a record (Prefetch off, the Program Compatibility
//    Assistant service disabled) is 'failed' (source-off), not 'empty'.
//  - 'skipped' is only ever 'selftest', or 'not-applicable' on a check whose
//    definition says notApplicable (the source does not exist on this Windows).
const CHECK_STATUSES = deepFreeze(['ok', 'empty', 'failed', 'timedOut', 'skipped']);

// The stable first word of CheckResult.error. Judgement turns these into the
// plain-English "could not check because..." lines; free detail may follow
// after ": " and is for the technician only. validateCheck holds a check to
// the pairing: the first code must belong to the check's status.
const FAIL_CODES = deepFreeze({
  'not-applicable': { status: 'skipped', note: 'This source does not exist on this version of Windows.' },
  selftest: { status: 'skipped', note: 'The collector ran in selftest mode.' },
  'constrained-language': { status: 'failed', note: 'PowerShell is locked down on this PC (Constrained Language mode).' },
  'hive-not-loaded': { status: 'failed', note: 'The chosen account is not signed in, so its part of the registry could not be read.' },
  'profile-missing': { status: 'failed', note: 'The chosen account\'s folder was not found.' },
  'access-denied': { status: 'failed', note: 'Windows refused access.' },
  'source-off': { status: 'failed', note: 'Windows was not keeping this record on this PC.' },
  'canary-failed': { status: 'failed', note: 'The check could not see something that is always there, so its result cannot be trusted.' },
  'hidden-by-policy': { status: 'failed', note: 'Windows is set to hide this list, even from an administrator, so it could not be read. What is on the list still applies.' },
  error: { status: 'failed', note: 'An unexpected error.' },
  budget: { status: 'timedOut', note: 'The check ran past its own time budget.' },
  'script-timeout': { status: 'timedOut', note: 'The whole collector script was stopped by the runner.' },
  'script-failed': { status: 'failed', note: 'The collector script returned no data (crashed, blocked, or PowerShell missing).' },
  'malformed-output': { status: 'failed', note: 'The result did not match this contract.' },
  'missing-from-output': { status: 'failed', note: 'The script returned data but not this check.' },
});

// Where a date came from. `precision: 'day'` means only the calendar day is
// known. `resets: true` means the date moves when the program updates or is
// repaired, so it can never be the only reason to call something new.
// First seen = the earliest date across every source; any date before the
// chosen date wins.
const DATE_SOURCES = deepFreeze({
  'uninstall-installdate': { precision: 'day', resets: true, note: 'Uninstall key InstallDate (YYYYMMDD). Windows Installer rewrites it at each patch or repair.' },
  'reg-key-lastwrite': { precision: 'instant', resets: true, note: 'Registry key last-write time: something under the key changed at or after this.' },
  'file-created': { precision: 'instant', resets: false, note: 'File CreationTime. A copy or unzip gets the copy time.' },
  'file-modified': { precision: 'instant', resets: true, note: 'File LastWriteTime.' },
  'folder-created': { precision: 'instant', resets: false, note: 'CreationTime of the program\'s folder.' },
  'prefetch-created': { precision: 'instant', resets: false, note: 'CreationTime of the .pf file: about 10 seconds after the first run from that folder.' },
  'prefetch-modified': { precision: 'instant', resets: true, note: 'LastWriteTime of the .pf file: about the last run.' },
  'process-start': { precision: 'instant', resets: true, note: 'Start time of a process that is running now.' },
  'service-7045': { precision: 'instant', resets: false, note: 'System event 7045 (a service was installed), read from event Properties.' },
  'event-time': { precision: 'instant', resets: false, note: 'TimeCreated of some other event.' },
  'pca-last-launch': { precision: 'instant', resets: true, note: 'PcaAppLaunchDic.txt: last launch from the desktop (UTC).' },
  'pca-record': { precision: 'instant', resets: false, note: 'A PcaGeneralDb record (UTC).' },
  'tool-log-line': { precision: 'instant', resets: false, note: 'A time parsed by judgement from a remote tool\'s own log line. Never written by a collector.' },
});

// Dates that are facts in their own right and never say when something
// ARRIVED: a password being set, an account last signing in, a file going into
// the Recycle Bin. They ride in the same `dates` list, but only on a row shape
// that names them in `moments`, and they are kept out of DATE_SOURCES on
// purpose: everything that works out "first seen" (timeline.js) goes by
// DATE_SOURCES and so leaves these alone.
const MOMENT_SOURCES = deepFreeze({
  'password-set': { precision: 'instant', note: 'When the account\'s password was last set (Get-LocalUser PasswordLastSet).' },
  'account-last-logon': { precision: 'instant', note: 'The account\'s last sign-in as Windows records it (Get-LocalUser LastLogon). Often blank for a Microsoft account.' },
  'recycle-deleted': { precision: 'instant', note: 'The deletion time written inside a Recycle Bin $I record.' },
  'extension-installed': { precision: 'instant', note: 'The install time a browser keeps for an extension in the profile\'s preferences file.' },
});

// Authenticode: the PowerShell SignatureStatus names as they are, plus two of
// ours. Only 'Valid' counts towards identity. 'NotChecked' = not looked at
// (Windows' own folders, a cloud-only file, or over budget); 'CheckFailed' =
// the check itself threw. Neither means "unsigned".
const SIG_STATUSES = deepFreeze([
  'Valid', 'NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError', 'NotSupportedFileFormat', 'Incompatible',
  'NotChecked', 'CheckFailed',
]);

// Remote tools whose own logs the first slice reads, and each artefact by a
// stable id so the collector and the log parsers agree. `{profile}` is the
// chosen profile folder and `{sid}` its SID; %ProgramData% etc. are machine
// folders (safe to take from the environment, unlike %AppData%). `read`:
// 'lines' = raw lines (only those containing one of `filter`, when given),
// 'times' = file times only, the content is NEVER read (key material),
// 'value' = one registry value, 'count' = how many entries, 'events' = event
// Properties. Paths are from desk research: every one is bench-owed.
const TOOLLOG_TOOLS = deepFreeze(['supremo', 'anydesk', 'teamviewer', 'ultraviewer', 'quick-assist', 'chrome-remote-desktop', 'zoho-assist']);
const TOOLLOG_MAX_LINES = 400;      // per artefact file; when cut, the NEWEST lines are kept
const TOOLLOG_MAX_LINE_CHARS = 500;
const ZONE_TEXT_MAX_CHARS = 1024;
// Limits on everything else a collector prints. A Windows path can be 32,767
// characters long, so no single text may be longer than that.
const TEXT_MAX_CHARS = 32767;
const LIST_MAX_ITEMS = 1000;        // any list inside a row (dates, service names, origins)
const ERROR_MAX_CHARS = 2000;
const NOTES_MAX = 8;
const NOTE_MAX_CHARS = 300;

const TOOLLOG_ARTEFACTS = deepFreeze({
  // Supremo logs name the remote COMPUTER. A remote ID is not confirmed: never promise one.
  'supremo.log-incoming': { tool: 'supremo', kind: 'file', read: 'lines', paths: ['%ProgramData%\\SupremoRemoteDesktop\\Log\\Supremo.*.Incoming.log'] },
  'supremo.log-client': { tool: 'supremo', kind: 'file', read: 'lines', paths: ['%ProgramData%\\SupremoRemoteDesktop\\Log\\Supremo.*.Client.log'] },
  'supremo.log-reports': { tool: 'supremo', kind: 'file', read: 'lines', paths: ['%ProgramData%\\SupremoRemoteDesktop\\Log\\Supremo.*.ReportsQueue.log'] },
  'supremo.log-filetransfer': { tool: 'supremo', kind: 'file', read: 'lines', paths: ['%ProgramData%\\SupremoRemoteDesktop\\Log\\Supremo.*.FileTransfer.log'] },
  'supremo.log-service': { tool: 'supremo', kind: 'file', read: 'lines', paths: ['%ProgramData%\\SupremoRemoteDesktop\\Log\\SupremoService.*.Service.log'] },
  // This PC's OWN Supremo ID (the vendor needs it for an abuse report).
  'supremo.reg-client-id': { tool: 'supremo', kind: 'registry', read: 'value', valueName: 'ClientID', paths: ['HKLM\\SOFTWARE\\WOW6432Node\\Supremo', 'HKLM\\SOFTWARE\\Supremo', 'HKU\\{sid}\\Software\\Supremo'] },

  'anydesk.trace-connections': { tool: 'anydesk', kind: 'file', read: 'lines', paths: ['%ProgramData%\\AnyDesk\\connection_trace.txt', '{profile}\\AppData\\Roaming\\AnyDesk\\connection_trace.txt'] },
  'anydesk.trace-service': { tool: 'anydesk', kind: 'file', read: 'lines', filter: ['anynet.relay_conn', 'External address', 'anynet.any_socket', 'anynet.connection_mgr'], paths: ['%ProgramData%\\AnyDesk\\ad_svc.trace'] },
  'anydesk.trace-ui': { tool: 'anydesk', kind: 'file', read: 'lines', filter: ['Client-ID', 'Logged in from', 'Incoming session', 'local_file_transfer', 'Preparing files in'], paths: ['{profile}\\AppData\\Roaming\\AnyDesk\\ad.trace'] },
  // Holds a password hash and a private key: times only.
  'anydesk.conf-service': { tool: 'anydesk', kind: 'file', read: 'times', paths: ['%ProgramData%\\AnyDesk\\service.conf'] },

  'teamviewer.connections-incoming': { tool: 'teamviewer', kind: 'file', read: 'lines', paths: ['%ProgramFiles%\\TeamViewer\\Connections_incoming.txt', '%ProgramFiles(x86)%\\TeamViewer\\Connections_incoming.txt'] },
  'teamviewer.logfile': {
    tool: 'teamviewer', kind: 'file', read: 'lines',
    filter: ['CreatePassiveSession', 'AddParticipant', 'SessionTerminate', 'AuthenticationPasswordLogin_Passive', 'incoming remote control'],
    paths: ['%ProgramFiles%\\TeamViewer\\TeamViewer*_Logfile*.log', '%ProgramFiles(x86)%\\TeamViewer\\TeamViewer*_Logfile*.log', '{profile}\\AppData\\Roaming\\TeamViewer\\TeamViewer*_Logfile*.log'],
  },

  'ultraviewer.log-incoming': { tool: 'ultraviewer', kind: 'file', read: 'lines', paths: ['{profile}\\AppData\\Roaming\\UltraViewer\\Connection_IN_Log.txt'] },
  'ultraviewer.log-connection': { tool: 'ultraviewer', kind: 'file', read: 'lines', paths: ['%ProgramFiles(x86)%\\UltraViewer\\ConnectionLog.log', '%ProgramFiles%\\UltraViewer\\ConnectionLog.log'] },

  // Quick Assist leaves a WebView2 profile. It lives under Temp, so cleaners
  // remove it: its absence proves nothing. The helper's identity is not on the PC.
  'quick-assist.first-session': { tool: 'quick-assist', kind: 'file', read: 'times', meaning: 'file-created = first session ever joined', paths: ['{profile}\\AppData\\Local\\Temp\\QuickAssist\\EBWebView\\Default\\Secure Preferences'] },
  'quick-assist.last-session-start': { tool: 'quick-assist', kind: 'file', read: 'times', meaning: 'file-modified = start of the most recent session', paths: ['{profile}\\AppData\\Local\\Temp\\QuickAssist\\EBWebView\\Default\\Network Action Predictor'] },
  'quick-assist.last-session-end': { tool: 'quick-assist', kind: 'file', read: 'times', meaning: 'file-modified = end of the most recent session', paths: ['{profile}\\AppData\\Local\\Temp\\QuickAssist\\EBWebView\\Default\\Network\\DIPS'] },

  // host.json exists = this PC is set up for unattended access to someone's
  // Google account; file-created = when. It holds a private key: times only.
  'chrome-remote-desktop.host-json': { tool: 'chrome-remote-desktop', kind: 'file', read: 'times', paths: ['%ProgramData%\\Google\\Chrome Remote Desktop\\host.json'] },
  'chrome-remote-desktop.paired-clients': { tool: 'chrome-remote-desktop', kind: 'registry', read: 'count', paths: ['HKLM\\SOFTWARE\\Google\\Chrome Remote Desktop\\paired-clients\\clients', 'HKLM\\SOFTWARE\\WOW6432Node\\Google\\Chrome Remote Desktop\\paired-clients\\clients'] },
  'chrome-remote-desktop.events': { tool: 'chrome-remote-desktop', kind: 'event', read: 'events', paths: ['Application'], provider: 'chromoting' },

  // "Email:" lines give the email address recorded for the session (not proof of who the scammer is).
  'zoho-assist.log-temp': { tool: 'zoho-assist', kind: 'file', read: 'lines', filter: ['Email:'], paths: ['%ProgramData%\\ZohoMeeting\\log\\LogFileTemp.log'] },
  'zoho-assist.log-tray': { tool: 'zoho-assist', kind: 'file', read: 'lines', filter: ['Email:'], paths: ['%ProgramData%\\ZohoMeeting\\log\\LogFileTray.log'] },
  'zoho-assist.log-unattended': { tool: 'zoho-assist', kind: 'file', read: 'lines', filter: ['Email:'], paths: ['{profile}\\AppData\\Local\\ZohoMeeting\\log\\*.log'] },
});

// Why a file is in a `file` row. 'user-writable' covers every folder the
// search of new files looks in, the top of the system drive included.
const FILE_ORIGINS = deepFreeze(['process', 'service', 'autorun', 'uninstall', 'tool-folder', 'user-writable', 'typed-name']);
// File types the "new program files" check lists: everywhere it looks, and
// the extra ones it lists only in the places a person sees (Downloads, the
// desktop, the top of the profile and of the system drive).
const NEW_FILE_EXTENSIONS = deepFreeze(['.exe', '.msi']);
const NEW_FILE_EXTENSIONS_NEAR = deepFreeze(['.exe', '.msi', '.scr', '.com', '.bat', '.cmd']);


// ---------------------------------------------------------------------------
// 1b. Second stage: Windows settings, damage, accounts and network
// ---------------------------------------------------------------------------
//
// Two more READ-ONLY collectors (collect-settings.ps1, collect-accounts.ps1)
// stand behind the approved sample's groups "Security settings", "Damage and
// lock-in" and "Accounts and network". Same rules as the first three: facts
// only, no judgement, HKEY_USERS\<SID> and the chosen account's folder, never
// a hive loaded by us, never event message text.
//
// HOW SURE THE RESEARCH WAS. Every path, value name and event id below carries
// one of these marks (in a `sure` field, or in the comment beside it):
//   MS      Microsoft documents it, or the review's verifier confirmed it
//           against a Microsoft page.
//   WEB     confirmed from another page the research fetched.
//   OWN     the researchers' own knowledge; not confirmed against a source.
//   VERIFY  not confirmed, or sources disagree. Bench first.
//   NEW     not in the research at all: added when this contract was written,
//           from memory. Bench first.
// NOTHING here has run on Windows. Every mark below MS is owed a bench test.
const SURE_MARKS = deepFreeze(['MS', 'WEB', 'OWN', 'VERIFY', 'NEW']);

// SECRETS. A collector never prints a password, the auto-logon password, a
// saved browser password, a Wi-Fi key, a product key or a BitLocker recovery
// key or password. Where the existence of one matters it prints true or false.
// A setting marked `secret` is tested with GetValueNames(), never GetValue().

// --- Settings read straight from the registry ---------------------------------
// One table for every fact that is "one registry value". The collector carries
// the table unchanged (settingsTable(collectorId) is what a test compares) and
// prints exactly ONE ROW for every entry and every scope it has, whether the
// value is there or not. So a check built on this table is never 'empty', and
// judgement always sees either every setting or a failed check (CR-01).
//
//   check   the check the row belongs to.
//   scopes  'machine' = under HKEY_LOCAL_MACHINE; 'profile' = under
//           HKEY_USERS\<chosen SID>. An entry with both gives two rows.
//   key     the key under that root.         value  the value name ('' = the key's default value).
//   secret  true = presence only: the row's number and text are always null.
//   sure    one of SURE_MARKS.               note   what the value is, in a few words.
// What a value SHOULD be is judgement (it changes with the Windows version)
// and is not in this file. What a fix writes is in actions-schema.js.
const MACHINE = ['machine'];
const PROFILE_ONLY = ['profile'];
const BOTH_SCOPES = ['machine', 'profile'];
const K_POL_SYSTEM = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const K_POL_EXPLORER = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer';
const K_WINLOGON = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon';
const K_WU_UX = 'SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings';
const K_WU_POL = 'SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate';
const K_TS = 'SYSTEM\\CurrentControlSet\\Control\\Terminal Server';
const K_INET = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const st = (check, scopes, key, value, sure, note, secret) => ({ check, scopes, key, value, sure, note, secret: !!secret });

const SETTINGS = deepFreeze({
  // -- settings.update: Windows Update paused or switched off (web.md SEC-05, playbook SEC-09) --
  // The pause values hold a date as text (ISO 8601): judgement reads the date from the text.
  'update.pause-expiry': st('settings.update', MACHINE, K_WU_UX, 'PauseUpdatesExpiryTime', 'OWN', 'Updates are paused until this time'),
  'update.pause-start': st('settings.update', MACHINE, K_WU_UX, 'PauseUpdatesStartTime', 'NEW', 'When the pause began'),
  'update.pause-feature-start': st('settings.update', MACHINE, K_WU_UX, 'PauseFeatureUpdatesStartTime', 'OWN', 'When feature updates were paused'),
  'update.pause-feature-end': st('settings.update', MACHINE, K_WU_UX, 'PauseFeatureUpdatesEndTime', 'NEW', 'Feature updates are paused until this time'),
  'update.pause-quality-start': st('settings.update', MACHINE, K_WU_UX, 'PauseQualityUpdatesStartTime', 'OWN', 'When monthly updates were paused'),
  'update.pause-quality-end': st('settings.update', MACHINE, K_WU_UX, 'PauseQualityUpdatesEndTime', 'NEW', 'Monthly updates are paused until this time'),
  'update.policy-no-auto-update': st('settings.update', MACHINE, K_WU_POL + '\\AU', 'NoAutoUpdate', 'OWN', '1 = automatic updates switched off by a policy'),
  'update.policy-use-wu-server': st('settings.update', MACHINE, K_WU_POL + '\\AU', 'UseWUServer', 'MS', '1 = updates come from the server named below, not Microsoft'),
  'update.policy-wu-server': st('settings.update', MACHINE, K_WU_POL, 'WUServer', 'MS', 'A private update server'),
  'update.policy-wu-status-server': st('settings.update', MACHINE, K_WU_POL, 'WUStatusServer', 'MS', 'A private update status server'),
  'update.policy-disable-access': st('settings.update', MACHINE, K_WU_POL, 'DisableWindowsUpdateAccess', 'MS', '1 = Windows Update features blocked'),
  'update.policy-no-internet-locations': st('settings.update', MACHINE, K_WU_POL, 'DoNotConnectToWindowsUpdateInternetLocations', 'MS', '1 = never contact Microsoft for updates'),
  'update.policy-disable-ux-access': st('settings.update', MACHINE, K_WU_POL, 'SetDisableUXWUAccess', 'OWN', '1 = the Windows Update page is hidden'),

  // -- settings.remote: Remote Desktop and Remote Assistance (web.md REM-01, REM-02) --
  'rdp.deny-connections': st('settings.remote', MACHINE, K_TS, 'fDenyTSConnections', 'OWN', '0 = Remote Desktop is on'),
  'rdp.policy-deny-connections': st('settings.remote', MACHINE, 'SOFTWARE\\Policies\\Microsoft\\Windows NT\\Terminal Services', 'fDenyTSConnections', 'NEW', '0 = Remote Desktop switched on by a policy'),
  'rdp.port': st('settings.remote', MACHINE, K_TS + '\\WinStations\\RDP-Tcp', 'PortNumber', 'OWN', 'The Remote Desktop port (normally 3389)'),
  'rdp.network-level-auth': st('settings.remote', MACHINE, K_TS + '\\WinStations\\RDP-Tcp', 'UserAuthentication', 'OWN', '0 = sign-in is not checked before the session starts'),
  'rdp.service-dll': st('settings.remote', MACHINE, 'SYSTEM\\CurrentControlSet\\Services\\TermService\\Parameters', 'ServiceDll', 'OWN', 'Not termsrv.dll = a patched Remote Desktop (RDP Wrapper)'),
  'assist.allow-help': st('settings.remote', MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\Remote Assistance', 'fAllowToGetHelp', 'OWN', '1 = Remote Assistance invitations allowed'),
  'assist.allow-full-control': st('settings.remote', MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\Remote Assistance', 'fAllowFullControl', 'OWN', '1 = a helper may take control'),

  // -- settings.smartscreen (web.md SEC-04) --
  'smartscreen.explorer': st('settings.smartscreen', MACHINE, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer', 'SmartScreenEnabled', 'OWN', '"Off" = downloaded programs are not checked'),
  'smartscreen.policy': st('settings.smartscreen', MACHINE, 'SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'EnableSmartScreen', 'OWN', '0 = switched off by a policy'),
  'smartscreen.edge-policy': st('settings.smartscreen', BOTH_SCOPES, 'SOFTWARE\\Policies\\Microsoft\\Edge', 'SmartScreenEnabled', 'OWN', '0 = switched off in Edge by a policy'),
  'smartscreen.edge-user': st('settings.smartscreen', PROFILE_ONLY, 'SOFTWARE\\Microsoft\\Edge\\SmartScreenEnabled', '', 'VERIFY', '0 = switched off in Edge by the user'),

  // -- settings.uac: the "do you want to allow this app" prompt (web.md SEC-03, critic CR-09) --
  'uac.enable-lua': st('settings.uac', MACHINE, K_POL_SYSTEM, 'EnableLUA', 'MS', '0 = the prompt is switched off altogether'),
  'uac.consent-admin': st('settings.uac', MACHINE, K_POL_SYSTEM, 'ConsentPromptBehaviorAdmin', 'MS', 'How an administrator is asked (0 = never asked)'),
  'uac.consent-user': st('settings.uac', MACHINE, K_POL_SYSTEM, 'ConsentPromptBehaviorUser', 'MS', 'How a standard user is asked'),
  'uac.secure-desktop': st('settings.uac', MACHINE, K_POL_SYSTEM, 'PromptOnSecureDesktop', 'OWN', '0 = the prompt can be clicked by a remote tool'),
  'uac.remote-token-filter': st('settings.uac', MACHINE, K_POL_SYSTEM, 'LocalAccountTokenFilterPolicy', 'NEW', '1 = local administrators keep full rights over the network'),

  // -- settings.lockin: things switched off to stop the customer looking (playbook LCK-04, LCK-06) --
  // None of the policy values exists on a normal home PC. The key's time is weak:
  // Policies\Explorer normally exists and other things write to it.
  'lockin.task-manager': st('settings.lockin', BOTH_SCOPES, K_POL_SYSTEM, 'DisableTaskMgr', 'OWN', '1 = Task Manager switched off'),
  'lockin.registry-editor': st('settings.lockin', BOTH_SCOPES, K_POL_SYSTEM, 'DisableRegistryTools', 'OWN', '1 or 2 = Registry Editor switched off'),
  'lockin.lock-workstation': st('settings.lockin', BOTH_SCOPES, K_POL_SYSTEM, 'DisableLockWorkstation', 'MS', '1 = the PC cannot be locked'),
  'lockin.change-password': st('settings.lockin', BOTH_SCOPES, K_POL_SYSTEM, 'DisableChangePassword', 'MS', '1 = the password cannot be changed'),
  'lockin.fast-user-switching': st('settings.lockin', MACHINE, K_POL_SYSTEM, 'HideFastUserSwitching', 'OWN', '1 = "Switch user" hidden'),
  'lockin.display-settings': st('settings.lockin', BOTH_SCOPES, K_POL_SYSTEM, 'NoDispCPL', 'OWN', '1 = display settings switched off'),
  'lockin.forced-wallpaper': st('settings.lockin', PROFILE_ONLY, K_POL_SYSTEM, 'Wallpaper', 'OWN', 'A picture forced as the desktop background'),
  'lockin.command-prompt': st('settings.lockin', BOTH_SCOPES, 'SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'DisableCMD', 'OWN', '1 or 2 = Command Prompt switched off'),
  'lockin.run': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoRun', 'OWN', '1 = Run switched off'),
  'lockin.control-panel': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoControlPanel', 'OWN', '1 = Control Panel and Settings switched off'),
  'lockin.folder-options': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoFolderOptions', 'OWN', '1 = Folder Options switched off'),
  'lockin.desktop': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoDesktop', 'OWN', '1 = desktop icons hidden and right-click off'),
  'lockin.shut-down': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoClose', 'OWN', '1 = shut down and restart removed'),
  'lockin.log-off': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoLogoff', 'MS', '1 = sign out removed'),
  'lockin.start-menu-log-off': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'StartMenuLogOff', 'OWN', '1 = sign out removed from the Start menu'),
  'lockin.search': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoFind', 'OWN', '1 = search switched off'),
  'lockin.right-click': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoViewContextMenu', 'OWN', '1 = right-click menus switched off'),
  'lockin.taskbar-right-click': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoTrayContextMenu', 'OWN', '1 = taskbar right-click switched off'),
  'lockin.windows-key': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoWinKeys', 'OWN', '1 = Windows-key shortcuts switched off'),
  'lockin.hide-drives': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoDrives', 'OWN', 'Drives hidden from This PC'),
  'lockin.block-drives': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoViewOnDrive', 'OWN', 'Drives that cannot be opened'),
  'lockin.taskbar-settings': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoSetTaskbar', 'OWN', '1 = taskbar settings switched off'),
  'lockin.settings-folders': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'NoSetFolders', 'OWN', '1 = Settings removed from the Start menu'),
  'lockin.disallow-run': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'DisallowRun', 'OWN', '1 = the programs listed in settings.blockedtools may not start'),
  'lockin.restrict-run': st('settings.lockin', BOTH_SCOPES, K_POL_EXPLORER, 'RestrictRun', 'OWN', '1 = ONLY the programs listed in settings.blockedtools may start'),
  // Prank-level tricks (playbook LCK-06; the verifier found no source for any of the four). Report only:
  // a left-handed customer swaps the buttons on purpose and some PCs ship with a key map.
  'lockin.keyboard-remap': st('settings.lockin', MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\Keyboard Layout', 'Scancode Map', 'VERIFY', 'Keys remapped or switched off (binary)'),
  'lockin.swap-mouse': st('settings.lockin', PROFILE_ONLY, 'Control Panel\\Mouse', 'SwapMouseButtons', 'VERIFY', '"1" = mouse buttons swapped'),
  'lockin.hide-icons': st('settings.lockin', PROFILE_ONLY, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', 'HideIcons', 'VERIFY', '1 = desktop icons hidden'),
  'lockin.screensaver': st('settings.lockin', PROFILE_ONLY, 'Control Panel\\Desktop', 'SCRNSAVE.EXE', 'VERIFY', 'The screen saver: a program that starts by itself'),

  // -- settings.winlogon: what runs at sign-in, and messages shown before it (web.md SW-04, LCK-02; playbook LCK-07) --
  'winlogon.shell': st('settings.winlogon', MACHINE, K_WINLOGON, 'Shell', 'OWN', 'The program that is the desktop (normally explorer.exe)'),
  'winlogon.userinit': st('settings.winlogon', MACHINE, K_WINLOGON, 'Userinit', 'OWN', 'Runs at every sign-in (normally userinit.exe only)'),
  'winlogon.user-shell': st('settings.winlogon', PROFILE_ONLY, K_WINLOGON, 'Shell', 'OWN', 'A different desktop program for this account (absent normally)'),
  'winlogon.policy-shell': st('settings.winlogon', PROFILE_ONLY, K_POL_SYSTEM, 'Shell', 'OWN', 'A "custom user interface" policy for this account'),
  'winlogon.legal-caption': st('settings.winlogon', MACHINE, K_POL_SYSTEM, 'LegalNoticeCaption', 'OWN', 'Title of a message shown before sign-in'),
  'winlogon.legal-text': st('settings.winlogon', MACHINE, K_POL_SYSTEM, 'LegalNoticeText', 'OWN', 'Text of a message shown before sign-in'),
  'winlogon.legal-caption-old': st('settings.winlogon', MACHINE, K_WINLOGON, 'LegalNoticeCaption', 'NEW', 'The same message, in its older place'),
  'winlogon.legal-text-old': st('settings.winlogon', MACHINE, K_WINLOGON, 'LegalNoticeText', 'NEW', 'The same message, in its older place'),
  'winlogon.oem-phone': st('settings.winlogon', MACHINE, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\OEMInformation', 'SupportPhone', 'OWN', 'A "support" phone number shown in System'),
  'winlogon.oem-url': st('settings.winlogon', MACHINE, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\OEMInformation', 'SupportURL', 'OWN', 'A "support" web address shown in System'),
  'winlogon.oem-maker': st('settings.winlogon', MACHINE, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\OEMInformation', 'Manufacturer', 'OWN', 'The maker name shown in System'),

  // -- settings.recovery: the old start-up password, safe mode, System Restore (web.md ACC-07, SEC-07) --
  // Syskey was removed in Windows 10 1709. The research names no marker for it: this value is from memory.
  'recovery.syskey-mode': st('settings.recovery', MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\Lsa', 'SecureBoot', 'NEW', '1 = normal; 2 or 3 = an old-style start-up password or key disk'),
  'recovery.safe-mode-shell': st('settings.recovery', MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\SafeBoot', 'AlternateShell', 'NEW', 'The program for "safe mode with Command Prompt" (normally cmd.exe)'),
  'recovery.restore-policy-off': st('settings.recovery', MACHINE, 'SOFTWARE\\Policies\\Microsoft\\Windows NT\\SystemRestore', 'DisableSR', 'OWN', '1 = System Restore switched off by a policy'),
  'recovery.restore-policy-config-off': st('settings.recovery', MACHINE, 'SOFTWARE\\Policies\\Microsoft\\Windows NT\\SystemRestore', 'DisableConfig', 'NEW', '1 = System Restore settings locked'),
  'recovery.restore-interval': st('settings.recovery', MACHINE, 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore', 'RPSessionInterval', 'OWN', '0 = System Restore is off'),

  // -- accounts.autologon: signing in with no password asked (web.md ACC-05) --
  // The stored password is NEVER read: true or false only. A password kept by
  // Windows as a protected secret instead (the Sysinternals way) cannot be seen
  // without changing something, so it is left out and the check says so in a note.
  'autologon.enabled': st('accounts.autologon', MACHINE, K_WINLOGON, 'AutoAdminLogon', 'OWN', '"1" = Windows signs in by itself'),
  'autologon.user': st('accounts.autologon', MACHINE, K_WINLOGON, 'DefaultUserName', 'OWN', 'The account it signs in as'),
  'autologon.domain': st('accounts.autologon', MACHINE, K_WINLOGON, 'DefaultDomainName', 'OWN', 'That account\'s computer or domain name'),
  'autologon.count': st('accounts.autologon', MACHINE, K_WINLOGON, 'AutoLogonCount', 'OWN', 'How many more times it will happen'),
  'autologon.force': st('accounts.autologon', MACHINE, K_WINLOGON, 'ForceAutoLogon', 'NEW', '1 = signs straight back in after signing out'),
  'autologon.password': st('accounts.autologon', MACHINE, K_WINLOGON, 'DefaultPassword', 'OWN', 'A password stored in plain text for the automatic sign-in', true),

  // -- accounts.proxy: traffic sent through someone else's computer (web.md NET-01) --
  'proxy.enable': st('accounts.proxy', BOTH_SCOPES, K_INET, 'ProxyEnable', 'OWN', '1 = a proxy is in use'),
  'proxy.server': st('accounts.proxy', BOTH_SCOPES, K_INET, 'ProxyServer', 'OWN', 'The proxy address'),
  'proxy.auto-config': st('accounts.proxy', BOTH_SCOPES, K_INET, 'AutoConfigURL', 'OWN', 'A script that chooses the proxy'),
  'proxy.override': st('accounts.proxy', BOTH_SCOPES, K_INET, 'ProxyOverride', 'NEW', 'Addresses that skip the proxy'),
  'proxy.per-machine': st('accounts.proxy', MACHINE, 'SOFTWARE\\Policies\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', 'ProxySettingsPerUser', 'NEW', '0 = the machine-wide proxy applies to every account'),
  // WinHTTP: the proxy used by Windows itself and by services. Binary; the row gives
  // its bytes as hex and judgement decodes them (layout from memory: VERIFY).
  'proxy.winhttp': st('accounts.proxy', MACHINE, K_INET + '\\Connections', 'WinHttpSettings', 'VERIFY', 'The proxy used by Windows services (binary)'),
  'proxy.chrome-mode': st('accounts.proxy', BOTH_SCOPES, 'SOFTWARE\\Policies\\Google\\Chrome', 'ProxyMode', 'NEW', 'A proxy forced on Chrome by a policy'),
  'proxy.chrome-server': st('accounts.proxy', BOTH_SCOPES, 'SOFTWARE\\Policies\\Google\\Chrome', 'ProxyServer', 'NEW', 'That proxy\'s address'),
  'proxy.chrome-auto-config': st('accounts.proxy', BOTH_SCOPES, 'SOFTWARE\\Policies\\Google\\Chrome', 'ProxyPacUrl', 'NEW', 'A script that chooses Chrome\'s proxy'),
  'proxy.edge-mode': st('accounts.proxy', BOTH_SCOPES, 'SOFTWARE\\Policies\\Microsoft\\Edge', 'ProxyMode', 'NEW', 'A proxy forced on Edge by a policy'),
  'proxy.edge-server': st('accounts.proxy', BOTH_SCOPES, 'SOFTWARE\\Policies\\Microsoft\\Edge', 'ProxyServer', 'NEW', 'That proxy\'s address'),
  'proxy.edge-auto-config': st('accounts.proxy', BOTH_SCOPES, 'SOFTWARE\\Policies\\Microsoft\\Edge', 'ProxyPacUrl', 'NEW', 'A script that chooses Edge\'s proxy'),
});
const SETTING_IDS = deepFreeze(Object.keys(SETTINGS));
const SETTING_SCOPES = deepFreeze(['machine', 'profile']);
// How a registry value was stored. null in a row = the value is not there.
const SETTING_KINDS = deepFreeze(['dword', 'qword', 'string', 'expand-string', 'multi-string', 'binary', 'other']);
// Text longer than this is cut and the row says so (textCut). A fix refuses a cut value: it could not be put back.
const SETTING_TEXT_MAX_CHARS = 4096;
// For a binary value the row's text is the upper-case hex of at most this many
// bytes from the start, and its number is the whole length in bytes.
const SETTING_BINARY_MAX_BYTES = 512;

// --- Services whose start mode matters (playbook SEC-09; web.md REM-05) -------
// One row each, installed or not. What each start mode SHOULD be differs by
// Windows version and is judgement. The key's last-write time is NOT used:
// Defender's own updates rewrite it (verifier, PB-17). Dates come from System
// event 7040 "start type changed" [MS], matched on the event's service-name
// property, never its text [which property: VERIFY].
const WATCHED_SERVICES = deepFreeze({
  WinDefend: 'Microsoft Defender Antivirus',
  wscsvc: 'Security Center',
  SecurityHealthService: 'Windows Security',
  mpssvc: 'Windows Firewall',
  BFE: 'Base Filtering Engine (the firewall needs it)',
  wuauserv: 'Windows Update',
  UsoSvc: 'Update Orchestrator',
  WaaSMedicSvc: 'Windows Update repair',
  BITS: 'Background downloads (updates use it)',
  EventLog: 'Windows Event Log',
  VSS: 'Volume Shadow Copy (restore points)',
  Schedule: 'Task Scheduler',
  TermService: 'Remote Desktop',
  RemoteRegistry: 'Remote Registry',
  WinRM: 'Windows Remote Management',
  sshd: 'OpenSSH server',
});
const SERVICE_START_CHANGED_EVENT = 7040;

// --- Event ids. Always read from event Properties or XML, never .Message. ------
// Microsoft-Windows-Windows Defender/Operational [MS]: 5001 real-time protection
// off, 5004 its settings changed, 5007 a setting changed (old and new value:
// this is where an added exclusion gets its time), 5010 / 5012 scanning off,
// 5013 tamper protection blocked a change (someone tried).
const DEFENDER_EVENT_IDS = deepFreeze([5001, 5004, 5007, 5010, 5012, 5013]);
// Application log, provider "SecurityCenter", event 15: an antivirus reported
// itself as on [WEB; some products write it every five minutes; VERIFY on 24H2].
const SECURITY_CENTER_EVENT = 15;
// Microsoft-Windows-Kernel-PnP/Configuration 420: a device was deleted [WEB, from a
// manifest listing]. 400 and 410 fire at every USB plug-in and are not read.
const DEVICE_DELETED_EVENT = 420;
// Security log, Audit User Account Management (on by default on a home PC [MS]):
// 4720 created, 4722 enabled, 4723 own password changed, 4724 password reset by
// someone else, 4725 disabled, 4726 deleted, 4738 changed, 4781 renamed.
// Audit Security Group Management (may NOT be on by default: VERIFY, and see
// accounts.audit): 4732 added to a local group, 4733 removed from one.
const ACCOUNT_EVENT_IDS = deepFreeze([4720, 4722, 4723, 4724, 4725, 4726, 4738, 4781, 4732, 4733]);
// Security log [MS]: 4624 signed in, 4625 failed, 4648 signed in with typed
// credentials. Kept logon types: 2 at the PC, 3 over the network, 7 unlock,
// 10 Remote Desktop, 11 cached. Service and system accounts are left out by
// SID (S-1-5-18, -19, -20, S-1-5-90-*, S-1-5-96-*), never by name.
// Most scam tools drive the screen and create NONE of these (web.md key
// finding 2): this check is "sign-ins to Windows", never "remote sessions".
const SIGNIN_EVENT_IDS = deepFreeze([4624, 4625, 4648]);
const SIGNIN_LOGON_TYPES = deepFreeze([2, 3, 7, 10, 11]);
// Remote Desktop's own logs (web.md LOG-02) [OWN]:
//   rcm      Microsoft-Windows-TerminalServices-RemoteConnectionManager/Operational 1149
//   lsm      Microsoft-Windows-TerminalServices-LocalSessionManager/Operational 21, 24, 25
//            (only where the source address is not the PC itself)
//   rdpcore  Microsoft-Windows-RemoteDesktopServices-RdpCoreTS/Operational 131
const REMOTE_SIGNIN_EVENTS = deepFreeze({ rcm: [1149], lsm: [21, 24, 25], rdpcore: [131] });
// Security 1102 (the Security log was cleared) and System 104 (a named log was cleared) [OWN].
const LOG_CLEARED_EVENTS = deepFreeze({ security: 1102, system: 104 });

// Local groups read by SID, never by name (names are translated).
const WATCHED_GROUPS = deepFreeze({
  'S-1-5-32-544': 'Administrators',
  'S-1-5-32-555': 'Remote Desktop Users',
  'S-1-5-32-580': 'Remote Management Users',
});

// Audit settings that decide whether the events above are written at all, by the
// GUID `auditpol /get /category:* /r` prints (the names are translated; the
// GUIDs and the numeric "Setting Value" column are not). GUIDs from memory: VERIFY.
const AUDIT_SUBCATEGORIES = deepFreeze({
  '{0CCE9215-69AE-11D9-BED3-505054503030}': 'Logon',
  '{0CCE921C-69AE-11D9-BED3-505054503030}': 'Other Logon/Logoff Events',
  '{0CCE9235-69AE-11D9-BED3-505054503030}': 'User Account Management',
  '{0CCE9237-69AE-11D9-BED3-505054503030}': 'Security Group Management',
  '{0CCE922B-69AE-11D9-BED3-505054503030}': 'Process Creation',
  '{0CCE922F-69AE-11D9-BED3-505054503030}': 'Audit Policy Change',
});

// Browsers whose extensions are listed, with their data folder under the chosen
// account's folder and the policy key that forces extensions in (web.md BRW-01).
// The collector walks every browser profile folder that has an Extensions folder.
const EXTENSION_BROWSERS = deepFreeze({
  chrome: { userData: 'AppData\\Local\\Google\\Chrome\\User Data', forcelistKey: 'SOFTWARE\\Policies\\Google\\Chrome\\ExtensionInstallForcelist', sure: 'OWN' },
  edge: { userData: 'AppData\\Local\\Microsoft\\Edge\\User Data', forcelistKey: 'SOFTWARE\\Policies\\Microsoft\\Edge\\ExtensionInstallForcelist', sure: 'OWN' },
});
const HOSTS_LINE_MAX_CHARS = 1000;
const EXTENSION_PERMISSIONS_MAX = 200;

// --- Row fields --------------------------------------------------------------
// Field types: 'string' (not empty), 'string?' (string or null), 'number',
// 'number?', 'boolean', 'boolean?', 'string[]', { oneOf, nullable },
// { listOf } (array of allowed strings), 'dates' (DateEntry[]; may be empty).
// A row must have exactly the fields of its shape: no more, no fewer.
// dateSources  the DATE_SOURCES its dates may carry (null = the shape has no dates).
// moments      the MOMENT_SOURCES its dates may also carry (most shapes: none).

const oneOf = (list, nullable) => ({ oneOf: list, nullable: !!nullable });

// Version-information strings and signature of one file. Version strings are
// free text anyone can fake: only the signature (Status 'Valid') is identity.
const FILE_FACTS = {
  company: 'string?',           // VersionInfo CompanyName
  product: 'string?',           // VersionInfo ProductName
  description: 'string?',       // VersionInfo FileDescription
  originalFilename: 'string?',  // VersionInfo OriginalFilename
  fileVersion: 'string?',
  sigStatus: oneOf(SIG_STATUSES),
  signerName: 'string?',        // SignerCertificate.GetNameInfo('SimpleName', $false), unchanged
  signerSubject: 'string?',     // SignerCertificate.Subject, unchanged
  isOsBinary: 'boolean?',       // Get-AuthenticodeSignature IsOSBinary
};

const ROWS = deepFreeze({
  // quick.online: one row per connected network. Windows' own verdict (no traffic is sent to find out).
  network: {
    fields: {
      interfaceAlias: 'string',
      media: oneOf(['wired', 'wifi', 'other']),
      connectivity: oneOf(['internet', 'local', 'none']),
    },
    dateSources: null,
  },

  // quick.processes: every running process that has a name (not only remote tools: matching is done later).
  process: {
    fields: Object.assign({
      pid: 'number',
      name: 'string',          // image name, e.g. "Supremo.exe"
      path: 'string?',         // full path; null when Windows will not give it
      sessionId: 'number?',    // 0 = services; 1 and up = someone's desktop
      ownerSid: 'string?',     // owner by SID, never by name
    }, FILE_FACTS, { dates: 'dates' }),
    dateSources: ['process-start'],
  },

  // quick.services: services running now. File facts are on the process row with the same pid.
  liveService: {
    fields: {
      name: 'string',
      displayName: 'string?',
      pid: 'number',
      startMode: oneOf(['boot', 'system', 'auto', 'manual', 'disabled'], true),
      account: 'string?',      // StartName as Windows gives it; for display, never for matching
      exePath: 'string?',      // resolved program (the ServiceDll for a svchost service)
    },
    dateSources: null,
  },

  // remote.uninstall, newprog.uninstall: one row per uninstall key that has a DisplayName.
  uninstall: {
    fields: {
      hive: oneOf(['HKLM64', 'HKLM32', 'HKU']),   // HKU = HKEY_USERS\<chosen SID>
      keyName: 'string',
      displayName: 'string',
      publisher: 'string?',
      displayVersion: 'string?',
      installLocation: 'string?',
      uninstallString: 'string?',
      systemComponent: 'boolean',
      dates: 'dates',
    },
    dateSources: ['uninstall-installdate', 'reg-key-lastwrite', 'folder-created'],
  },

  // remote.services, newprog.services: Win32 services from the Services key (not drivers).
  service: {
    fields: {
      name: 'string',
      displayName: 'string?',
      state: oneOf(['running', 'stopped', 'other'], true),
      startMode: oneOf(['boot', 'system', 'auto', 'manual', 'disabled'], true),
      account: 'string?',
      imagePath: 'string?',    // raw ImagePath (can carry a relay host or deployment key: evidence)
      exePath: 'string?',      // resolved program (the ServiceDll for a svchost service)
      exeExists: 'boolean?',   // false = leftover of something removed; still evidence
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite', 'service-7045', 'file-created'],
  },

  // remote.autoruns: things that start by themselves and point at a program.
  autorun: {
    fields: {
      kind: oneOf(['run-key', 'runonce-key', 'startup-folder', 'scheduled-task']),
      scope: oneOf(['machine', 'profile']),
      location: 'string',      // registry key, shortcut path or task path
      name: 'string',          // value name, shortcut name or task name
      command: 'string?',      // raw command line
      exePath: 'string?',
      exeExists: 'boolean?',
      enabled: 'boolean?',
      dates: 'dates',          // the shortcut or task file's own times, where there is one
    },
    dateSources: ['file-created', 'file-modified', 'reg-key-lastwrite'],
  },

  // remote.files, newprog.files: facts about one program file. A file that is
  // referenced but gone still gets a row (exists false, facts null).
  file: {
    fields: Object.assign({
      path: 'string',
      origins: { listOf: FILE_ORIGINS },
      exists: 'boolean',
      cloudOnly: 'boolean',    // OneDrive placeholder: content not read, so sigStatus is NotChecked
      sizeBytes: 'number?',
    }, FILE_FACTS, {
      zoneText: 'string?',     // Zone.Identifier stream as written (ZoneId, HostUrl, ReferrerUrl), capped
      dates: 'dates',
    }),
    dateSources: ['file-created', 'file-modified'],
  },

  // remote.prefetch (all .pf files), newprog.prefetch (.pf created since the chosen date).
  prefetch: {
    fields: {
      pfName: 'string',        // "SUPREMO.EXE-1A2B3C4D.pf"
      exeName: 'string',       // "SUPREMO.EXE": upper case, cut by Windows at 29 characters
      hash: 'string',          // "1A2B3C4D": differs per folder the program ran from
      nameCut: 'boolean',      // exeName is 29 characters long: compare by prefix
      dates: 'dates',
    },
    dateSources: ['prefetch-created', 'prefetch-modified'],
  },

  // remote.toollogs: one row per artefact found (a log file, a registry value, an event).
  toollog: {
    fields: {
      artefact: oneOf(Object.keys(TOOLLOG_ARTEFACTS)),   // which tool and what kind follow from this
      scope: oneOf(['machine', 'profile']),             // profile = under the chosen profile folder or HKEY_USERS\\<SID>
      path: 'string',          // the file, registry key or log it came from
      sizeBytes: 'number?',
      contentRead: 'boolean',  // false = times only (key material) or unreadable
      lines: 'string[]',       // raw lines, or an event's Properties as strings; [] when not read
      linesCut: 'boolean',     // more lines existed than TOOLLOG_MAX_LINES
      value: 'string?',        // registry value or count, as text
      eventId: 'number?',
      dates: 'dates',
    },
    dateSources: ['file-created', 'file-modified', 'reg-key-lastwrite', 'event-time'],
  },

  // remote.syncro: which Syncro account an agent on this PC reports to.
  // "Is Syncro" is not "is ours": main compares shopSubdomain with the shop's
  // saved one. A key with no service is a leftover, not a live agent.
  syncro: {
    fields: {
      regView: oneOf(['HKLM32', 'HKLM64', 'none']),   // 'none' = services or folders but no key
      keyPath: 'string?',
      shopSubdomain: 'string?',  // MAIN ONLY. Value of shop_subdomain as found on this PC.
      hasUuid: 'boolean',
      serviceNames: 'string[]',  // which of Syncro, SyncroOvermind, SyncroLive exist
      serviceRunning: 'boolean?', // null = Windows would not say (the check is then 'failed' too)
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite', 'folder-created'],
  },

  // newprog.pca: Windows 11 22H2+ text files under C:\Windows\appcompat\pca.
  pca: {
    fields: {
      file: oneOf(['PcaAppLaunchDic', 'PcaGeneralDb0', 'PcaGeneralDb1']),
      path: 'string',          // as written (GeneralDb: lower case, no drive letter, user name masked)
      recordType: 'number?',   // GeneralDb only
      product: 'string?',
      company: 'string?',
      fileVersion: 'string?',
      programId: 'string?',
      dates: 'dates',
    },
    dateSources: ['pca-last-launch', 'pca-record'],
  },

  // newprog.firewall: rules that name a program outside Windows and WindowsApps.
  // Rules carry no creation time; a date is only there when a rule-added event was found.
  firewall: {
    fields: {
      ruleId: 'string',        // registry value name
      name: 'string?',
      action: oneOf(['allow', 'block'], true),
      direction: oneOf(['in', 'out'], true),
      active: 'boolean?',
      appPath: 'string',       // App= with environment variables expanded
      appExists: 'boolean?',   // false = the program has gone; its name and path are still evidence
      queryUser: 'boolean',    // made by the "allow this app?" prompt
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // ===== Second stage: collect-settings.ps1 =====================================

  // settings.windows: exactly one row. Facts only (CR-05): whether this Windows
  // still gets security fixes is worked out in Node from a dated table.
  // HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion: ProductName, EditionID,
  // DisplayVersion, CurrentBuildNumber, UBR, InstallationType [MS].
  // ProductName still says "Windows 10" on Windows 11: go by build (22000 and up = 11).
  windows: {
    fields: {
      productName: 'string?',
      editionId: 'string?',          // "Core" = Home, "Professional", "CoreSingleLanguage" ...
      displayVersion: 'string?',     // "25H2"
      build: 'number',               // CurrentBuildNumber
      updateRevision: 'number?',     // UBR
      installationType: 'string?',   // "Client"
      // S mode (CR-07): HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy, SkuPolicyRequired = 1 [OWN; VERIFY].
      // null = the value is not there or could not be read (which is NOT "not in S mode": say "not known").
      sMode: 'boolean?',
      // Smart App Control (CR-07): same key, VerifiedAndReputablePolicyState 0 off, 1 enforce, 2 evaluation [MS; Windows 11 only].
      smartAppControl: oneOf(['off', 'enforce', 'evaluation'], true),
      // Windows 10 extended updates hint (CR-05): HKU\<SID>\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Windows\ConsumerESU,
      // ESUEligibility [WEB, community answers that disagree on the meaning; VERIFY]. A hint only: the patch level is the fact.
      esuEligibility: 'number?',
      dates: 'dates',                // last-write of the CI\Policy key: "S mode or Smart App Control changed on or after" at best [VERIFY]
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // settings.defender: exactly one row. Get-MpComputerStatus and Get-MpPreference [MS],
  // plus three policy values. statusRead false = Defender would not answer (it is
  // removed, broken, or another antivirus has taken over): every status field is
  // then null and judgement must say "could not read", never "off" and never "fine".
  defender: {
    fields: {
      statusRead: 'boolean',
      serviceEnabled: 'boolean?',            // AMServiceEnabled
      antivirusEnabled: 'boolean?',          // AntivirusEnabled
      realTimeProtection: 'boolean?',        // RealTimeProtectionEnabled
      behaviourMonitor: 'boolean?',          // BehaviorMonitorEnabled
      downloadScanning: 'boolean?',          // IoavProtectionEnabled
      tamperProtection: 'boolean?',          // IsTamperProtected. Can be read, cannot be set from PowerShell [MS].
      runningMode: 'string?',                // AMRunningMode: "Normal", "Passive Mode" (another antivirus is in charge) ...
      signatureAgeDays: 'number?',           // AntivirusSignatureAge
      prefRealTimeOff: 'boolean?',           // Get-MpPreference DisableRealtimeMonitoring
      prefUnwantedAppBlocking: 'number?',    // Get-MpPreference PUAProtection (0 off, 1 on, 2 audit)
      // HKLM\SOFTWARE\Policies\Microsoft\Windows Defender [OWN]: raw numbers, null = not set.
      policyDisableAntiSpyware: 'number?',   // DisableAntiSpyware
      policyRealTimeOff: 'number?',          // Real-Time Protection\DisableRealtimeMonitoring
      policyHideExclusions: 'number?',       // HideExclusionsFromLocalAdmins [MS]: see settings.exclusions
    },
    dateSources: null,
  },

  // settings.defenderevents: Defender's own record of settings being changed since the chosen date.
  // For 5007 the old and new value are the event's own data fields (EventData "Old Value" /
  // "New Value" [MS for the event; the field names VERIFY]); they hold a registry path, so an
  // exclusion shows as "...\Exclusions\Paths\C:\Users\..." and gets a real time.
  defenderEvent: {
    fields: {
      eventId: oneOf(DEFENDER_EVENT_IDS),
      oldValue: 'string?',
      newValue: 'string?',
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // settings.exclusions: what Defender has been told to ignore. Read from Get-MpPreference
  // (ExclusionPath, ExclusionProcess, ExclusionExtension, ExclusionIpAddress [MS]) and from the
  // policy key HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions\{Paths,Processes,
  // Extensions,IpAddresses} [OWN]. The date is the last-write of the registry key of that KIND
  // (HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\Paths and so on): it says some
  // exclusion of that kind changed at or after then, not which. A firm time comes from a 5007 event.
  // HIDDEN LISTS: with HideExclusionsFromLocalAdmins on, Windows hides the list from Get-MpPreference
  // and from the registry even for an administrator [MS]. The exclusions still apply. The check is
  // then 'failed' with 'hidden-by-policy', never 'empty'.
  defenderExclusion: {
    fields: {
      kind: oneOf(['path', 'process', 'extension', 'ip']),
      source: oneOf(['preference', 'policy']),
      value: 'string',
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // settings.antivirus: products registered with Windows Security Center
  // (root\SecurityCenter2, AntiVirusProduct [OWN]). Facts only: the shop's own
  // antivirus is Emsisoft, and judgement decides what a missing one means.
  securityProduct: {
    fields: {
      displayName: 'string',
      instanceGuid: 'string?',
      productState: 'number?',       // raw; judgement decodes "on" and "up to date" from its bytes [OWN; VERIFY]
      productExe: 'string?',         // pathToSignedProductExe
      reportingExe: 'string?',       // pathToSignedReportingExe
    },
    dateSources: null,
  },

  // settings.antivirushistory: one row per antivirus NAME ever seen in Security Center event 15,
  // with how many events and the first and last of them (dates holds one or two 'event-time'
  // entries: the earliest and the latest). A name here that is not in settings.antivirus now
  // was removed (playbook SEC-08).
  securityProductHistory: {
    fields: {
      productName: 'string',
      events: 'number',
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // settings.firewall: exactly three rows. Get-NetFirewallProfile [MS]; the date is the last-write of
  // HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\<DomainProfile|StandardProfile|PublicProfile> [OWN].
  firewallProfile: {
    fields: {
      profile: oneOf(['domain', 'private', 'public']),
      enabled: 'boolean?',
      inbound: oneOf(['block', 'allow', 'not-configured'], true),    // DefaultInboundAction
      outbound: oneOf(['block', 'allow', 'not-configured'], true),   // DefaultOutboundAction
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // settings.services: one row for every name in WATCHED_SERVICES.
  serviceState: {
    fields: {
      name: oneOf(Object.keys(WATCHED_SERVICES)),
      installed: 'boolean',          // false = no such service on this PC (sshd normally)
      state: oneOf(['running', 'stopped', 'other'], true),
      startMode: oneOf(['boot', 'system', 'auto', 'manual', 'disabled'], true),
      delayedStart: 'boolean?',
      dates: 'dates',                // 7040 "start type changed" events for this service
    },
    dateSources: ['event-time'],
  },

  // settings.update, settings.remote, settings.smartscreen, settings.uac, settings.lockin,
  // settings.winlogon, settings.recovery, accounts.autologon, accounts.proxy:
  // one row for every SETTINGS entry of the check and every scope it has.
  setting: {
    fields: {
      settingId: oneOf(SETTING_IDS),
      scope: oneOf(SETTING_SCOPES),
      present: 'boolean',            // the value exists
      valueKind: oneOf(SETTING_KINDS, true),   // null when not present
      number: 'number?',             // dword / qword value; for binary, the length in bytes; null for a secret
      text: 'string?',               // string kinds as stored (multi-string joined with "\n"); binary as hex; null for a secret
      textCut: 'boolean',            // the text was longer than SETTING_TEXT_MAX_CHARS (or the binary than SETTING_BINARY_MAX_BYTES)
      dates: 'dates',                // last-write of the key the value sits in (weak: something in the key changed)
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // settings.blockedtools: things that stop a named program starting, or start another in its place (playbook LCK-05).
  //   ifeo-debugger        HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\<exe>\Debugger,
  //                        every subkey, 64-bit and WOW6432Node [OWN]. Process Explorer and Notepad++ set these on purpose.
  //   silent-exit-monitor  ...\SilentProcessExit\<exe>\MonitorProcess [MS]: starts a program when another exits (persistence).
  //   disallow-run / restrict-run   the list under ...\Policies\Explorer\DisallowRun or \RestrictRun, machine and chosen account.
  blockedTool: {
    fields: {
      kind: oneOf(['ifeo-debugger', 'silent-exit-monitor', 'disallow-run', 'restrict-run']),
      scope: oneOf(SETTING_SCOPES),
      location: 'string',            // the registry key
      target: 'string',              // the program it applies to: the subkey name, or the list entry's text
      command: 'string?',            // the Debugger or MonitorProcess command; null for a list entry
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // settings.boot: exactly one row, read WITHOUT changing anything: `bcdedit /enum {current}`
  // (read-only; element names such as "safeboot" are believed not to be translated [NEW; VERIFY on a
  // non-English Windows]) and %SystemRoot%\System32\Recovery\ReAgent.xml [NEW; VERIFY].
  // null = not set, or could not be told.
  boot: {
    fields: {
      safeBoot: 'string?',           // "Minimal", "Network": the PC is set to start in safe mode every time
      safeBootAlternateShell: 'boolean?',
      recoveryEnabled: 'boolean?',   // recoveryenabled: false = automatic repair switched off
      bootStatusPolicy: 'string?',   // "IgnoreAllFailures" = start-up failures are hidden
      testSigning: 'boolean?',
      integrityChecksOff: 'boolean?',   // nointegritychecks
      recoveryEnvironment: 'boolean?',  // Windows RE installed and switched on, from ReAgent.xml
    },
    dateSources: null,
  },

  // settings.safeboot: every entry under HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\Minimal and \Network [OWN].
  // A remote tool that adds its service here still runs in safe mode. Judgement holds the baseline.
  safeBootEntry: {
    fields: {
      mode: oneOf(['minimal', 'network']),
      name: 'string',                // the subkey: a service, driver or device class
      kind: 'string?',               // the key's default value: "Service", "Driver", "Driver Group" ...
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // settings.encryption: one row per volume from Get-BitLockerVolume (web.md LCK-01 [OWN]). A scammer
  // can switch drive encryption on with a password only they hold. Protector TYPE names only
  // ("Tpm", "RecoveryPassword", "Password", "ExternalKey" ...): the recovery password, key file
  // and key ids are secrets and never leave PowerShell.
  encryption: {
    fields: {
      mountPoint: 'string',
      volumeType: 'string?',         // "OperatingSystem", "Data"
      volumeStatus: 'string?',       // "FullyEncrypted", "FullyDecrypted", "EncryptionInProgress" ...
      protectionOn: 'boolean?',
      locked: 'boolean?',
      encryptedPercent: 'number?',
      protectorTypes: 'string[]',
    },
    dateSources: null,
  },

  // settings.devices: hardware switched off or removed (playbook DMG-02).
  //   disabled  Get-PnpDevice -PresentOnly with problem code 22, and network adapters that are disabled [OWN]. No date.
  //   deleted   Kernel-PnP/Configuration event 420 since the chosen date [WEB]. An uninstalled device comes
  //             back at the next restart, so only the event shows it.
  device: {
    fields: {
      kind: oneOf(['disabled', 'deleted']),
      instanceId: 'string',
      name: 'string?',
      deviceClass: 'string?',        // "Net", "Keyboard", "Mouse", "Display", "MEDIA" ...
      problemCode: 'number?',
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // settings.recyclebin: what the chosen account's Recycle Bin shows as deleted since the chosen date:
  // <drive>:\$Recycle.Bin\<SID>\$I* on every fixed drive (playbook DMG-01). Layout [WEB, several
  // forensics write-ups, no Microsoft document; VERIFY on 24H2]: 8 bytes version (1 or 2), 8 bytes
  // size, 8 bytes deletion time (FILETIME, UTC), then the original path (version 2: a 4-byte length
  // then UTF-16). Names of the customer's own files: shown to the technician, never logged or synced.
  // Shift+Delete, "del", files too big for the bin and cloud-only OneDrive files leave nothing here.
  recycled: {
    fields: {
      drive: 'string',               // "C:"
      recordName: 'string',          // "$IA1B2C3.docx"
      originalPath: 'string',
      sizeBytes: 'number?',
      isFolder: 'boolean?',          // the matching $R item is a folder (one row for the whole folder)
      contentThere: 'boolean?',      // the matching $R item still exists, so it can be restored
      dates: 'dates',                // 'recycle-deleted' from inside the record; 'file-created' of the $I file as a second witness
    },
    dateSources: ['file-created'],
    moments: ['recycle-deleted'],
  },

  // ===== Second stage: collect-accounts.ps1 =====================================

  // accounts.local: every local account (Get-LocalUser, matched by SID [OWN]) and every account
  // folder Windows knows of (ProfileList), joined by SID. accountExists false = a folder whose
  // account has gone (deleted: playbook DMG-03). No password is ever read.
  account: {
    fields: {
      sid: 'string',
      name: 'string?',               // null when the account has gone
      accountExists: 'boolean',
      enabled: 'boolean?',
      source: oneOf(['local', 'microsoft', 'entra', 'other'], true),   // PrincipalSource
      passwordRequired: 'boolean?',
      // HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList\<name> = 0 [OWN]
      hiddenFromSignIn: 'boolean',
      hasProfile: 'boolean',         // a ProfileList\<SID> key exists
      profilePath: 'string?',        // ProfileImagePath
      isChosen: 'boolean',           // the account this scan is about
      isRunningAs: 'boolean',        // the account this scan is running as
      // 'password-set' (PasswordLastSet), 'account-last-logon' (LastLogon); arrival: last-write of the
      // ProfileList key and the creation time of the account's folder. Get-LocalUser has no created date.
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite', 'folder-created'],
    moments: ['password-set', 'account-last-logon'],
  },

  // accounts.groups: members of the groups in WATCHED_GROUPS, group and member both by SID.
  // resolved false = a SID with no account behind it (Get-LocalGroupMember is believed to
  // throw on one in 5.1 [VERIFY]: read the group another way then).
  groupMember: {
    fields: {
      groupSid: oneOf(Object.keys(WATCHED_GROUPS)),
      memberSid: 'string',
      memberName: 'string?',         // for display only
      memberKind: oneOf(['user', 'group', 'other'], true),
      resolved: 'boolean',
    },
    dateSources: null,
  },

  // accounts.audit: one row for every GUID in AUDIT_SUBCATEGORIES, from `auditpol /get /category:* /r`
  // (read-only). settingValue: 0 nothing logged, 1 success, 2 failure, 3 both [NEW; VERIFY].
  auditSetting: {
    fields: {
      subcategory: oneOf(Object.keys(AUDIT_SUBCATEGORIES)),
      settingValue: 'number',
    },
    dateSources: null,
  },

  // accounts.events: account changes since the chosen date (ACCOUNT_EVENT_IDS), from event Properties / XML.
  accountEvent: {
    fields: {
      eventId: oneOf(ACCOUNT_EVENT_IDS),
      targetSid: 'string?',          // the account changed
      targetName: 'string?',
      subjectSid: 'string?',         // who did it
      subjectName: 'string?',
      groupSid: 'string?',           // 4732 / 4733: the group
      memberSid: 'string?',          // 4732 / 4733: who was added or removed
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // accounts.signins: sign-ins to Windows since the chosen date (SIGNIN_EVENT_IDS, SIGNIN_LOGON_TYPES).
  // processName and elevated are there for CR-09: a 4624 from consent.exe with a full token is an
  // administrator prompt being approved [WEB, one community script; VERIFY on 10 and 11]. This scan's
  // own approval is in there too: judgement leaves out everything from the job's start.
  signIn: {
    fields: {
      eventId: oneOf(SIGNIN_EVENT_IDS),
      logonType: 'number?',
      targetSid: 'string?',
      targetName: 'string?',
      address: 'string?',            // IpAddress
      workstation: 'string?',        // WorkstationName
      processName: 'string?',        // ProcessName
      elevated: 'boolean?',          // ElevatedToken
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // accounts.remotesignins: Remote Desktop's own logs since the chosen date (REMOTE_SIGNIN_EVENTS).
  remoteSignIn: {
    fields: {
      log: oneOf(Object.keys(REMOTE_SIGNIN_EVENTS)),
      eventId: 'number',
      user: 'string?',
      address: 'string?',
      sessionId: 'number?',
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // accounts.logscleared: every log-cleared event still on the PC, whatever its date (LOG_CLEARED_EVENTS).
  logCleared: {
    fields: {
      log: oneOf(Object.keys(LOG_CLEARED_EVENTS)),
      eventId: 'number',
      clearedLog: 'string?',         // System 104: which log
      subjectSid: 'string?',
      subjectName: 'string?',
      dates: 'dates',
    },
    dateSources: ['event-time'],
  },

  // accounts.hosts: the lines of the hosts file that do something (not blank, not a comment).
  // The file is the one HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\DataBasePath
  // points at [OWN]; defaultPath false = that value was changed, which is itself a finding.
  hostsLine: {
    fields: {
      path: 'string',                // the file that was read
      defaultPath: 'boolean',
      lineNumber: 'number',          // 1-based
      address: 'string',
      names: 'string[]',
      raw: 'string',                 // the line as written, at most HOSTS_LINE_MAX_CHARS
      dates: 'dates',                // the hosts FILE's times (the same on every row)
    },
    dateSources: ['file-created', 'file-modified'],
  },

  // accounts.dns: name servers per network interface, from
  // HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\{GUID} (NameServer = set by
  // hand, DhcpNameServer = from the router) and the Tcpip6 twin [OWN]. Only interfaces that have one.
  dnsServer: {
    fields: {
      interfaceGuid: 'string',
      interfaceAlias: 'string?',
      family: oneOf(['ipv4', 'ipv6']),
      staticServers: 'string[]',     // set by hand
      dhcpServers: 'string[]',       // handed out by the router
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // accounts.portproxy: Windows forwarding a port to somewhere else:
  // HKLM\SYSTEM\CurrentControlSet\Services\PortProxy\<kind>\tcp [OWN; value layout VERIFY].
  portProxy: {
    fields: {
      kind: oneOf(['v4tov4', 'v4tov6', 'v6tov4', 'v6tov6']),
      listen: 'string',              // the value name, "address/port"
      connect: 'string',             // the value data, "address/port"
      dates: 'dates',
    },
    dateSources: ['reg-key-lastwrite'],
  },

  // accounts.extensions: Chrome and Edge extensions in the chosen account (EXTENSION_BROWSERS):
  // <User Data>\<browser profile>\Extensions\<id>\<version>\manifest.json. name is the manifest's
  // name, with a "__MSG_x__" name looked up in the extension's own _locales where it can be.
  // installLocation comes from the profile's Secure Preferences / Preferences: 1 from the store,
  // 4 unpacked, 7 forced by policy, 8 from a command line [WEB, Chromium source]. Those files can be
  // megabytes and PowerShell 5.1's JSON reader has a size limit [VERIFY]: null = could not be read.
  browserExtension: {
    fields: {
      browser: oneOf(Object.keys(EXTENSION_BROWSERS)),
      browserProfile: 'string',      // the folder name: "Default", "Profile 1"
      extensionId: 'string',
      name: 'string?',
      version: 'string?',
      manifestVersion: 'number?',
      permissions: 'string[]',       // permissions and host permissions, at most EXTENSION_PERMISSIONS_MAX
      forcedByPolicy: 'boolean',     // the id is in a force-install policy list, machine or chosen account
      installLocation: 'number?',
      outsidePath: 'string?',        // an unpacked extension loaded from a folder outside the browser's own
      enabled: 'boolean?',
      dates: 'dates',                // the id folder's creation, the manifest's last write, and 'extension-installed'
    },
    dateSources: ['folder-created', 'file-modified'],
    moments: ['extension-installed'],
  },
});

// Fields that never leave the main process: not to the renderer, not to a log,
// not to Syncro. Keyed by row shape.
const MAIN_ONLY_FIELDS = deepFreeze({ syncro: ['shopSubdomain'] });

// The fields that tell one row of a shape from another within one check.
// [] = the check has one row at most. null = rows of this shape have no
// identity (event lists and the like), so nothing can point at one of them and
// no fix action applies to them. A fix names its rows as { checkId, rowKey }
// with rowKey() below; a key that matches more than one row is refused there.
// The contract only REFUSES repeated keys where the collector prints a fixed
// set (setting, firewallProfile, serviceState, auditSetting).
const ROW_KEYS = deepFreeze({
  network: ['interfaceAlias'],
  process: ['pid'],
  liveService: ['name'],
  uninstall: ['hive', 'keyName'],
  service: ['name'],
  autorun: ['kind', 'scope', 'location', 'name'],
  file: ['path'],
  prefetch: ['pfName'],
  toollog: null,
  syncro: null,
  pca: null,
  firewall: ['ruleId'],
  windows: [],
  defender: [],
  defenderEvent: null,
  defenderExclusion: ['kind', 'source', 'value'],
  securityProduct: ['instanceGuid', 'displayName'],
  securityProductHistory: ['productName'],
  firewallProfile: ['profile'],
  serviceState: ['name'],
  setting: ['settingId', 'scope'],
  blockedTool: ['kind', 'scope', 'location', 'target'],
  boot: [],
  safeBootEntry: ['mode', 'name'],
  encryption: ['mountPoint'],
  device: ['kind', 'instanceId'],
  recycled: ['drive', 'recordName'],
  account: ['sid'],
  groupMember: ['groupSid', 'memberSid'],
  auditSetting: ['subcategory'],
  accountEvent: null,
  signIn: null,
  remoteSignIn: null,
  logCleared: null,
  hostsLine: ['path', 'lineNumber'],
  dnsServer: ['interfaceGuid', 'family'],
  portProxy: ['kind', 'listen'],
  browserExtension: ['browser', 'browserProfile', 'extensionId'],
});

// --- The checks, in the order each collector runs them ------------------------
// row        the ROWS shape of its rows.
// scope      'machine', or 'both' when part of the work needs the chosen
//            account's hive or folder (then a missing hive makes it 'failed').
// usesSince  the collector keeps only what is dated on or after sinceUtc.
//            Otherwise it returns everything and judgement does the dating.
// budgetMs, maxRows  estimates until the bench says otherwise (CR-10). At
//            maxRows the collector stops and sets truncated.
// canBeEmpty false = this source always has something, so 'empty' can only
//            mean the collector could not see it. The validator refuses it.
// title      plain UK English, for "could not check" lists.
// emptyMeans what status 'empty' asserts.
// coverage   what coverageFrom holds for this check (null = always null). It
//            is worked out from the whole source, before the row cap. A check
//            that has one and returns null for it is "reach not known".
// notApplicable  true = this source does not exist on some versions of
//            Windows, so the check may come back 'skipped' / 'not-applicable'.
// group      (added to every check below) which of the sample's five groups
//            it is shown under: a key of CHECK_GROUPS.
const check = (id, row, scope, usesSince, budgetMs, maxRows, canBeEmpty, title, emptyMeans, coverage, notApplicable) => ({
  id, collector: id.split('.')[0], row, scope, usesSince, budgetMs, maxRows, canBeEmpty, title, emptyMeans, coverage: coverage || null, notApplicable: !!notApplicable,
});
const CHECK_LIST = [
  check('quick.online', 'network', 'machine', false, 5000, 20, true,
    'Whether this PC is online', 'No network connection is up.'),
  check('quick.processes', 'process', 'machine', false, 60000, 800, false,
    'Programs running now', 'Never: PowerShell itself is running.'),
  check('quick.services', 'liveService', 'machine', false, 15000, 600, false,
    'Background services running now', 'Never: Windows always has services running.'),

  check('remote.uninstall', 'uninstall', 'both', false, 15000, 1500, false,
    'Installed programs', 'Never: every PC has installed programs.'),
  check('remote.services', 'service', 'machine', false, 20000, 800, false,
    'Background services', 'Never: Windows always has services.'),
  check('remote.autoruns', 'autorun', 'both', false, 30000, 600, true,
    'Programs that start with Windows', 'Nothing starts by itself and points at a program.'),
  check('remote.files', 'file', 'both', false, 90000, 400, true,
    'Details of program files', 'No program outside Windows is named by a service, a start-up entry or an installed program.'),
  check('remote.prefetch', 'prefetch', 'machine', false, 10000, 1100, false,
    'Windows\' record of programs that have been run', 'Never: PowerShell has run, so a record exists unless Windows is not keeping them (source-off).',
    'CreationTime of the oldest .pf file'),
  check('remote.toollogs', 'toollog', 'both', false, 20000, 200, true,
    'Remote-control programs\' own logs', 'None of the files, settings or events in TOOLLOG_ARTEFACTS exists.'),
  check('remote.syncro', 'syncro', 'machine', false, 5000, 4, true,
    'Syncro agent on this PC', 'No Syncro registry key, service or folder is on this PC.'),

  check('newprog.uninstall', 'uninstall', 'both', true, 15000, 500, true,
    'Programs installed since the chosen date', 'No uninstall entry has a date on or after the chosen date. (Entries with no date at all are listed, not dropped.)'),
  check('newprog.services', 'service', 'machine', true, 30000, 300, true,
    'Background services added since the chosen date', 'No service-installed event and no service key changed on or after the chosen date.',
    'TimeCreated of the oldest event still in the System log'),
  check('newprog.files', 'file', 'both', true, 120000, 400, true,
    'New program files in folders users can write to', 'No file of a NEW_FILE_EXTENSIONS type was created on or after the chosen date in the folders searched: the chosen account\'s Downloads, Desktop and AppData, the folders every account can write to (Public, ProgramData, Windows\\Temp) and the top of the system drive. Program Files, the rest of Windows, other accounts and other drives are NOT searched.'),
  check('newprog.prefetch', 'prefetch', 'machine', true, 10000, 1100, true,
    'Programs first run since the chosen date', 'Windows is keeping the records and no .pf file was created on or after the chosen date.',
    'CreationTime of the oldest .pf file'),
  check('newprog.pca', 'pca', 'machine', true, 10000, 1000, true,
    'Windows 11\'s record of programs opened', 'The files exist and hold no line on or after the chosen date. (No files = skipped, not-applicable.)',
    'the oldest time in the files', true),
  check('newprog.firewall', 'firewall', 'machine', false, 15000, 500, true,
    'Firewall rules that name a program', 'No firewall rule names a program outside Windows and its Store apps.'),
];

// --- Second stage: the checks of collect-settings.ps1 and collect-accounts.ps1 --
// Same columns. A check built on the SETTINGS table has one row for every
// setting and scope, so its cap is that count and it can never be empty.
const settingRowCount = (checkId) => Object.values(SETTINGS).filter((s) => s.check === checkId).reduce((n, s) => n + s.scopes.length, 0);
const settingScope = (checkId) => (Object.values(SETTINGS).some((s) => s.check === checkId && s.scopes.includes('profile')) ? 'both' : 'machine');
const settingCheck = (id, budgetMs, title) => check(id, 'setting', settingScope(id), false, budgetMs, settingRowCount(id), false, title,
  'Never: there is one row for every setting of this check in SETTINGS, whether the value exists or not.');

const STAGE2_CHECK_LIST = [
  // ---- collect-settings.ps1: "Security settings" ----
  check('settings.windows', 'windows', 'both', false, 5000, 1, false,
    'Which Windows this is', 'Never: there is always one row.'),
  check('settings.defender', 'defender', 'machine', false, 20000, 1, false,
    'Microsoft Defender', 'Never: there is always one row, even when Defender will not answer (statusRead false).'),
  check('settings.exclusions', 'defenderExclusion', 'machine', false, 10000, 500, true,
    'Things Microsoft Defender has been told to ignore', 'Defender\'s own list and the policy list were both read and neither names a folder, program, file type or address. (A list Windows hides from administrators is failed, hidden-by-policy, never this.)'),
  check('settings.defenderevents', 'defenderEvent', 'machine', true, 20000, 500, true,
    'Changes to Microsoft Defender\'s settings', 'Defender\'s own log holds none of the events in DEFENDER_EVENT_IDS on or after the chosen date.',
    'TimeCreated of the oldest event still in the Defender log'),
  check('settings.antivirus', 'securityProduct', 'machine', false, 10000, 20, true,
    'Antivirus registered with Windows', 'Windows Security Center answered and lists no antivirus at all, Microsoft Defender included.', null, true),
  check('settings.antivirushistory', 'securityProductHistory', 'machine', false, 20000, 50, true,
    'Antivirus that has been on this PC', 'The Application log holds no Security Center event that names an antivirus.',
    'TimeCreated of the oldest event still in the Application log'),
  settingCheck('settings.update', 5000, 'Windows Update paused or switched off'),
  check('settings.services', 'serviceState', 'machine', false, 20000, Object.keys(WATCHED_SERVICES).length, false,
    'Security and update services', 'Never: there is one row for every service in WATCHED_SERVICES, installed or not.',
    'TimeCreated of the oldest event still in the System log'),
  settingCheck('settings.remote', 5000, 'Remote Desktop and Remote Assistance'),
  check('settings.firewall', 'firewallProfile', 'machine', false, 15000, 3, false,
    'Windows Firewall', 'Never: there is one row for each of the three firewall profiles.'),
  settingCheck('settings.smartscreen', 5000, 'SmartScreen download checking'),
  settingCheck('settings.uac', 5000, 'The "Do you want to allow this app" prompt'),

  // ---- collect-settings.ps1: "Damage and lock-in" ----
  settingCheck('settings.lockin', 10000, 'Windows tools that have been switched off'),
  check('settings.blockedtools', 'blockedTool', 'both', false, 15000, 300, true,
    'Programs that are blocked or swapped for another', 'No program has a debugger or an exit monitor set on it, and neither blocked-programs list has an entry, for the PC or for the chosen account.'),
  settingCheck('settings.winlogon', 5000, 'What runs at sign-in and messages shown before it'),
  settingCheck('settings.recovery', 5000, 'Start-up password, safe mode and System Restore settings'),
  check('settings.boot', 'boot', 'machine', false, 15000, 1, false,
    'How this PC is set to start', 'Never: there is always one row.'),
  check('settings.safeboot', 'safeBootEntry', 'machine', false, 10000, 600, false,
    'What is allowed to run in safe mode', 'Never: Windows always has safe-mode entries.'),
  check('settings.encryption', 'encryption', 'machine', false, 20000, 30, true,
    'Drive encryption', 'BitLocker answered and lists no drive.', null, true),
  check('settings.devices', 'device', 'machine', true, 30000, 200, true,
    'Devices switched off or removed', 'No device that is present is disabled, and the device log holds no "device deleted" event on or after the chosen date.',
    'TimeCreated of the oldest event still in the Kernel-PnP Configuration log'),
  check('settings.recyclebin', 'recycled', 'both', true, 30000, 1000, true,
    'What the Recycle Bin shows was deleted', 'The chosen account\'s Recycle Bin on every fixed drive holds nothing deleted on or after the chosen date. (Files deleted with Shift+Delete, by a command, or too big for the bin never go there.)',
    'the oldest deletion time still in the chosen account\'s Recycle Bin'),

  // ---- collect-accounts.ps1: "Accounts and network" ----
  check('accounts.local', 'account', 'machine', false, 15000, 200, false,
    'Accounts on this PC', 'Never: the account this scan runs as exists.'),
  check('accounts.groups', 'groupMember', 'machine', false, 15000, 300, false,
    'Who is an administrator', 'Never: the Administrators group always has a member.'),
  check('accounts.audit', 'auditSetting', 'machine', false, 10000, Object.keys(AUDIT_SUBCATEGORIES).length, false,
    'Whether Windows is recording sign-ins and account changes', 'Never: Windows always has these audit settings.'),
  check('accounts.events', 'accountEvent', 'machine', true, 30000, 500, true,
    'Accounts created, changed or removed', 'The Security log holds none of the events in ACCOUNT_EVENT_IDS on or after the chosen date.',
    'TimeCreated of the oldest event still in the Security log'),
  check('accounts.signins', 'signIn', 'machine', true, 45000, 1000, true,
    'Sign-ins to Windows', 'The Security log holds no sign-in of the kinds in SIGNIN_LOGON_TYPES by a person\'s account on or after the chosen date.',
    'TimeCreated of the oldest event still in the Security log'),
  check('accounts.remotesignins', 'remoteSignIn', 'machine', true, 20000, 300, true,
    'Remote Desktop sign-ins', 'None of the three Remote Desktop logs holds an event in REMOTE_SIGNIN_EVENTS from another computer on or after the chosen date.',
    'the LATEST of the three logs\' oldest events (the reach of the shortest log)'),
  check('accounts.logscleared', 'logCleared', 'machine', false, 15000, 100, true,
    'Windows logs that were wiped', 'Neither the Security log nor the System log holds a "log cleared" event.',
    'the LATER of the oldest events still in the Security and System logs'),
  settingCheck('accounts.autologon', 5000, 'Signing in without a password'),
  settingCheck('accounts.proxy', 5000, 'Proxy settings'),
  check('accounts.hosts', 'hostsLine', 'machine', false, 5000, 500, true,
    'The hosts file', 'The hosts file was read (or does not exist, which Windows allows) and no line in it does anything.'),
  check('accounts.dns', 'dnsServer', 'machine', false, 10000, 100, true,
    'Name servers (DNS)', 'No network interface has a name server, set by hand or handed out by the router.'),
  check('accounts.portproxy', 'portProxy', 'machine', false, 5000, 100, true,
    'Ports forwarded to another computer', 'Windows is not forwarding any port.'),
  check('accounts.extensions', 'browserExtension', 'both', false, 30000, 500, true,
    'Chrome and Edge extensions', 'Neither Chrome nor Edge has an extension folder in any browser profile of the chosen account. (A browser that is not installed counts as none.)'),
];

// The sample's five groups. A display hint only: no judgement hangs on it.
const CHECK_GROUPS = deepFreeze({
  'remote-tools': 'Remote-control programs',
  'new-programs': 'New programs since the chosen date',
  security: 'Security settings',
  damage: 'Damage and lock-in',
  'accounts-network': 'Accounts and network',
});
const DAMAGE_CHECKS = ['settings.lockin', 'settings.blockedtools', 'settings.winlogon', 'settings.recovery', 'settings.boot', 'settings.safeboot', 'settings.encryption', 'settings.devices', 'settings.recyclebin'];
const groupOf = (c) => {
  if (c.collector === 'newprog') return 'new-programs';
  if (c.collector === 'settings') return DAMAGE_CHECKS.includes(c.id) ? 'damage' : 'security';
  if (c.collector === 'accounts') return 'accounts-network';
  return 'remote-tools';
};
const ALL_CHECK_LIST = CHECK_LIST.concat(STAGE2_CHECK_LIST).map((c) => Object.assign({}, c, { group: groupOf(c) }));

/** Every check by id, both stages. */
const CHECKS = deepFreeze(Object.fromEntries(ALL_CHECK_LIST.map((c) => [c.id, c])));
// CHECK_IDS and COLLECTOR_IDS are the FIRST stage only, as they were when the
// scan runner and the judgement were written against them: both treat those
// lists as "everything a scan must cover", so adding to them would make every
// first-stage scan read as short of checks. New code uses ALL_CHECK_IDS and
// ALL_COLLECTOR_IDS; the runner and the judgement move over when they learn
// the second stage.
const CHECK_IDS = deepFreeze(CHECK_LIST.map((c) => c.id));
const STAGE2_CHECK_IDS = deepFreeze(STAGE2_CHECK_LIST.map((c) => c.id));
const ALL_CHECK_IDS = deepFreeze(ALL_CHECK_LIST.map((c) => c.id));

// ps-runner's own default is 120 s, so the runner must pass timeoutMs from
// here: the checks' budgets plus an allowance for PowerShell to start.
const SCRIPT_START_ALLOWANCE_MS = 60000;
const collectorDef = (id, script, stage) => {
  const checks = ALL_CHECK_LIST.filter((c) => c.collector === id);
  return { id, script, stage, checks: checks.map((c) => c.id), timeoutMs: checks.reduce((n, c) => n + c.budgetMs, 0) + SCRIPT_START_ALLOWANCE_MS };
};
const COLLECTORS = deepFreeze({
  quick: collectorDef('quick', 'collect-quick.ps1', 1),          // what is running right now; run first
  remote: collectorDef('remote', 'collect-remote.ps1', 1),       // everything the tool list is matched against
  newprog: collectorDef('newprog', 'collect-new.ps1', 1),        // what first appeared since the date, on no list
  settings: collectorDef('settings', 'collect-settings.ps1', 2), // Windows' own settings: security, damage and lock-in
  accounts: collectorDef('accounts', 'collect-accounts.ps1', 2), // accounts, sign-ins, network settings, browser extensions
});
const ALL_COLLECTOR_IDS = deepFreeze(Object.keys(COLLECTORS));
const COLLECTOR_IDS = deepFreeze(ALL_COLLECTOR_IDS.filter((id) => COLLECTORS[id].stage === 1));
const STAGE2_COLLECTOR_IDS = deepFreeze(ALL_COLLECTOR_IDS.filter((id) => COLLECTORS[id].stage === 2));

// --- Helpers for the second stage ---------------------------------------------

/**
 * The rows a settings check must return, in order: one per setting and scope.
 * This is also the table the collector carries (psSettingsTable).
 * @param {'settings'|'accounts'} collectorId
 * @returns {{id: string, check: string, scope: 'machine'|'profile', key: string, value: string, secret: boolean}[]}
 */
function settingsTable(collectorId) {
  const out = [];
  for (const id of SETTING_IDS) {
    const s = SETTINGS[id];
    if (s.check.split('.')[0] !== collectorId) continue;
    for (const scope of s.scopes) out.push({ id, check: s.check, scope, key: s.key, value: s.value, secret: s.secret });
  }
  return out;
}

const psQuote = (t) => '\'' + String(t).replace(/'/g, '\'\'') + '\'';
/**
 * The settings table as the exact PowerShell lines a collector carries
 * between "# ==== settings-table-begin ====" and "# ==== settings-table-end ====".
 * A test compares the script's block with this, so the script cannot drift.
 * @param {'settings'|'accounts'} collectorId
 * @returns {string}  lines joined with "\n", no line ending after the last
 */
function psSettingsTable(collectorId) {
  const lines = settingsTable(collectorId).map((e) => '  @{ id = ' + psQuote(e.id) + '; check = ' + psQuote(e.check) + '; scope = ' + psQuote(e.scope)
    + '; key = ' + psQuote(e.key) + '; value = ' + psQuote(e.value) + '; secret = ' + (e.secret ? '$true' : '$false') + ' }');
  return ['$SettingDefs = @('].concat(lines, [')']).join('\n');
}

/**
 * Where one setting lives in the registry.
 * @param {string} settingId   a key of SETTINGS
 * @param {'machine'|'profile'} scope
 * @param {string} [profileSid]  needed for scope 'profile'
 * @returns {{root: string, key: string, value: string, display: string}|null}  null when the id, scope or SID is not valid
 */
function settingPath(settingId, scope, profileSid) {
  if (typeof settingId !== 'string' || !own(SETTINGS, settingId)) return null;
  const s = SETTINGS[settingId];
  if (!s.scopes.includes(scope)) return null;
  if (scope === 'profile' && !isSid(profileSid)) return null;
  const root = scope === 'machine' ? 'HKEY_LOCAL_MACHINE' : 'HKEY_USERS';
  const key = scope === 'machine' ? s.key : profileSid + '\\' + s.key;
  return { root, key, value: s.value, display: root + '\\' + key + (s.value ? ' : ' + s.value : ' : (default)') };
}

/**
 * What tells this row from the others of its check, as one string, or null
 * when rows of its shape have no identity or a key field is missing.
 * @param {string} checkId
 * @param {object} row
 * @returns {string|null}
 */
function rowKey(checkId, row) {
  if (typeof checkId !== 'string' || !own(CHECKS, checkId) || !isPlainObject(row)) return null;
  const fields = ROW_KEYS[CHECKS[checkId].row];
  if (!fields) return null;
  const parts = [];
  for (const f of fields) {
    const v = row[f];
    if (!(v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) return null;
    if (!own(row, f)) return null;
    parts.push(v);
  }
  return JSON.stringify(parts);
}

// ---------------------------------------------------------------------------
// 2. Collector input and output
// ---------------------------------------------------------------------------

/**
 * What main passes to a collector.
 * @typedef {object} CollectorInput
 * @property {string} sinceUtc       the chosen date ("T0"), ISO UTC
 * @property {string} profileSid     SID of the chosen Windows account (S-1-5-21-... or S-1-12-1-...)
 * @property {string} profilePath    that account's folder, e.g. "C:\\Users\\Sam Carter"
 * @property {string|null} [toolName] what the customer remembers the program being called, as typed
 * @property {'scan'|'selftest'} [mode]
 */

// HOW IT IS PASSED. Not on the command line: powershell.exe -File mangles
// empty values, values that start with "-" and some quoting, and toolName is
// free text someone typed. ps-runner's `env` option carries it instead:
//
//   runPowerShellScript({ scriptPath, env: collectorEnv(input), timeoutMs: COLLECTORS.quick.timeoutMs, onProgress })
//
// The value is JSON with every non-ASCII character written as \uXXXX, so it
// is plain ASCII whatever the code page. Its fields are:
//
//   sinceUnixMs  number  the chosen date as milliseconds since 1970-01-01 UTC
//   profileSid   string
//   profilePath  string
//   toolName     string  '' when none was given
//   mode         string
//
// The date crosses as a NUMBER on purpose: ConvertFrom-Json turns ISO date
// text into a DateTime in PowerShell 7 but leaves it as text in 5.1, and
// either way it is then parsed or printed in the PC's own culture. The
// collector starts with:
//
//   $in = $null
//   try { $in = $env:TM_SCAM_INPUT | ConvertFrom-Json } catch { }
//   if (-not $in -or -not $in.profileSid) { [Console]::Error.WriteLine('@@FATAL@@No scan settings were passed.'); exit 1 }
//   $since = (New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)).AddMilliseconds([double]$in.sinceUnixMs)
//
// and compares in UTC ($file.CreationTimeUtc -ge $since). Dates go back out
// as text built with a fixed format, never with the culture's own:
//   $d.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
//
// No scriptArgs. The shop's Syncro subdomain is NOT an input and never goes to
// PowerShell: the collector reports what the PC says, main compares.
// toolName is only ever a literal, case-insensitive "contains" test (.IndexOf
// with OrdinalIgnoreCase, or -like after [WildcardPattern]::Escape). Never
// -match, never part of a command line.
// test/scam/fixtures/contract-probe.ps1 is a working example of all of this.
const INPUT_ENV = 'TM_SCAM_INPUT';

// scan     the normal run.
// selftest touches nothing on the PC beyond the header: every check comes
//          back 'skipped' with error 'selftest'. For tests of the plumbing
//          and as a "does PowerShell work here at all" probe.
const MODES = deepFreeze(['scan', 'selftest']);
const DEFAULT_MODE = 'scan';
const TOOL_NAME_MAX = 60;
// A typed name shorter than this (counting letters and digits only) is not
// used to search file names: "e" or "pc" is in almost every file name.
const TOOL_NAME_MIN = 3;

// Progress: one line on stderr as each check STARTS, in the house format, with
// the check id as the message: "@@STEP@@3/7 remote.files". ps-runner hands
// "3/7 remote.files" to onProgress and names it when the script times out.
function stepLine(n, total, checkId) { return '@@STEP@@' + n + '/' + total + ' ' + checkId; }
function parseStep(text) {
  const m = /^(?:@@STEP@@)?(\d+)\/(\d+)\s+(\S+)\s*$/.exec(String(text == null ? '' : text));
  if (!m || !Object.prototype.hasOwnProperty.call(CHECKS, m[3])) return null;
  return { n: Number(m[1]), total: Number(m[2]), checkId: m[3] };
}

/**
 * What a collector prints (one JSON object on stdout; ConvertTo-Json needs
 * -Depth 8 or the rows are flattened to text).
 * @typedef {object} CollectorOutput
 * @property {number} schema            SCHEMA_VERSION
 * @property {'quick'|'remote'|'newprog'|'settings'|'accounts'} collector
 * @property {string} collectorVersion
 * @property {string} generatedAtUtc    ISO UTC
 * @property {{sinceUtc: string, profileSid: string, mode: string, toolNameGiven: boolean}} input  what the script understood (sinceUtc rebuilt from sinceUnixMs)
 * @property {object} host     HOST_FIELDS
 * @property {object} profile  PROFILE_FIELDS
 * @property {CheckResult[]} checks     exactly one per id in COLLECTORS[collector].checks
 * @property {object} [context]         collect-new.ps1 only: facts about the run that are not a check (CONTEXT_PARTS)
 */

// The optional `context` object (newprog only). It is not a check and never
// changes one: it carries what main needs to avoid false alarms. Each part is
// an object or null; `status` is 'ok', 'failed' (a part could not be read) or
// 'skipped' (selftest). The judgement does not read it yet.
//   ownFootprint    this scan's own PowerShell and the program that started it
//   arch            the PC's real processor type (CR-14)
//   clock           time zone, clock changes since the chosen date, looksReliable
//   windowsUpdates  updates installed since the chosen date
//   driverInstalls  drivers installed since the chosen date (service rows are services only)
const CONTEXT_STATUSES = deepFreeze(['ok', 'failed', 'skipped']);
const CONTEXT_PARTS = deepFreeze(['ownFootprint', 'arch', 'clock', 'windowsUpdates', 'driverInstalls']);
const CONTEXT_MAX_CHARS = 200000;


// Facts about the run. Mostly nullable so one unreadable value does not sink
// the scan. processArch / osArch / pointerSize are there for ARM64 PCs
// (CR-14); languageMode and isAdmin explain failures (CR-01).
const HOST_FIELDS = deepFreeze({
  computerName: 'string?',      // to tell "this PC" from a remote computer named in a tool's log
  isAdmin: 'boolean',
  languageMode: 'string',       // "FullLanguage" normally
  psVersion: 'string?',
  processArch: 'string?',       // $env:PROCESSOR_ARCHITECTURE of the PowerShell process
  osArch: 'string?',            // the machine's own: PROCESSOR_ARCHITEW6432 when set, else the same
  pointerSize: 'number?',       // [IntPtr]::Size
  osBuild: 'number?',           // CurrentBuildNumber
  lastBootUtc: 'string?',       // ISO UTC: live evidence is gone if the PC was restarted after the call
  utcOffsetMinutes: 'number?',  // local time minus UTC, for tool logs written in local time
});

// The chosen account as the collector found it. hiveLoaded false = every
// HKEY_USERS\<SID> read fails: those checks are 'failed', never 'empty'.
const PROFILE_FIELDS = deepFreeze({
  sid: 'string',
  path: 'string',
  pathExists: 'boolean',
  hiveLoaded: 'boolean',
});

// ---------------------------------------------------------------------------
// 3. Judgement vocabulary
// ---------------------------------------------------------------------------

// How sure we are WHICH program something is. Says nothing about whether it
// matters: severity comes from timing and persistence.
const IDENTITY_LEVELS = deepFreeze(['certain', 'strong', 'likely', 'weak']);
const IDENTITY = deepFreeze({
  certain: 'Signature Status is Valid, the normalised signer is on the tool\'s list, AND either that signer makes only this tool or a second fact agrees (product, original file name, file name or folder).',
  strong: 'Product name or original file name matches but the file is unsigned or its signature is not valid (say so: a broken signature is worse, not better); or an exact uninstall entry or an exact, non-generic service name matches. A company or publisher name alone is weak.',
  likely: 'A non-generic file name or folder matches; or the name is only in Prefetch and the file has gone.',
  weak: 'Only a generic file name, a signer that also signs other products with nothing else agreeing, a down-ranked signer or a web address matches. Never a finding on its own.',
});

// Tiers of the tool list. 1 to 3 are remote-control programs. 4 is context
// only: never called a remote-control tool and never offered for removal.
const TIERS = deepFreeze({
  1: { id: 'consumer-remote', remoteControl: true, offerRemoval: true, note: 'Tools a caller can talk someone into running, and known remote-access trojans.' },
  2: { id: 'remote-desktop', remoteControl: true, offerRemoval: true, note: 'Other remote-desktop, VNC and monitoring tools.' },
  3: { id: 'business-rmm', remoteControl: true, offerRemoval: true, note: 'Business remote-management agents, Syncro included. Free trials are abused too.' },
  4: { id: 'context', remoteControl: false, offerRemoval: false, note: 'Tunnels, file sync, terminals, meeting apps, screen readers. Reported as context only.' },
});
// Tier 4 kinds that need their own wording. NVDA is a screen reader for blind
// people: it is described as accessibility software, nothing else.
const ACCESSIBILITY_KIND = 'accessibility';

// Whose a remote tool is. A label only; nothing on the PC changes. Nothing
// leaves 'not-recognised' without a matched identity or a person's choice,
// and the choice is kept per job, never remembered for the next customer.
const OWNER_LABELS = deepFreeze(['ours', 'customers-own', 'work', 'makers-support-tool', 'old', 'not-recognised']);
const DEFAULT_OWNER = 'not-recognised';

// needs-decision  someone must decide.            fixed  removed in this job.
// left            seen and deliberately left alone (ours, the customer's own,
//                 context-only tools). Not the same as clear.
// clear           a check that ran properly and found nothing.
// could-not-check a check that did not run properly.
const FINDING_STATUSES = deepFreeze(['needs-decision', 'fixed', 'left', 'clear', 'could-not-check']);
// What a row of the result is about.
const FINDING_KINDS = deepFreeze(['remote-tool', 'context-tool', 'new-program', 'check']);

// Highest first. action = first seen on or after the chosen date; ask = here
// before but used in the period; info = here before and not used. Unattended
// access (a service, a saved password, starts with Windows) raises one level.
const SEVERITIES = deepFreeze(['action', 'ask', 'info']);

// "Should Windows be reinstalled?" (CR-02). Never "clean": the best answer is
// that we found no reason. Any 'recommend' reason gives recommend; else any
// 'offer' reason gives offer; 'no-reason-found' needs every one of its grounds.
// The thresholds are the owner's to set.
const REINSTALL_LEVELS = deepFreeze(['recommend', 'offer', 'no-reason-found']);
const REINSTALL_REASONS = deepFreeze({
  'malware-found': { level: 'recommend', note: 'A trojan, stealer, backdoor or rootkit was found in the period (not just an unwanted program).' },
  'unidentified-admin-program': { level: 'recommend', note: 'Something ran with administrator rights in the period and we cannot identify it, or it has gone.' },
  'protection-off-and-unknown-program': { level: 'recommend', note: 'Antivirus protection was off or exclusions were added in the period, and an unidentified program ran.' },
  'deep-persistence': { level: 'recommend', note: 'A change in a place we cannot fully reason about (sign-in hooks, boot or safe-mode settings, a new root certificate).' },
  'logs-cleared': { level: 'recommend', note: 'A Windows log was cleared or auditing was changed in the period.' },
  'unattended-sessions-outside-call': { level: 'recommend', note: 'Unattended access existed and was used outside the call.' },
  'repeat-incident': { level: 'recommend', note: 'This PC was cleaned before and a remote tool is back.' },
  'unidentified-program-persists': { level: 'recommend', note: 'A program we cannot identify arrived in the period, behaves like remote control and starts by itself.' },

  'admin-level-remote-control': { level: 'offer', note: 'The remote tool ran with administrator rights (installed as a service, or an approval was seen).' },
  'date-uncertain': { level: 'offer', note: 'The date the scam began is not certain.' },
  'logs-do-not-reach-back': { level: 'offer', note: 'The records on this PC do not go back as far as the chosen date.' },
  'profile-not-checked': { level: 'offer', note: 'A Windows account was left out.' },
  'checks-could-not-run': { level: 'offer', note: 'One or more checks failed, timed out or were skipped.' },
  'customer-wants-certainty': { level: 'offer', note: 'The customer banks or shops on this PC and wants certainty.' },
  'grounds-not-confirmed': { level: 'offer', note: 'Not every ground for "no reason found" could be confirmed from this PC.' },

  'standard-user-no-admin-approval': { level: 'no-reason-found', note: 'A standard account, and no administrator approval in the period.' },
  'portable-tool-only': { level: 'no-reason-found', note: 'The remote tool was run, not installed.' },
  'session-during-call-only': { level: 'no-reason-found', note: 'Sessions happened only during the call.' },
  'logs-reach-back': { level: 'no-reason-found', note: 'The records go back past the chosen date.' },
  'nothing-else-found': { level: 'no-reason-found', note: 'Every check ran and nothing else was found.' },
});

// ---------------------------------------------------------------------------
// 4. Validators (pure; return a list of problems, [] when sound)
// ---------------------------------------------------------------------------

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?Z$/;
const SID = /^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*$/;

// A real date: Date.parse alone rolls 31 February and 24:00 forward to another day.
function isIsoUtc(v) {
  if (typeof v !== 'string' || v.length > 28 || !ISO_UTC.test(v)) return false;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 19) === v.slice(0, 19);
}
function isSid(v) { return typeof v === 'string' && SID.test(v); }
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// PowerShell 5.1's ConvertTo-Json writes a one-item list that came down the
// pipeline as a bare object, and nothing as null. Same helper as scanner/rules.js.
function asArray(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }

const CHECK_KEYS = ['id', 'status', 'rows', 'coverageFrom', 'ms', 'error', 'truncated', 'notes'];
const CHECK_KEYS_OPTIONAL = ['truncated', 'notes'];
const OUTPUT_KEYS = ['schema', 'collector', 'collectorVersion', 'generatedAtUtc', 'input', 'host', 'profile', 'checks', 'context'];
const INPUT_KEYS = ['sinceUtc', 'profileSid', 'profilePath', 'toolName', 'mode'];
const OUTPUT_INPUT_KEYS = ['sinceUtc', 'profileSid', 'mode', 'toolNameGiven'];

// A field name is only repeated in a problem when it is one of the contract's
// own names. Anything else could be a value in disguise (OWN-05).
const CONTRACT_NAMES = new Set(['utc', 'source', 'status', 'error', 'ms'].concat(
  CHECK_KEYS, OUTPUT_KEYS, INPUT_KEYS, OUTPUT_INPUT_KEYS, CONTEXT_PARTS, Object.keys(HOST_FIELDS), Object.keys(PROFILE_FIELDS),
  ...Object.values(ROWS).map((shape) => Object.keys(shape.fields)),
));
const safeName = (k) => (typeof k === 'string' && CONTRACT_NAMES.has(k) ? k : '(unexpected name)');

function checkType(spec, v) {
  if (typeof spec === 'string') {
    switch (spec) {
      case 'string':
        if (!(typeof v === 'string' && v.length > 0)) return 'must be a non-empty string';
        return v.length <= TEXT_MAX_CHARS ? '' : 'is longer than the contract allows';
      case 'string?':
        if (!(v === null || typeof v === 'string')) return 'must be a string or null';
        return v === null || v.length <= TEXT_MAX_CHARS ? '' : 'is longer than the contract allows';
      case 'number': return typeof v === 'number' && Number.isFinite(v) ? '' : 'must be a number';
      case 'number?': return v === null || (typeof v === 'number' && Number.isFinite(v)) ? '' : 'must be a number or null';
      case 'boolean': return typeof v === 'boolean' ? '' : 'must be true or false';
      case 'boolean?': return v === null || typeof v === 'boolean' ? '' : 'must be true, false or null';
      case 'string[]':
        if (!(Array.isArray(v) && v.every((x) => typeof x === 'string'))) return 'must be a list of strings';
        if (v.length > LIST_MAX_ITEMS) return 'has more items than the contract allows';
        return v.every((x) => x.length <= TEXT_MAX_CHARS) ? '' : 'has an item longer than the contract allows';
      default: return 'has an unknown type in the schema';
    }
  }
  if (spec && spec.oneOf) {
    if (v === null && spec.nullable) return '';
    return spec.oneOf.includes(v) ? '' : 'is not one of the allowed values';
  }
  if (spec && spec.listOf) {
    return Array.isArray(v) && v.length <= LIST_MAX_ITEMS && v.every((x) => spec.listOf.includes(x)) ? '' : 'must be a list of allowed values';
  }
  return 'has an unknown type in the schema';
}

function validateDates(v, allowed, where, problems) {
  if (!Array.isArray(v)) { problems.push(where + ': must be a list of { utc, source }'); return; }
  if (v.length > LIST_MAX_ITEMS) { problems.push(where + ': has more dates than the contract allows'); return; }
  v.forEach((d, i) => {
    const at = where + '[' + i + ']';
    if (!isPlainObject(d)) { problems.push(at + ': must be { utc, source }'); return; }
    for (const k of Object.keys(d)) if (k !== 'utc' && k !== 'source') problems.push(at + ': unexpected field ' + safeName(k));
    if (!isIsoUtc(d.utc)) problems.push(at + '.utc: must be an ISO date in UTC ending in Z');
    if (typeof d.source !== 'string' || !(own(DATE_SOURCES, d.source) || own(MOMENT_SOURCES, d.source))) problems.push(at + '.source: is not a known date source');
    else if (!allowed || !allowed.includes(d.source)) problems.push(at + '.source: is not a date source this row can have');
  });
}

function validateFields(fields, obj, where, problems, dateSources) {
  if (!isPlainObject(obj)) { problems.push(where + ': must be an object'); return; }
  for (const k of Object.keys(fields)) {
    if (!own(obj, k)) { problems.push(where + '.' + k + ': is missing'); continue; }
    if (fields[k] === 'dates') { validateDates(obj[k], dateSources, where + '.' + k, problems); continue; }
    const fault = checkType(fields[k], obj[k]);
    if (fault) problems.push(where + '.' + k + ': ' + fault);
  }
  for (const k of Object.keys(obj)) if (!own(fields, k)) problems.push(where + ': unexpected field ' + safeName(k));
}

const MAX_ROW_PROBLEMS = 20;

// Limits that belong to one row shape, on top of the general ones.
function validateRowLimits(shapeName, row, where, problems) {
  if (!isPlainObject(row)) return;
  if (shapeName === 'file' && typeof row.zoneText === 'string' && row.zoneText.length > ZONE_TEXT_MAX_CHARS) {
    problems.push(where + '.zoneText: is longer than ' + ZONE_TEXT_MAX_CHARS + ' characters');
  }
  if (shapeName === 'toollog' && Array.isArray(row.lines)) {
    if (row.lines.length > TOOLLOG_MAX_LINES) problems.push(where + '.lines: has more than ' + TOOLLOG_MAX_LINES + ' lines');
    else if (row.lines.some((x) => typeof x === 'string' && x.length > TOOLLOG_MAX_LINE_CHARS)) problems.push(where + '.lines: has a line longer than ' + TOOLLOG_MAX_LINE_CHARS + ' characters');
  }
}

// Any well-formed SID (a group member can be S-1-5-11 or S-1-5-32-544 as well as an account).
const ANY_SID = /^S-1-[0-9]+(-[0-9]+){1,14}$/;
function isAnySid(v) { return typeof v === 'string' && v.length <= 184 && ANY_SID.test(v); }

// Shapes of which a collector prints a fixed set: a repeated key is a fault, and
// with status ok (and not truncated) every member of the set must be there.
const FIXED_SETS = {
  firewallProfile: { field: 'profile', all: ['domain', 'private', 'public'], needAll: true },
  serviceState: { field: 'name', all: Object.keys(WATCHED_SERVICES), needAll: true },
  // A GUID missing from the rows = "not known" (the GUIDs are owed a bench test), so not every one is demanded.
  auditSetting: { field: 'subcategory', all: Object.keys(AUDIT_SUBCATEGORIES), needAll: false },
};

// Rules that belong to one second-stage check, on top of its row shape.
// Problems never repeat a value (rule 7).
function validateStage2(def, obj, where, problems) {
  if (!Array.isArray(obj.rows)) return;
  const complete = obj.status === 'ok' && obj.truncated !== true;
  const rows = obj.rows.slice(0, def.maxRows);

  if (def.row === 'setting') {
    const seen = new Set();
    rows.forEach((r, i) => {
      if (!isPlainObject(r)) return;
      const at = where + '.rows[' + i + ']';
      const s = typeof r.settingId === 'string' && own(SETTINGS, r.settingId) ? SETTINGS[r.settingId] : null;
      if (!s) return;   // the row shape has said so already
      if (s.check !== def.id) { problems.push(at + '.settingId: belongs to another check'); return; }
      if (!s.scopes.includes(r.scope)) { problems.push(at + '.scope: this setting is not read in that place'); return; }
      const k = r.settingId + '|' + r.scope;
      if (seen.has(k)) problems.push(at + ': this setting is listed twice');
      seen.add(k);
      if (r.present === false && (r.valueKind !== null || r.number !== null || r.text !== null || r.textCut !== false)) problems.push(at + ': a setting that is not there cannot have a value');
      if (r.present === true && r.valueKind === null) problems.push(at + '.valueKind: is missing for a value that is there');
      if (s.secret && (r.number !== null || r.text !== null)) problems.push(at + ': this setting is a secret, so only whether it exists may be reported');
      if (typeof r.text === 'string') {
        const max = r.valueKind === 'binary' ? SETTING_BINARY_MAX_BYTES * 2 : SETTING_TEXT_MAX_CHARS;
        if (r.text.length > max) problems.push(at + '.text: is longer than the contract allows');
        if (r.valueKind === 'binary' && !/^([0-9A-F]{2})*$/.test(r.text)) problems.push(at + '.text: a binary value must be upper-case hex');
      }
    });
    if (complete && settingsTable(def.collector).some((e) => e.check === def.id && !seen.has(e.id + '|' + e.scope))) {
      problems.push(where + '.rows: a setting of this check has no row (status ok needs every one)');
    }
    return;
  }

  const set = FIXED_SETS[def.row];
  if (set) {
    const seen = new Set();
    rows.forEach((r, i) => {
      if (!isPlainObject(r) || typeof r[set.field] !== 'string') return;
      if (seen.has(r[set.field])) problems.push(where + '.rows[' + i + '].' + set.field + ': is listed twice');
      seen.add(r[set.field]);
    });
    if (complete && set.needAll && set.all.some((v) => !seen.has(v))) problems.push(where + '.rows: one of the fixed set has no row (status ok needs every one)');
  }

  rows.forEach((r, i) => {
    if (!isPlainObject(r)) return;
    const at = where + '.rows[' + i + ']';
    if (def.row === 'account') {
      if (typeof r.sid === 'string' && !isSid(r.sid)) problems.push(at + '.sid: must be an account SID');
      if (r.accountExists === false && (r.name !== null || r.enabled !== null)) problems.push(at + ': an account that has gone cannot have a name or be enabled');
      if (r.accountExists === false && r.hasProfile === false) problems.push(at + ': a row needs an account or an account folder');
    }
    if (def.row === 'groupMember' && typeof r.memberSid === 'string' && !isAnySid(r.memberSid)) problems.push(at + '.memberSid: must be a SID');
    if (def.row === 'accountEvent' || def.row === 'signIn' || def.row === 'logCleared') {
      for (const f of ['targetSid', 'subjectSid', 'groupSid', 'memberSid']) {
        if (own(r, f) && typeof r[f] === 'string' && !isAnySid(r[f])) problems.push(at + '.' + f + ': must be a SID or null');
      }
    }
    if (def.row === 'hostsLine') {
      if (typeof r.raw === 'string' && r.raw.length > HOSTS_LINE_MAX_CHARS) problems.push(at + '.raw: is longer than ' + HOSTS_LINE_MAX_CHARS + ' characters');
      if (typeof r.lineNumber === 'number' && !(Number.isInteger(r.lineNumber) && r.lineNumber >= 1)) problems.push(at + '.lineNumber: must be a whole number, 1 or more');
    }
    if (def.row === 'browserExtension') {
      if (Array.isArray(r.permissions) && r.permissions.length > EXTENSION_PERMISSIONS_MAX) problems.push(at + '.permissions: has more than ' + EXTENSION_PERMISSIONS_MAX + ' items');
      if (typeof r.extensionId === 'string' && !/^[a-p]{32}$/.test(r.extensionId)) problems.push(at + '.extensionId: must be 32 letters a to p');
    }
    if (def.row === 'recycled' && typeof r.drive === 'string' && !/^[A-Za-z]:$/.test(r.drive)) problems.push(at + '.drive: must be a drive letter and a colon');
    if (def.row === 'encryption' && Array.isArray(r.protectorTypes) && r.protectorTypes.some((x) => typeof x === 'string' && !/^[A-Za-z]{1,40}$/.test(x))) {
      problems.push(at + '.protectorTypes: must be type names only');
    }
  });
}

// The codes at the start of each part of an error ("code: detail; code: detail").
function firstErrorCode(error) {
  if (typeof error !== 'string') return '';
  const cut = error.indexOf(':');
  return (cut === -1 ? error : error.slice(0, cut)).trim();
}

/**
 * Is this one check result sound? Lists the problems; [] means sound.
 * @param {any} obj
 * @returns {string[]}
 */
function validateCheck(obj) {
  const problems = [];
  if (!isPlainObject(obj)) return ['check: must be an object'];
  const known = typeof obj.id === 'string' && own(CHECKS, obj.id);
  const where = known ? obj.id : 'check';
  if (!known) problems.push('check.id: is not a known check');
  for (const k of Object.keys(obj)) if (!CHECK_KEYS.includes(k)) problems.push(where + ': unexpected field ' + safeName(k));
  for (const k of CHECK_KEYS) if (!CHECK_KEYS_OPTIONAL.includes(k) && !own(obj, k)) problems.push(where + '.' + k + ': is missing');

  const status = obj.status;
  if (!CHECK_STATUSES.includes(status)) problems.push(where + '.status: is not one of ' + CHECK_STATUSES.join(', '));
  if (!(obj.coverageFrom === null || isIsoUtc(obj.coverageFrom))) problems.push(where + '.coverageFrom: must be null or an ISO date in UTC ending in Z');
  if (!(typeof obj.ms === 'number' && Number.isFinite(obj.ms) && obj.ms >= 0)) problems.push(where + '.ms: must be a number, 0 or more');
  if (own(obj, 'truncated') && typeof obj.truncated !== 'boolean') problems.push(where + '.truncated: must be true or false');
  if (own(obj, 'notes')) {
    const n = obj.notes;
    if (!(Array.isArray(n) && n.length <= NOTES_MAX && n.every((x) => typeof x === 'string' && x.length > 0 && x.length <= NOTE_MAX_CHARS))) {
      problems.push(where + '.notes: must be a list of at most ' + NOTES_MAX + ' short texts');
    }
  }

  const rows = obj.rows;
  if (!Array.isArray(rows)) {
    problems.push(where + '.rows: must be a list');
  } else {
    if (status === 'ok' && rows.length === 0) problems.push(where + ': status ok needs at least one row (use empty when there is nothing)');
    if (status === 'empty' && rows.length > 0) problems.push(where + ': status empty must have no rows');
    if (status === 'skipped' && rows.length > 0) problems.push(where + ': status skipped must have no rows');
    if (status === 'empty' && obj.truncated === true) problems.push(where + ': status empty cannot be truncated');
    if (status === 'empty' && known && !CHECKS[obj.id].canBeEmpty) problems.push(where + ': this check can never be empty; report it as failed');
    if (known) {
      const def = CHECKS[obj.id];
      const shape = ROWS[def.row];
      const rowProblems = [];
      if (rows.length > def.maxRows) problems.push(where + '.rows: has more rows than this check may return');
      // Rows past the cap are not looked at: the check is refused already.
      const sources = shape.moments ? shape.dateSources.concat(shape.moments) : shape.dateSources;
      rows.slice(0, def.maxRows).forEach((r, i) => {
        const at = where + '.rows[' + i + ']';
        validateFields(shape.fields, r, at, rowProblems, sources);
        validateRowLimits(def.row, r, at, rowProblems);
      });
      if (COLLECTORS[def.collector].stage === 2) validateStage2(def, obj, where, rowProblems);
      problems.push(...rowProblems.slice(0, MAX_ROW_PROBLEMS));
      if (rowProblems.length > MAX_ROW_PROBLEMS) problems.push(where + '.rows: and ' + (rowProblems.length - MAX_ROW_PROBLEMS) + ' more problems');
    }
  }

  if (status === 'ok' || status === 'empty') {
    if (obj.error !== null) problems.push(where + '.error: must be null when status is ' + status);
  } else if (CHECK_STATUSES.includes(status)) {
    if (!(typeof obj.error === 'string' && obj.error.trim())) problems.push(where + '.error: status ' + status + ' must say why');
    else if (obj.error.length > ERROR_MAX_CHARS) problems.push(where + '.error: is longer than the contract allows');
    else {
      // The first code names the kind of failure and must belong to this
      // status: 'skipped' with 'access-denied' would hide a failure, 'failed'
      // with 'not-applicable' would excuse one.
      const code = firstErrorCode(obj.error);
      if (!own(FAIL_CODES, code)) problems.push(where + '.error: must start with a known code');
      else if (FAIL_CODES[code].status !== status) problems.push(where + '.error: that code does not go with status ' + status);
      else if (code === 'not-applicable' && !(known && CHECKS[obj.id].notApplicable)) problems.push(where + '.error: this check exists on every version of Windows, so it cannot be not-applicable');
    }
  }
  return problems;
}

/**
 * Is the optional `context` object sound? Light on purpose: its parts are
 * described in collect-new.ps1 and nothing judges them yet.
 * @param {any} ctx
 * @returns {string[]}
 */
function validateContext(ctx) {
  if (!isPlainObject(ctx)) return ['context: must be an object'];
  const problems = [];
  const keys = ['status', 'error', 'ms'].concat(CONTEXT_PARTS);
  for (const k of Object.keys(ctx)) if (!keys.includes(k)) problems.push('context: unexpected field ' + safeName(k));
  if (!CONTEXT_STATUSES.includes(ctx.status)) problems.push('context.status: is not one of ' + CONTEXT_STATUSES.join(', '));
  if (!(ctx.error === null || (typeof ctx.error === 'string' && ctx.error.length <= ERROR_MAX_CHARS))) problems.push('context.error: must be null or a short text');
  if (ctx.status === 'ok' && ctx.error !== null) problems.push('context.error: must be null when status is ok');
  if (!(typeof ctx.ms === 'number' && Number.isFinite(ctx.ms) && ctx.ms >= 0)) problems.push('context.ms: must be a number, 0 or more');
  for (const k of CONTEXT_PARTS) if (own(ctx, k) && !(ctx[k] === null || isPlainObject(ctx[k]))) problems.push('context.' + k + ': must be an object or null');
  let size = 0;
  try { size = JSON.stringify(ctx).length; } catch (e) { size = Infinity; }
  if (size > CONTEXT_MAX_CHARS) problems.push('context: is larger than the contract allows');
  return problems;
}

function validateHeader(obj, problems) {
  if (obj.schema !== SCHEMA_VERSION) problems.push('schema: must be ' + SCHEMA_VERSION);
  const known = typeof obj.collector === 'string' && own(COLLECTORS, obj.collector);
  if (!known) problems.push('collector: is not one of ' + ALL_COLLECTOR_IDS.join(', '));
  if (!(typeof obj.collectorVersion === 'string' && obj.collectorVersion)) problems.push('collectorVersion: must be a non-empty string');
  if (!isIsoUtc(obj.generatedAtUtc)) problems.push('generatedAtUtc: must be an ISO date in UTC ending in Z');

  if (!isPlainObject(obj.input)) problems.push('input: must be an object');
  else {
    const i = obj.input;
    for (const k of Object.keys(i)) if (!OUTPUT_INPUT_KEYS.includes(k)) problems.push('input: unexpected field ' + safeName(k));
    if (!isIsoUtc(i.sinceUtc)) problems.push('input.sinceUtc: must be an ISO date in UTC ending in Z');
    if (!isSid(i.profileSid)) problems.push('input.profileSid: must be an account SID');
    if (!MODES.includes(i.mode)) problems.push('input.mode: is not one of ' + MODES.join(', '));
    if (typeof i.toolNameGiven !== 'boolean') problems.push('input.toolNameGiven: must be true or false');
  }

  validateFields(HOST_FIELDS, obj.host, 'host', problems, null);
  if (isPlainObject(obj.host) && typeof obj.host.lastBootUtc === 'string' && !isIsoUtc(obj.host.lastBootUtc)) problems.push('host.lastBootUtc: must be null or an ISO date in UTC ending in Z');
  validateFields(PROFILE_FIELDS, obj.profile, 'profile', problems, null);
  if (isPlainObject(obj.profile) && typeof obj.profile.sid === 'string' && !isSid(obj.profile.sid)) problems.push('profile.sid: must be an account SID');
  return known;
}

/**
 * Is this whole collector result sound? Lists the problems; [] means sound.
 * Checks the header, every check, and that there is exactly one result for
 * each check the collector owns.
 * @param {any} obj
 * @returns {string[]}
 */
function validateCollectorOutput(obj) {
  if (!isPlainObject(obj)) return ['output: must be an object'];
  const problems = [];
  for (const k of Object.keys(obj)) if (!OUTPUT_KEYS.includes(k)) problems.push('output: unexpected field ' + safeName(k));
  const known = validateHeader(obj, problems);
  if (own(obj, 'context')) {
    if (obj.collector !== 'newprog') problems.push('context: only the newprog collector returns one');
    else problems.push(...validateContext(obj.context));
  }
  if (!Array.isArray(obj.checks)) { problems.push('checks: must be a list'); return problems; }
  obj.checks.forEach((c) => problems.push(...validateCheck(c)));
  if (known) {
    const expected = COLLECTORS[obj.collector].checks;
    const seen = obj.checks.map((c) => (isPlainObject(c) ? c.id : undefined));
    for (const id of expected) {
      const n = seen.filter((s) => s === id).length;
      if (n === 0) problems.push('checks: ' + id + ' is missing');
      if (n > 1) problems.push('checks: ' + id + ' appears more than once');
    }
    for (const s of seen) if (typeof s === 'string' && own(CHECKS, s) && !expected.includes(s)) problems.push('checks: ' + s + ' does not belong to this collector');
  }
  return problems;
}

/**
 * Is this input sound? Lists the problems; [] means sound. Unknown keys are
 * refused so nothing else (the shop's subdomain, say) can be slipped in.
 * @param {any} input
 * @returns {string[]}
 */
function validateCollectorInput(input) {
  if (!isPlainObject(input)) return ['input: must be an object'];
  const problems = [];
  for (const k of Object.keys(input)) if (!INPUT_KEYS.includes(k)) problems.push('input: unexpected field ' + safeName(k));
  if (!isIsoUtc(input.sinceUtc)) problems.push('input.sinceUtc: must be an ISO date in UTC ending in Z');
  if (!isSid(input.profileSid)) problems.push('input.profileSid: must be an account SID');
  const p = input.profilePath;
  if (!(typeof p === 'string' && /^[A-Za-z]:\\[^\u0000-\u001f"<>|?*]+$/.test(p) && p.length <= 260)) problems.push('input.profilePath: must be a full Windows folder path');
  const t = input.toolName;
  if (!(t === undefined || t === null || (typeof t === 'string' && t.length <= TOOL_NAME_MAX && !/[\u0000-\u001f]/.test(t)))) problems.push('input.toolName: must be text of ' + TOOL_NAME_MAX + ' characters or fewer');
  else if (typeof t === 'string' && t.trim() && !usableToolName(t)) problems.push('input.toolName: must have ' + TOOL_NAME_MIN + ' letters or digits or more (or be left empty)');
  if (!(input.mode === undefined || MODES.includes(input.mode))) problems.push('input.mode: is not one of ' + MODES.join(', '));
  return problems;
}

/** Has this typed name enough letters and digits to search file names with? */
function usableToolName(t) {
  if (typeof t !== 'string') return false;
  const found = t.match(/[\p{L}\p{N}]/gu);
  return !!found && found.length >= TOOL_NAME_MIN;
}

/**
 * The `env` object for ps-runner. Throws when the input is not sound.
 * @param {CollectorInput} input
 * @returns {{ TM_SCAM_INPUT: string }}
 */
function collectorEnv(input) {
  const problems = validateCollectorInput(input);
  if (problems.length) throw new Error('Scan settings are not valid: ' + problems.join('; '));
  const toolName = typeof input.toolName === 'string' ? input.toolName.trim() : '';
  const json = JSON.stringify({
    sinceUnixMs: Date.parse(input.sinceUtc),
    profileSid: input.profileSid,
    profilePath: input.profilePath,
    toolName,                                 // '' = none given
    mode: input.mode || DEFAULT_MODE,
  });
  return { [INPUT_ENV]: json.replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) };
}

// ---------------------------------------------------------------------------
// Small pure helpers around the contract
// ---------------------------------------------------------------------------

/**
 * A check result for a check that did not produce one.
 * @param {string} id
 * @param {'failed'|'timedOut'|'skipped'} status
 * @param {string} error  "<code>" or "<code>: detail"
 * @returns {CheckResult}
 */
function failedCheck(id, status, error) {
  if (!own(CHECKS, id)) throw new Error('Unknown check id');
  if (!['failed', 'timedOut', 'skipped'].includes(status)) throw new Error('failedCheck is only for failed, timedOut or skipped');
  return { id, status, rows: [], coverageFrom: null, ms: 0, error: String(error || 'error') };
}

/** The known code at the start of a check's error, 'error' when it has none we know, '' when there is no error. */
function errorCode(check) {
  const e = check && typeof check.error === 'string' ? check.error : '';
  if (!e) return '';
  const code = e.split(':')[0].trim();
  return own(FAIL_CODES, code) ? code : 'error';
}

// Undo the PowerShell 5.1 one-item-list quirk for the list-typed parts of a
// check, without changing the object passed in.
function normaliseCheck(check) {
  if (!isPlainObject(check)) return check;
  const out = Object.assign({}, check, { rows: asArray(check.rows) });
  if (own(check, 'notes')) out.notes = asArray(check.notes);
  const def = typeof check.id === 'string' && own(CHECKS, check.id) ? ROWS[CHECKS[check.id].row] : null;
  if (!def) return out;
  out.rows = out.rows.map((r) => {
    if (!isPlainObject(r)) return r;
    const row = Object.assign({}, r);
    for (const k of Object.keys(def.fields)) {
      const spec = def.fields[k];
      if ((spec === 'dates' || spec === 'string[]' || (spec && spec.listOf)) && own(row, k)) row[k] = asArray(row[k]);
    }
    return row;
  });
  return out;
}

/**
 * Exactly one sound CheckResult for every check a collector owns, whatever
 * the script printed. A sound result passes through; anything else becomes
 * 'failed' (never 'empty'), so a broken collector cannot read as "nothing found".
 * @param {'quick'|'remote'|'newprog'|'settings'|'accounts'} collectorId
 * @param {any} output  what ps-runner resolved with
 * @returns {CheckResult[]}
 */
function settleChecks(collectorId, output) {
  if (!own(COLLECTORS, collectorId)) throw new Error('Unknown collector');
  const ids = COLLECTORS[collectorId].checks;
  if (!isPlainObject(output)) return ids.map((id) => failedCheck(id, 'failed', 'malformed-output: the script did not return an object'));
  const header = [];
  validateHeader(output, header);
  if (output.collector !== collectorId) header.unshift('collector: is not the collector that was run');
  if (header.length) return ids.map((id) => failedCheck(id, 'failed', 'malformed-output: ' + header.slice(0, 3).join('; ')));
  const list = asArray(output.checks);
  return ids.map((id) => {
    const found = list.filter((c) => isPlainObject(c) && c.id === id);
    if (found.length === 0) return failedCheck(id, 'failed', 'missing-from-output');
    if (found.length > 1) return failedCheck(id, 'failed', 'malformed-output: more than one result for this check');
    const check = normaliseCheck(found[0]);
    const problems = validateCheck(check);
    if (problems.length) return failedCheck(id, 'failed', 'malformed-output: ' + problems.slice(0, 3).join('; '));
    return check;
  });
}

/**
 * Every check of a collector whose script gave nothing at all (ps-runner
 * rejected: timed out, crashed, blocked, not found).
 * @param {'quick'|'remote'|'newprog'|'settings'|'accounts'} collectorId
 * @param {'failed'|'timedOut'} status
 * @param {string} error  e.g. "script-timeout: stalled at remote.files"
 * @returns {CheckResult[]}
 */
function checksWhenScriptFails(collectorId, status, error) {
  if (!own(COLLECTORS, collectorId)) throw new Error('Unknown collector');
  if (status !== 'failed' && status !== 'timedOut') throw new Error('status must be failed or timedOut');
  return COLLECTORS[collectorId].checks.map((id) => failedCheck(id, status, error || (status === 'timedOut' ? 'script-timeout' : 'script-failed')));
}

// Every main-only field name, whatever row shape it belongs to.
const MAIN_ONLY_NAMES = new Set([].concat(...Object.values(MAIN_ONLY_FIELDS)));
const STRIP_MAX_DEPTH = 32;

/**
 * A copy of a check result (or of anything else) without the fields that must
 * stay in the main process. Fails closed (OWN-04): it does not need to
 * recognise the check. Every field with a main-only NAME is dropped at any
 * depth, whatever the id says and whether rows is a list, one object or
 * nested lists. Anything nested deeper than a collector can print is dropped.
 */
function stripMainOnly(check) { return stripValue(check, 0); }
function stripValue(v, depth) {
  if (v === null || typeof v !== 'object') return v;
  if (depth > STRIP_MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.map((x) => stripValue(x, depth + 1));
  const out = {};
  for (const k of Object.keys(v)) {
    if (MAIN_ONLY_NAMES.has(k)) continue;
    // defineProperty: a field called "__proto__" stays a plain field.
    Object.defineProperty(out, k, { value: stripValue(v[k], depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Two Windows paths are the same file when their keys are equal (case and slash direction ignored). */
function pathKey(p) {
  if (typeof p !== 'string') return '';
  const s = p.replace(/\//g, '\\');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 92) end -= 1;   // a loop, not /\\+$/: that pattern is slow on a long run of slashes
  return s.slice(0, end).toLowerCase();
}

// ---------------------------------------------------------------------------
// Collector lint: things a collector script must never contain
// ---------------------------------------------------------------------------

// Patterns are case-insensitive and are tested against each line of the script
// with whole-line comments and <# #> blocks removed. A banned word in a
// comment at the END of a code line still trips: reword the comment.
const COLLECTOR_BANS = deepFreeze([
  { id: 'win32-product', re: 'Win32_Product', why: 'Win32_Product makes Windows re-check and repair every installed program and floods the Application log.' },
  { id: 'event-message-text', re: '(?<!Exception)\\.Message\\b', why: 'Event message text is slow to load and is translated on a non-English Windows. Use the event Properties or XML. (Error text is .Exception.Message.)' },
  { id: 'usn-readjournal', re: 'usn\\s+readjournal', why: 'An unfiltered read of the change journal is huge and slow. Not in this slice.' },
  { id: 'registry-write', re: '\\breg(\\.exe)?[\'"]?\\s+(load|unload|add|delete|import|restore|copy|export|save)\\b|\\b(Set|New|Remove|Rename|Clear)-ItemProperty\\b', why: 'Collectors are read-only. They never load a hive, never write to the registry and never export it to a file.' },
  { id: 'file-write', re: '\\b(Remove-Item|New-Item|Set-Content|Add-Content|Clear-Content|Out-File|Tee-Object|Export-Csv|Export-Clixml|Copy-Item|Move-Item|Rename-Item|Set-Acl|Expand-Archive|Compress-Archive)\\b', why: 'Collectors are read-only. The only thing they write is JSON on stdout.' },
  { id: 'system-change', re: '\\b((Stop|Start|Restart|Set|Suspend|Resume|New|Remove)-Service|Stop-Process|Start-Process|Restart-Computer|Stop-Computer|Clear-EventLog|Clear-DnsClientCache|(Set|New|Remove|Enable|Disable)-NetFirewallRule|(Register|Unregister|Enable|Disable|Start|Stop|Set)-ScheduledTask|(Add|Remove)-AppxPackage|(Set|Add|Remove)-MpPreference|Enable-PnpDevice|Disable-PnpDevice)\\b|\\bsc(\\.exe)?\\s+(config|stop|start|delete|create|failure)\\b|\\btaskkill\\b|\\bschtasks(\\.exe)?\\s+/(create|delete|change|run|end)\\b|\\bnetsh\\b.*\\b(add|set|delete|reset)\\b|\\bipconfig(\\.exe)?\\s+/(flushdns|release|renew)', why: 'Collectors change nothing on the PC.' },
  { id: 'network', re: '\\b(Invoke-WebRequest|Invoke-RestMethod|Test-NetConnection|Test-Connection|Start-BitsTransfer|Resolve-DnsName)\\b|Net\\.WebClient|Net\\.Http', why: 'All network I/O happens in the main process, and a scan must not add traffic or DNS-cache entries of its own.' },
  { id: 'elevated-user-path', re: '\\$env:(APPDATA|LOCALAPPDATA|USERPROFILE|TEMP|TMP|USERNAME|HOMEPATH|OneDrive)\\b|\\$HOME\\b|\\bHKCU:|HKEY_CURRENT_USER|GetFolderPath', why: 'These point at the administrator who elevated, not the customer. Use HKEY_USERS\\<SID> and the profile folder passed in.' },
  { id: 'account-by-name', re: '\\bnet1?(\\.exe)?\\s+(localgroup|user)\\b|\\bGet-LocalGroupMember\\b.*-(Group|Name)\\b', why: 'Group and account names are translated. Match accounts by SID.' },
  // Second stage. The three below widen the net for the settings and accounts
  // collectors, which read places where the change is one word away from the read.
  { id: 'read-only-tool', re: '\\bbcdedit(\\.exe)?\\b(?!.*/enum\\b)|\\breagentc(\\.exe)?\\b(?!.*/info\\b)|\\bmanage-bde(\\.exe)?\\b(?!.*-status\\b)|\\bauditpol(\\.exe)?\\b(?!.*/get\\b)|\\bwevtutil(\\.exe)?\\s+(cl|clear-log|sl|set-log|im|um)\\b|\\bvssadmin(\\.exe)?\\s+(delete|resize|create)\\b|\\bwbadmin\\b|\\bnet1?(\\.exe)?\\s+(accounts|share|stop|start|use)\\b|\\bwmic\\b', why: 'These tools are only ever run in their read-only form: bcdedit /enum, reagentc /info, manage-bde -status, auditpol /get. Anything else changes the PC.' },
  { id: 'settings-change', re: '\\b(Enable|Disable|Suspend|Resume|Lock|Unlock|Clear|Add|Remove|Backup)-BitLocker\\w*|\\b(New|Set|Remove|Rename|Enable|Disable)-LocalUser\\b|\\b(Add|Remove)-LocalGroupMember\\b|\\b(New|Set|Remove|Rename)-LocalGroup\\b|\\b(Enable|Disable|Restart|Rename|Set)-NetAdapter\\w*|\\b(Enable|Disable)-ComputerRestore\\b|\\b(Checkpoint|Restore)-Computer\\b|\\bClear-RecycleBin\\b|\\b(Set|New|Remove)-(DnsClient\\w*|NetIPAddress|NetIPInterface|NetRoute|NetFirewallProfile|NetConnectionProfile|SmbServerConfiguration|SmbShare|ProcessMitigation|ExecutionPolicy|WinUserLanguageList|TimeZone|Date)\\b|\\b(Enable|Disable)-(WindowsOptionalFeature|PSRemoting|NetFirewallRule|LocalUser|ScheduledTask)\\b|\\b(Limit|Remove|New|Write)-EventLog\\b|\\bUpdate-MpSignature\\b|\\bStart-MpScan\\b|\\bRemove-MpThreat\\b', why: 'Collectors change no setting, account, network adapter, restore point or log.' },
  { id: 'secret-read', re: 'GetValue\\s*\\([^)]*DefaultPassword|Get-ItemProperty(Value)?\\b.*DefaultPassword|key\\s*=\\s*clear|OA3xOriginalProductKey|DigitalProductId|BackupProductKeyDefault|\\.RecoveryPassword\\b|-protectors\\b|\\bLogin Data\\b|logins\\.json|key[34]\\.db|\\bcmdkey\\b|\\bvaultcmd\\b|\\bGet-StoredCredential\\b|ConvertFrom-SecureString|LsaRetrievePrivateData|\\bGet-Credential\\b', why: 'A secret never leaves PowerShell and is never read at all: no password, Wi-Fi key, product key, recovery key or saved browser password. Report only whether one exists (GetValueNames, never GetValue).' },
]);

/**
 * Lint a collector script's source. Lists the problems; [] means none found.
 * Catches the banned patterns above and any non-ASCII character. It is a
 * safety net, not proof that a script is read-only.
 * @param {string} source
 * @returns {string[]}
 */
function lintCollectorSource(source) {
  const problems = [];
  const text = String(source == null ? '' : source).replace(/<#[\s\S]*?#>/g, (m) => m.replace(/[^\n]/g, ''));
  const bans = COLLECTOR_BANS.map((b) => ({ id: b.id, why: b.why, re: new RegExp(b.re, 'i') }));
  text.split('\n').forEach((raw, i) => {
    const n = i + 1;
    if (/[^\u0009\u000d\u0020-\u007e]/.test(raw)) problems.push('line ' + n + ': non-ascii: .ps1 files are ASCII only (Windows PowerShell 5.1 misreads anything else).');
    if (/^\s*#/.test(raw)) return;
    for (const b of bans) if (b.re.test(raw)) problems.push('line ' + n + ': ' + b.id + ': ' + b.why);
  });
  return problems;
}

module.exports = {
  SCHEMA_VERSION,
  // checks
  CHECK_STATUSES, FAIL_CODES, DATE_SOURCES, SIG_STATUSES,
  TOOLLOG_TOOLS, TOOLLOG_ARTEFACTS, TOOLLOG_MAX_LINES, TOOLLOG_MAX_LINE_CHARS, ZONE_TEXT_MAX_CHARS,
  TEXT_MAX_CHARS, LIST_MAX_ITEMS, ERROR_MAX_CHARS, NOTES_MAX, NOTE_MAX_CHARS,
  FILE_ORIGINS, NEW_FILE_EXTENSIONS, NEW_FILE_EXTENSIONS_NEAR,
  ROWS, MAIN_ONLY_FIELDS, CHECKS, CHECK_IDS, COLLECTORS, COLLECTOR_IDS, SCRIPT_START_ALLOWANCE_MS,
  // second stage: settings and accounts
  STAGE2_CHECK_IDS, ALL_CHECK_IDS, STAGE2_COLLECTOR_IDS, ALL_COLLECTOR_IDS, CHECK_GROUPS,
  MOMENT_SOURCES, ROW_KEYS, SURE_MARKS,
  SETTINGS, SETTING_IDS, SETTING_SCOPES, SETTING_KINDS, SETTING_TEXT_MAX_CHARS, SETTING_BINARY_MAX_BYTES,
  WATCHED_SERVICES, SERVICE_START_CHANGED_EVENT, DEFENDER_EVENT_IDS, SECURITY_CENTER_EVENT, DEVICE_DELETED_EVENT,
  ACCOUNT_EVENT_IDS, SIGNIN_EVENT_IDS, SIGNIN_LOGON_TYPES, REMOTE_SIGNIN_EVENTS, LOG_CLEARED_EVENTS,
  WATCHED_GROUPS, AUDIT_SUBCATEGORIES, EXTENSION_BROWSERS, HOSTS_LINE_MAX_CHARS, EXTENSION_PERMISSIONS_MAX,
  settingsTable, psSettingsTable, settingPath, rowKey, isAnySid,
  // collector input and output
  INPUT_ENV, MODES, DEFAULT_MODE, TOOL_NAME_MAX, TOOL_NAME_MIN, HOST_FIELDS, PROFILE_FIELDS,
  CONTEXT_STATUSES, CONTEXT_PARTS,
  stepLine, parseStep,
  // judgement vocabulary
  IDENTITY_LEVELS, IDENTITY, TIERS, ACCESSIBILITY_KIND, OWNER_LABELS, DEFAULT_OWNER,
  FINDING_STATUSES, FINDING_KINDS, SEVERITIES, REINSTALL_LEVELS, REINSTALL_REASONS,
  // validators
  validateCheck, validateContext, validateCollectorOutput, validateCollectorInput, usableToolName, collectorEnv,
  // helpers
  isIsoUtc, isSid, asArray, failedCheck, errorCode, normaliseCheck, settleChecks, checksWhenScriptFails,
  stripMainOnly, pathKey,
  // collector lint
  COLLECTOR_BANS, lintCollectorSource,
};
