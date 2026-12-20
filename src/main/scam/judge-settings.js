'use strict';

// Scam recovery: judgement for the second-stage checks.
//
// Pure functions, no I/O. Takes the check results of collect-settings.ps1 and
// collect-accounts.ps1 and turns them into findings in the same shape and the
// same five statuses as judge.js, grouped as the approved sample groups them:
// "Security settings", "Damage and lock-in" and "Accounts and network".
// judge.js calls judgeSettings() and adds the findings to its own list, so the
// five tiles still count every row.
//
// Rules that hold everywhere:
//
//   * A check that failed, timed out, was skipped, came back malformed, was cut
//     short or does not reach back to the chosen date is ALWAYS a visible
//     "could not check" row with its reason (CR-01). A "clear" row is only ever
//     built from the parts that came back sound, and names them; a part that
//     did not is named in its own "could not check" row instead.
//   * Timing words follow the evidence. A registry key's last-write time is
//     weak: it is the time of the LAST change to anything in that key. So it
//     is worded "its registry key changed on or after the chosen date (last
//     change <time>)", never "added at <time>". Only an event time, a date
//     Windows wrote into the value itself, a file or folder creation time or
//     an account moment is worded as the time something happened.
//   * Do not cry wolf. Remote Desktop on a Pro edition that was on before the
//     chosen date, another antivirus standing in for Defender, exclusions an
//     installed security product makes for itself, Smart App Control being off
//     (it is off on most PCs), and policies on a PC an organisation looks
//     after (CR-13: "set by an organisation", never "the scammer did this")
//     are all worded and ranked as what they most likely are.
//   * Secrets never reach here as values: the auto-logon password is a
//     present / not present flag (schema.SETTINGS 'autologon.password').
//   * Nothing is logged. Account names, paths and addresses are customer PC
//     facts: they go to the screen and the report on the stick only.
//
// LOCAL EXTENSIONS to the contract (schema.js and actions-schema.js are not
// changed; each is listed in the hand-over):
//   - finding kind 'change' (a setting, account or network change that needs
//     a decision). schema.FINDING_KINDS lists four kinds and has no place for
//     it. 'clear' and 'could-not-check' rows use kind 'check', as judge.js does.
//   - finding.group: a key of schema.CHECK_GROUPS.
//   - finding.offers = [{ actionId, rows: [{ checkId, rowKey }] }], the shape
//     actions.js already reads; finding.actionIds lists the same ids.
//   - date source 'setting-value': a date Windows wrote INTO a registry value
//     (the Windows Update pause start). Not in schema.DATE_SOURCES because no
//     collector writes it: judgement reads it from the value's text.
//   - REINSTALL_REASONS_STAGE2 and REINSTALL_THRESHOLDS_STAGE2 (below): new
//     reinstall reasons, kept out of schema.REINSTALL_REASONS. judge.js looks
//     a reason up in both tables.
//
// NOTHING HERE HAS RUN ON WINDOWS. The rows it reads were written by hand to
// the shapes in schema.js.

const crypto = require('node:crypto');
const S = require('./schema.js');
const A = require('./actions-schema.js');
const SUPPORT = require('./windows-support.json');

// ---------------------------------------------------------------------------
// Tables the owner will tune. Data only.
// ---------------------------------------------------------------------------

/** The groups this file fills, in the sample's order. */
const GROUPS = Object.freeze(['security', 'damage', 'accounts-network']);

const RULES = Object.freeze({
  // Windows Update: a pause of this many days or more is a finding even when
  // it began before the chosen date (Windows' own longest pause is 5 weeks).
  minutesAroundSession: 10,
  // Recycle Bin: this many items deleted within this many minutes is a "bulk deletion".
  bulkDeletion: { items: 20, minutes: 60 },
  // This many failed sign-ins since the chosen date is worth a look.
  failedSignInsAsk: 10,
  // Defender's virus definitions older than this many days, with Defender in charge.
  signatureAgeDaysAsk: 7,
  // Name servers anyone may choose on purpose: shown, never a finding.
  publicResolvers: ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9', '149.112.112.112', '208.67.222.222', '208.67.220.220',
    '94.140.14.14', '94.140.15.15', '2606:4700:4700::1111', '2606:4700:4700::1001', '2001:4860:4860::8888', '2001:4860:4860::8844'],
  // Device classes whose loss stops the customer using the PC (playbook DMG-02).
  devicesThatMatter: ['net', 'keyboard', 'mouse', 'hidclass', 'display', 'media', 'audioendpoint', 'bluetooth', 'camera', 'image'],
  // Browser extension permissions that let an extension read or change every page.
  riskyPermissions: ['<all_urls>', 'http://*/*', 'https://*/*', '*://*/*', 'webrequest', 'webrequestblocking', 'declarativenetrequest', 'debugger', 'proxy', 'nativemessaging', 'cookies', 'management', 'clipboardread'],
  // Chromium install locations (schema browserExtension.installLocation [WEB]): 4 unpacked, 8 from a command line.
  oddInstallLocations: [4, 8],
});

// Security products that make Defender exclusions for themselves, by a word
// in the path. The shop's own antivirus is Emsisoft. FROM MEMORY: bench item
// (record the exclusions each product really adds).
// Fix-and-join (logic ADV2-01): a word here only counts when a product of that
// name is REGISTERED with Security Center on this PC (settings.antivirus), it
// must match a whole word of one folder name ("reset" is not "eset"), and an
// exclusion dated inside the chosen period is never hidden. Remote-support
// names (Syncro, RepairTech, Splashtop) were taken out: they are not
// antivirus, and a stranger's Syncro is exactly what the sample warns about.
const SELF_EXCLUDING_PRODUCTS = Object.freeze(['emsisoft', 'malwarebytes', 'eset', 'bitdefender', 'kaspersky', 'norton', 'avast', 'avg', 'sophos', 'mcafee', 'trend micro', 'webroot', 'f-secure']);

// Names that mean Microsoft Defender in Security Center and its history.
const DEFENDER_NAMES = Object.freeze(['windows defender', 'microsoft defender', 'microsoft defender antivirus', 'windows defender antivirus']);

// Remote-control service names to look for in the safe-mode lists when no
// matcher (identify.js) is handed in. Lower case, matched as a part of the name.
const SAFEBOOT_REMOTE_NAMES = Object.freeze(['supremo', 'anydesk', 'teamviewer', 'rustdesk', 'screenconnect', 'ultraviewer', 'splashtop', 'logmein',
  'aeroadmin', 'ammyy', 'rutserv', 'remoteutilities', 'zohoassist', 'zohours', 'getscreen', 'hoptodesk', 'deskin', 'todesk', 'iperius', 'netsupport', 'tightvnc', 'ultravnc', 'tvnserver', 'winvnc']);

// Built-in accounts by the last part of the SID: never "new" and never a finding for being there.
const BUILT_IN_RIDS = Object.freeze(['500', '501', '503', '504']);

// The watched services that should never be switched off, and the remote ones that should not be on.
const SERVICES_KEEP_ON = Object.freeze(['WinDefend', 'wscsvc', 'SecurityHealthService', 'mpssvc', 'BFE', 'wuauserv', 'UsoSvc', 'WaaSMedicSvc', 'BITS', 'EventLog', 'VSS', 'Schedule']);
const SERVICES_MUST_EXIST = Object.freeze(['mpssvc', 'BFE', 'wuauserv', 'EventLog', 'Schedule']);

// Audit settings whose "nothing recorded" matters: Logon, User Account Management,
// Security Group Management (schema.AUDIT_SUBCATEGORIES; GUIDs from memory).
const AUDIT_THAT_MATTERS = Object.freeze({
  '{0CCE9215-69AE-11D9-BED3-505054503030}': 'sign-ins',
  '{0CCE9235-69AE-11D9-BED3-505054503030}': 'accounts being made, changed or removed',
  '{0CCE9237-69AE-11D9-BED3-505054503030}': 'changes to who is an administrator',
});

// Windows tools a policy can switch off: title and what it means for the customer.
// Settings not listed here are reported with the SETTINGS note.
const LOCKIN_TEXT = Object.freeze({
  'lockin.task-manager': ['Task Manager has been switched off', 'It stops the customer seeing what is running.'],
  'lockin.registry-editor': ['Registry Editor has been switched off', 'It stops anyone looking at or undoing changes to Windows\' settings.'],
  'lockin.lock-workstation': ['Locking the PC has been switched off', 'The customer cannot lock the screen when they step away.'],
  'lockin.change-password': ['Changing the password has been switched off', 'The customer cannot change their own password.'],
  'lockin.fast-user-switching': ['"Switch user" has been hidden', 'The customer cannot switch to another account.'],
  'lockin.display-settings': ['Display settings have been switched off', 'The customer cannot change the screen settings.'],
  'lockin.forced-wallpaper': ['The desktop background is forced', 'A picture is set as the background and cannot be changed.'],
  'lockin.command-prompt': ['Command Prompt has been switched off', 'It stops anyone running commands to look or undo changes.'],
  'lockin.run': ['"Run" has been switched off', 'The customer cannot start programs by name.'],
  'lockin.control-panel': ['Control Panel and Settings have been switched off', 'The customer cannot reach any settings.'],
  'lockin.folder-options': ['Folder Options have been switched off', 'Hidden files cannot be shown.'],
  'lockin.desktop': ['Desktop icons and right-click have been switched off', 'The desktop is blank and does not respond.'],
  'lockin.shut-down': ['Shut down and Restart have been removed', 'The customer cannot turn the PC off from Windows.'],
  'lockin.log-off': ['Sign out has been removed', 'The customer cannot sign out.'],
  'lockin.start-menu-log-off': ['Sign out has been removed from the Start menu', 'The customer cannot sign out from the Start menu.'],
  'lockin.search': ['Search has been switched off', 'The customer cannot search for programs or files.'],
  'lockin.right-click': ['Right-click menus have been switched off', 'Right-clicking does nothing.'],
  'lockin.taskbar-right-click': ['Right-click on the taskbar has been switched off', 'Task Manager cannot be opened from the taskbar.'],
  'lockin.windows-key': ['Windows-key shortcuts have been switched off', 'Shortcuts such as Windows+R do nothing.'],
  'lockin.hide-drives': ['Drives have been hidden', 'Some drives no longer show in This PC.'],
  'lockin.block-drives': ['Drives have been blocked', 'Some drives cannot be opened.'],
  'lockin.taskbar-settings': ['Taskbar settings have been switched off', 'The taskbar cannot be changed.'],
  'lockin.settings-folders': ['Settings have been removed from the Start menu', 'The customer cannot reach Settings from Start.'],
  'lockin.disallow-run': ['Some programs are blocked from starting', 'Windows refuses to start the programs on a list.'],
  'lockin.restrict-run': ['Only listed programs may start', 'Windows refuses to start anything that is not on a list.'],
  'lockin.keyboard-remap': ['Keys have been remapped or switched off', 'Some keys do something else, or nothing. Some PCs come like this from the maker.'],
  'lockin.swap-mouse': ['The mouse buttons have been swapped', 'Left and right click are the other way round. Left-handed people set this on purpose.'],
  'lockin.hide-icons': ['Desktop icons have been hidden', 'The desktop looks empty.'],
  'lockin.screensaver': ['A program is set as the screen saver', 'A screen saver is a program that starts by itself.'],
});
// Lock-in values that people set on purpose: reported only when their key changed on or after the chosen date.
const LOCKIN_ONLY_IF_RECENT = Object.freeze(['lockin.keyboard-remap', 'lockin.swap-mouse', 'lockin.hide-icons', 'lockin.screensaver']);

// The named parts of each group's "clear" row. `headline` parts make the
// title, in this order (the sample's own words); the rest are listed in the
// row as "also checked". Each part names the checks it rests on: it is only
// claimed when all of them came back sound and none of them has a finding
// in this part.
const CLEAR_PARTS = Object.freeze({
  security: {
    headline: ['firewall', 'smartscreen', 'tamper', 'antivirus'],
    labels: { firewall: 'Firewall', smartscreen: 'SmartScreen', tamper: 'tamper protection', antivirus: 'antivirus still installed',
      update: 'Windows Update', uac: 'the "Do you want to allow this app" prompt', services: 'the security and update services',
      defenderevents: 'Defender\'s record of changes', exclusions: 'what Defender is told to ignore', remote: 'Remote Desktop and Remote Assistance',
      defender: 'Defender\'s protection', windows: 'Smart App Control and S mode' },
    order: ['firewall', 'smartscreen', 'tamper', 'antivirus', 'defender', 'exclusions', 'update', 'remote', 'uac', 'services', 'defenderevents', 'windows'],
  },
  damage: {
    headline: ['startup-password', 'deleted-accounts', 'bulk-deletions', 'devices'],
    labels: { 'startup-password': 'No start-up password', 'deleted-accounts': 'no deleted accounts', 'bulk-deletions': 'no bulk file deletions', devices: 'no devices disabled',
      lockin: 'no other Windows tools switched off', blockedtools: 'no programs blocked or swapped', winlogon: 'what runs at sign-in', boot: 'how the PC starts',
      safeboot: 'what may run in safe mode', encryption: 'drive encryption', recovery: 'System Restore and safe-mode settings' },
    sources: { 'bulk-deletions': 'Recycle Bin', devices: 'device list' },
    order: ['startup-password', 'deleted-accounts', 'bulk-deletions', 'devices', 'lockin', 'blockedtools', 'winlogon', 'recovery', 'boot', 'safeboot', 'encryption'],
  },
  'accounts-network': {
    headline: ['new-accounts', 'password-changes'],
    labels: { 'new-accounts': 'No new Windows accounts', 'password-changes': 'no password changes', proxy: 'Proxy', hosts: 'hosts file', dns: 'DNS', extensions: 'browser extensions',
      groups: 'who is an administrator', audit: 'what Windows records', signins: 'sign-ins', remotesignins: 'Remote Desktop sign-ins', logscleared: 'logs wiped',
      autologon: 'signing in without a password', portproxy: 'ports forwarded' },
    unchanged: ['proxy', 'hosts', 'dns', 'extensions'],
    order: ['new-accounts', 'password-changes', 'proxy', 'hosts', 'dns', 'extensions', 'groups', 'signins', 'remotesignins', 'logscleared', 'autologon', 'portproxy', 'audit'],
  },
});
// What a part is called in "For <these>: nothing found in what we checked".
const EMPTY_NOUNS = Object.freeze({
  exclusions: 'what Defender is told to ignore', defenderevents: 'Defender\'s record of changes', antivirus: 'antivirus history',
  devices: 'devices switched off or removed', blockedtools: 'programs blocked or swapped', 'bulk-deletions': 'the Recycle Bin', safeboot: 'what may run in safe mode',
  hosts: 'the hosts file', remotesignins: 'Remote Desktop sign-ins', logscleared: 'wiped logs', portproxy: 'forwarded ports', extensions: 'browser extensions',
  signins: 'sign-ins', dns: 'DNS', 'new-accounts': 'new accounts', 'password-changes': 'password changes',
});

// Which checks each part rests on.
const PART_CHECKS = Object.freeze({
  firewall: ['settings.firewall'], smartscreen: ['settings.smartscreen'], tamper: ['settings.defender'], antivirus: ['settings.antivirus', 'settings.antivirushistory'],
  defender: ['settings.defender'], exclusions: ['settings.exclusions'], update: ['settings.update'], remote: ['settings.remote'], uac: ['settings.uac'],
  services: ['settings.services'], defenderevents: ['settings.defenderevents'], windows: ['settings.windows'],
  'startup-password': ['settings.recovery'], 'deleted-accounts': ['accounts.local'], 'bulk-deletions': ['settings.recyclebin'], devices: ['settings.devices'],
  lockin: ['settings.lockin'], blockedtools: ['settings.blockedtools'], winlogon: ['settings.winlogon'], recovery: ['settings.recovery'], boot: ['settings.boot'],
  safeboot: ['settings.safeboot'], encryption: ['settings.encryption'],
  'new-accounts': ['accounts.local'], 'password-changes': ['accounts.local'], proxy: ['accounts.proxy'], hosts: ['accounts.hosts'], dns: ['accounts.dns'],
  extensions: ['accounts.extensions'], groups: ['accounts.groups'], audit: ['accounts.audit'], signins: ['accounts.signins'], remotesignins: ['accounts.remotesignins'],
  logscleared: ['accounts.logscleared'], autologon: ['accounts.autologon'], portproxy: ['accounts.portproxy'],
});

// ---------------------------------------------------------------------------
// "Should Windows be reinstalled?": the reasons these checks can show
// (critic.md CR-02). Same style as schema.REINSTALL_REASONS: a stable id, the
// level and the sentence that is printed. judge.js looks reasons up here as
// well as in the contract. Raising the advice is free; lowering it needs a
// typed reason (judge.overrideReinstall, unchanged).
//
// Two CR-02 grounds these checks show already have a contract reason, and are
// raised with it, pointing at the findings, rather than given a second id:
//   'logs-cleared'     a Security or System log cleared in the period
//   'deep-persistence' a boot or safe-mode change, or a remote tool allowed in safe mode
// and 'protection-off-and-unknown-program' gets its fact (protectionOff) from
// the scan as well as from the technician.
// ---------------------------------------------------------------------------
const REINSTALL_REASONS_STAGE2 = Object.freeze({
  'new-or-hidden-admin-account': { level: 'recommend', note: 'An administrator account was made, or an account was made an administrator, in the period, or an administrator account is hidden from the sign-in screen.' },
  'exclusion-holds-unknown-program': { level: 'recommend', note: 'Microsoft Defender was told to ignore a folder or program, and a program we cannot identify is in it.' },
  'debugger-or-shell-replaced': { level: 'recommend', note: 'A program is set to start in place of another (a "debugger"), or Windows\' desktop or sign-in program has been replaced.' },
  'windows-out-of-support': { level: 'offer', note: 'This version of Windows no longer gets security updates. Reinstalling the same version would not fix that: update it to a supported version, enrol it in Extended Security Updates where that is offered, or replace the PC.' },
});

// The thresholds for the reasons above. The owner's to set: no public body
// publishes them (CR-02). judge.js merges these under its own table.
const REINSTALL_THRESHOLDS_STAGE2 = Object.freeze({
  // An administrator account made in the period, or made an administrator in it, recommends.
  newAdminAccountRecommends: true,
  // An enabled administrator account hidden from the sign-in screen recommends even when
  // it cannot be dated (it may be older than the scam).
  hiddenAdminRecommends: true,
  // A Security or System log cleared in the period raises 'logs-cleared'.
  logsClearedFromScan: true,
  // Defender switched off now (with nothing in its place), switched off in the period, or an
  // exclusion added in the period, sets the protectionOff fact.
  protectionOffFromScan: true,
  // ...and an exclusion whose registry key only "changed on or after" the date counts for it too.
  exclusionPossiblyInsideCounts: true,
  // A debugger set on a program, a silent-exit monitor, or a replaced shell or Userinit recommends.
  debuggerOrShellRecommends: true,
  // A boot or safe-mode change, or a remote tool allowed to run in safe mode, raises 'deep-persistence'.
  deepPersistenceFromScan: true,
  // Windows out of support raises 'windows-out-of-support' at its table level (offer).
  windowsOutOfSupportCounts: true,
  // Anything worded "set by an organisation" never raises a reason.
  organisationCounts: false,
});

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const lower = (s) => (typeof s === 'string' ? s.replace(/\//g, '\\').toLowerCase() : '');
const leaf = (p) => { const s = lower(p).replace(/^"+|"+$/g, ''); const i = s.lastIndexOf('\\'); return i === -1 ? s : s.slice(i + 1); };
const toMs = (utc) => (S.isIsoUtc(utc) ? Date.parse(utc) : null);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEV = { action: 3, ask: 2, info: 1 };
const lowerSev = (s) => (s === 'action' ? 'ask' : 'info');
const shortHash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const listText = (items) => (items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);
const plural = (n, one, many) => (n === 1 ? 'one ' + one : n + ' ' + many);
const cut = (s, n) => { const t = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '\u2026' : t; };
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function usableOffset(v) {
  return Number.isInteger(v) && v >= -720 && v <= 840 ? v : null;
}

// Fix-and-join (logic ADV2-12): the offset a PC reports is today's offset.
// A time from the other side of a clock change needs the zone's rules. Only
// zones that change their clocks at 01:00 UTC on the last Sunday of March and
// October (the UK and EU rule) are known here; Windows zone ids from memory
// [VERIFY on the bench]. Any other zone, or no zone, keeps today's offset for
// every time, as before: the offset alone cannot tell the UK from a zone that
// never changes its clocks.
const EU_RULE_ZONES = Object.freeze(['GMT Standard Time', 'W. Europe Standard Time', 'Romance Standard Time', 'Central Europe Standard Time', 'Central European Standard Time']);
function lastSundayAt1Utc(year, month) {
  const last = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, last.getUTCDate() - last.getUTCDay(), 1);
}
function euSummer(ms) {
  const y = new Date(ms).getUTCFullYear();
  return ms >= lastSundayAt1Utc(y, 2) && ms < lastSundayAt1Utc(y, 9);
}
/**
 * The offset to show times in: a number (or null for UTC), or, for a zone
 * with known rules, a function from a UTC time to that day's offset.
 */
function zoneOffset(offset, timeZoneId, scanMs) {
  if (offset === null || scanMs === null || !EU_RULE_ZONES.includes(timeZoneId)) return offset;
  const standard = offset - (euSummer(scanMs) ? 60 : 0);
  return (utc) => { const t = toMs(utc); return t === null ? offset : standard + (euSummer(t) ? 60 : 0); };
}
const offsetAt = (offset, utc) => (typeof offset === 'function' ? offset(utc) : offset);

/** "10 Dec, 14:31" in the PC's own time (with "(UTC)" when the offset is not known). */
function fmtTime(utc, offset) {
  const t = toMs(utc);
  if (t === null) return 'an unknown time';
  const off = offsetAt(offset, utc);
  const d = new Date(t + (off === null ? 0 : off * 60000));
  const two = (n) => String(n).padStart(2, '0');
  return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ', ' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + (off === null ? ' (UTC)' : '');
}
/** "Sat 12 Dec" in the PC's own time. */
function fmtDay(utc, offset) {
  const t = toMs(utc);
  if (t === null) return 'an unknown day';
  const off = offsetAt(offset, utc);
  const d = new Date(t + (off === null ? 0 : off * 60000));
  return DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
}
/** "12 Dec" in the PC's own time. */
function fmtShortDay(utc, offset) {
  const t = toMs(utc);
  if (t === null) return 'an unknown day';
  const off = offsetAt(offset, utc);
  const d = new Date(t + (off === null ? 0 : off * 60000));
  return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
}
/** "13 October 2026" from a table date "2026-10-13". */
function fmtTableDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return 'an unknown date';
  return Number(m[3]) + ' ' + MONTHS_LONG[Number(m[2]) - 1] + ' ' + m[1];
}

// ---------------------------------------------------------------------------
// Dates and timing
// ---------------------------------------------------------------------------

// How much a date can be leaned on. 'firm' = when it happened; 'weak' = the
// last change to a registry key (or a file) that holds it; 'moment' = a fact
// in its own right (a password set), never an arrival date.
const STRENGTH = Object.freeze({
  'event-time': 'firm', 'setting-value': 'firm', 'file-created': 'firm', 'folder-created': 'firm',
  'reg-key-lastwrite': 'weak', 'file-modified': 'weak',
  'password-set': 'moment', 'account-last-logon': 'moment', 'recycle-deleted': 'moment', 'extension-installed': 'moment',
});

/**
 * When something was set, from its dates, compared with the chosen date.
 *   inside           a firm date (or moment) on or after the chosen date
 *   possibly-inside  only a weak date on or after it: "changed on or after"
 *   before           a date before it (for a key's last write: nothing in the key
 *                    has changed since, so the value was already there)
 *   unknown          no usable date
 * @returns {{timing: string, utc: string|null, source: string|null, strength: string|null, dates: object[]}}
 */
function timingOf(dates, ctx) {
  const list = [];
  for (const d of Array.isArray(dates) ? dates : []) {
    if (!plain(d) || !S.isIsoUtc(d.utc) || typeof d.source !== 'string' || !own(STRENGTH, d.source)) continue;
    const t = Date.parse(d.utc);
    // A date after the scan is not believed.
    if (ctx.scanMs !== null && t > ctx.scanMs + 5 * 60000) continue;
    list.push({ utc: d.utc, source: d.source, strength: STRENGTH[d.source], ms: t });
  }
  list.sort((a, b) => a.ms - b.ms);
  const out = (timing, d) => ({ timing, utc: d ? d.utc : null, source: d ? d.source : null, strength: d ? d.strength : null, dates: list.map((x) => ({ utc: x.utc, source: x.source, strength: x.strength })) });
  const before = list.filter((d) => d.ms < ctx.sinceMs && d.strength !== 'moment');
  if (before.length) return out('before', before[0]);
  const firm = list.filter((d) => d.strength !== 'weak' && d.ms >= ctx.sinceMs);
  if (firm.length) return out('inside', firm[0]);
  const weak = list.filter((d) => d.strength === 'weak' && d.ms >= ctx.sinceMs);
  if (weak.length) return out('possibly-inside', weak[weak.length - 1]);
  return out('unknown', null);
}

/**
 * Fix-and-join (logic ADV2-05): the timing of a finding that rests on several
 * rows (several policy values). Each row is dated on its own, and "inside"
 * beats "possibly inside", which beats "before": one old value must not make
 * a newly set one read "already like this before the chosen date".
 */
function timingOfRows(rows, ctx) {
  const list = (Array.isArray(rows) ? rows : []).map((r) => timingOf(r && r.dates, ctx));
  const all = list.flatMap((t) => t.dates);
  const pick = (timing, latest) => {
    const xs = list.filter((t) => t.timing === timing).sort((a, b) => Date.parse(a.utc) - Date.parse(b.utc));
    return xs.length ? Object.assign({}, latest ? xs[xs.length - 1] : xs[0], { dates: all }) : null;
  };
  return pick('inside', false) || pick('possibly-inside', true) || pick('before', false) || { timing: 'unknown', utc: null, source: null, strength: null, dates: all };
}

/** Is a firm time inside one of the remote sessions (with a few minutes' margin)? null when it cannot be shown. */
function inSession(utc, ctx) {
  const t = toMs(utc);
  if (t === null || !ctx.sessions.length) return null;
  const m = RULES.minutesAroundSession * 60000;
  return ctx.sessions.some((s) => t >= s.from - m && t <= s.to + m);
}

/**
 * The sentence that says when, in words the evidence supports.
 * @param {object} tm      timingOf()
 * @param {string} verb    for a firm date: "Added", "Paused", "Set" ...
 */
function whenSentence(tm, verb, ctx) {
  if (tm.timing === 'inside') {
    const during = inSession(tm.utc, ctx) === true;
    return verb + ' ' + fmtTime(tm.utc, ctx.offset) + (during ? ', during the remote session.' : '.');
  }
  if (tm.timing === 'possibly-inside') return 'Its registry key changed on or after the chosen date (last change ' + fmtTime(tm.utc, ctx.offset) + '), so this was set then or earlier.';
  if (tm.timing === 'before') return 'It was already like this before the chosen date.';
  return 'When this was set cannot be told from this PC.';
}

// ---------------------------------------------------------------------------
// Windows support status (CR-05)
// ---------------------------------------------------------------------------

/**
 * Whether this Windows still gets security updates, from windows-support.json.
 * A build or edition that is not in the table is 'unknown' ("could not tell"),
 * never 'supported'.
 * @param {object|null} row  the settings.windows row
 * @param {string} nowUtc   when the scan ran
 * @param {object} [table]  defaults to windows-support.json (tests pass their own)
 * @returns {{status: 'supported'|'ended'|'esu-only'|'unknown', name: string|null, version: string|null, endOfUpdates: string|null,
 *            esuUntil: string|null, sentence: string, advice: string|null, source: string|null, checkedOn: string}}
 */
function windowsSupport(row, nowUtc, table) {
  const tb = plain(table) ? table : SUPPORT;
  const checkedOn = tb.checkedOn;
  const unknown = (sentence, name) => ({ status: 'unknown', name: name || null, version: null, endOfUpdates: null, esuUntil: null, sentence, advice: null, source: null, checkedOn });
  if (!plain(row) || !Number.isInteger(row.build)) return unknown('We could not tell which version of Windows this is, so we cannot say whether it still gets security updates.');
  const major = row.build >= 22000 ? 11 : row.build >= 10240 ? 10 : null;
  if (!major) return unknown('We could not tell whether this version of Windows still gets security updates (build ' + row.build + ').');
  const edition = typeof row.editionId === 'string' ? row.editionId : '';
  if (!tb.homeProEditions.includes(edition)) {
    return unknown('We could not tell whether this Windows still gets security updates: our table holds the dates for Home and Pro only, and this is ' + (edition ? 'the "' + cut(edition, 40) + '" edition' : 'an edition Windows did not name') + '.', 'Windows ' + major);
  }
  const v = tb.versions.find((x) => x.build === row.build && x.windows === major);
  if (!v) return unknown('We could not tell whether this version of Windows still gets security updates: build ' + row.build + ' is not in our table (checked ' + fmtTableDate(checkedOn) + ').', 'Windows ' + major);
  const name = 'Windows ' + major + ' ' + v.version;
  const now = toMs(nowUtc);
  const ended = (ymd) => now !== null && now > Date.parse(ymd + 'T23:59:59Z');
  const base = { name, version: v.version, endOfUpdates: v.endOfUpdates, esuUntil: v.esu ? v.esu.until : null, source: v.source, checkedOn };
  if (now === null) return Object.assign(base, { status: 'unknown', sentence: 'We could not tell whether ' + name + ' still gets security updates, because the scan time is not known.', advice: null });
  if (!ended(v.endOfUpdates)) {
    return Object.assign(base, { status: 'supported', sentence: name + ' is still getting security updates.', advice: null, untilText: 'Security updates for it end on ' + fmtTableDate(v.endOfUpdates) + '.' });
  }
  if (v.esu && !ended(v.esu.until)) {
    return Object.assign(base, {
      status: 'esu-only',
      sentence: name + ' stopped getting free security updates on ' + fmtTableDate(v.endOfUpdates) + '. It still gets them until ' + fmtTableDate(v.esu.until) + ' only if it is enrolled in Extended Security Updates, and we could not tell from this PC whether it is.',
      advice: 'Look in Settings, Windows Update: it says there whether the PC is enrolled. Enrolling needs an administrator Microsoft account on the PC.',
    });
  }
  const advice = major === 11
    ? 'Windows 11 can take the free update to a newer version in Settings, Windows Update, if the PC is able to.'
    : v.version === '22H2' ? 'Windows 10 no longer gets updates at all. Upgrade to Windows 11 if the PC can take it, or replace the PC.'
      : 'Update it to Windows 10 22H2 first to be able to enrol in Extended Security Updates, upgrade to Windows 11 if the PC can take it, or replace the PC.';
  return Object.assign(base, { status: 'ended', sentence: 'This version of Windows stopped getting security updates on ' + fmtTableDate(v.esu && ended(v.esu.until) ? v.esu.until : v.endOfUpdates) + '.', advice });
}

// ---------------------------------------------------------------------------
// The main function
// ---------------------------------------------------------------------------

/**
 * Judge the second-stage checks.
 *
 * @param {object} input
 * @param {object[]} input.checks       check results (any; only second-stage ids are read)
 * @param {string} input.sinceUtc       the chosen date
 * @param {string} [input.scanUtc]      when the scan ran
 * @param {number} [input.utcOffsetMinutes]  the PC's offset from UTC, for the times people read
 * @param {boolean|null} [input.workPc] the technician's answer: the PC is used for work or a business
 * @param {string} [input.jobStartUtc]  when this job began: events from then on are the app's own footprint
 * @param {{startUtc: string, endUtc: string}[]} [input.sessions]  remote sessions that were not ours
 * @param {object[]} [input.programs]   judge.js 'new-program' findings (path, signature, present, status)
 * @param {string[]} [input.expectedChecks]  more second-stage check ids to expect
 * @param {object} [input.matcher]      judge's matcher (identify.js); used for the safe-mode list
 * @returns {{findings: object[], facts: object, windows: object, checks: {all: number, expected: number, looked: number}, problems: string[]}}
 */
function judgeSettings(input) {
  const inp = plain(input) ? input : {};
  if (!S.isIsoUtc(inp.sinceUtc)) throw new TypeError('judgeSettings: sinceUtc must be an ISO UTC date');
  const ctx = {
    sinceMs: Date.parse(inp.sinceUtc),
    scanMs: toMs(inp.scanUtc),
    jobStartMs: toMs(inp.jobStartUtc),
    offset: zoneOffset(usableOffset(inp.utcOffsetMinutes), typeof inp.timeZoneId === 'string' ? inp.timeZoneId : null, toMs(inp.scanUtc)),
    sessions: (Array.isArray(inp.sessions) ? inp.sessions : []).map((s) => ({ from: toMs(s && s.startUtc), to: toMs(s && s.endUtc) })).filter((s) => s.from !== null && s.to !== null && s.to >= s.from),
  };
  const problems = [];
  const programs = (Array.isArray(inp.programs) ? inp.programs : []).filter((p) => plain(p) && typeof p.path === 'string' && p.path);

  // ---- 1. The checks ------------------------------------------------------
  const byId = new Map();
  const state = new Map();
  for (const raw of S.asArray(inp.checks)) {
    if (!plain(raw) || typeof raw.id !== 'string' || !S.STAGE2_CHECK_IDS.includes(raw.id)) continue;
    if (byId.has(raw.id)) { state.set(raw.id, 'doubled'); continue; }
    const c = S.normaliseCheck(raw);
    byId.set(c.id, c);
    state.set(c.id, S.validateCheck(c).length ? 'malformed' : 'sound');
  }
  const expectSet = new Set();
  for (const id of byId.keys()) for (const x of S.COLLECTORS[S.CHECKS[id].collector].checks) expectSet.add(x);
  for (const id of Array.isArray(inp.expectedChecks) ? inp.expectedChecks : []) if (S.STAGE2_CHECK_IDS.includes(id)) expectSet.add(id);
  const expected = S.STAGE2_CHECK_IDS.filter((id) => expectSet.has(id));
  for (const id of expected) if (!byId.has(id)) state.set(id, 'missing');
  const sound = (id) => state.get(id) === 'sound';
  const rowsOf = (id) => (sound(id) && Array.isArray(byId.get(id).rows) ? byId.get(id).rows : []);
  // Looked properly: sound, ok or empty, not cut short, and reaching back where it has a reach.
  const looked = (id) => {
    if (!sound(id)) return false;
    const c = byId.get(id);
    if (c.status !== 'ok' && c.status !== 'empty') return false;
    if (c.truncated === true) return false;
    const def = S.CHECKS[id];
    if (def.coverage) { const from = toMs(c.coverageFrom); if (from === null || from > ctx.sinceMs) return false; }
    return true;
  };
  const settingRows = (id) => rowsOf(id).filter((r) => plain(r) && typeof r.settingId === 'string');
  const settingOf = (checkId, settingId) => settingRows(checkId).filter((r) => r.settingId === settingId);
  const present = (r) => !!r && r.present === true;
  const isOn = (r) => {
    if (!present(r)) return false;
    if (r.valueKind === 'dword' || r.valueKind === 'qword') return typeof r.number === 'number' && r.number !== 0;
    if (r.valueKind === 'binary' || r.valueKind === 'other') return true;
    return typeof r.text === 'string' && r.text.trim() !== '' && r.text.trim() !== '0';
  };
  const numberIs = (r, n) => present(r) && typeof r.number === 'number' && r.number === n;

  const accounts = rowsOf('accounts.local');
  // Fix-and-join (logic ADV2-04): only the technician's "used for work" answer
  // makes this an organisation's PC. A work or school account is not enough:
  // anyone in the family can sign in with a school account. No collector reads
  // a domain or Entra join state yet (bench and wiring item). And a value dated
  // inside the chosen period is never put down to an organisation (orgFor).
  const organisation = inp.workPc === true;
  const orgFor = (tm) => organisation && !(tm && tm.timing === 'inside');
  const orgWhy = 'This PC looks like one an organisation looks after (the customer said it is used for work)'
    + ', and organisations set this kind of policy themselves. Ask their IT before changing it.';

  // ---- 2. Findings ---------------------------------------------------------
  const findings = [];
  const usedParts = new Set();        // clear-row parts that a finding speaks for
  const facts = {};

  /**
   * Add a 'change' finding.
   * @param {object} f  id, group, part, title, why[], severity, tm (timingOf), checkIds, rows ([{checkId,row}] for offers),
   *                    actionId, policy (bool: a policy value), fixByHand, reinstall [ids], extra
   */
  function addChange(f) {
    const policyOnOrgPc = !!f.policy && orgFor(f.tm);
    let sev = f.severity;
    if (f.tm && f.tm.timing === 'before' && !f.keepSeverity) sev = lowerSev(sev);
    if (policyOnOrgPc) sev = 'info';
    const offers = [];
    if (f.actionId && Array.isArray(f.rows) && f.rows.length) {
      const refs = [];
      for (const r of f.rows) { const k = S.rowKey(r.checkId, r.row); if (k !== null) refs.push({ checkId: r.checkId, rowKey: k }); }
      if (refs.length === f.rows.length && refs.length <= 20) offers.push({ actionId: f.actionId, rows: refs });
    }
    const why = (f.why || []).filter((x) => typeof x === 'string' && x);
    if (policyOnOrgPc) why.push(orgWhy);
    const tm = f.tm || { timing: 'unknown', utc: null, source: null, strength: null, dates: [] };
    const id = f.id.length > 300 ? f.id.slice(0, 280) + ':' + shortHash(f.id) : f.id;
    if (f.part) usedParts.add(f.part);
    // Fix-and-join (logic ADV2-23): the setting ids a finding rests on, so the
    // report can name the thing ("Task Manager switched off") and not only the check.
    const settingIds = Array.from(new Set((Array.isArray(f.rows) ? f.rows : []).map((r) => r && r.row && r.row.settingId)
      .concat(f.id.startsWith('change:') && own(S.SETTINGS, f.id.slice(7)) ? [f.id.slice(7)] : []).filter((x) => typeof x === 'string' && own(S.SETTINGS, x))));
    findings.push(Object.assign({
      id,
      kind: 'change',
      group: f.group,
      title: policyOnOrgPc ? f.title + ' (set by an organisation)' : f.title,
      status: 'needs-decision',
      severity: sev,
      severityFrom: { timing: tm.timing, duringSession: tm.timing === 'inside' ? inSession(tm.utc, ctx) : null, organisation: policyOnOrgPc },
      why,
      when: { timing: tm.timing, utc: tm.utc, source: tm.source, strength: tm.strength },
      dates: tm.dates,
      duringSession: tm.timing === 'inside' ? inSession(tm.utc, ctx) : null,
      organisation: policyOnOrgPc,
      offers,
      actionIds: offers.map((o) => o.actionId),
      fixByHand: offers.length ? null : (f.fixByHand || 'There is no fix for this from here yet: change it by hand, or leave it with a reason.'),
      reinstall: policyOnOrgPc && !REINSTALL_THRESHOLDS_STAGE2.organisationCounts ? [] : (f.reinstall || []).slice(),
      evidence: [],
      checkId: f.checkIds[0],
      checkIds: f.checkIds.slice(),
      settingIds,
    }, f.extra || {}));
  }
  const settingTm = (rows) => timingOfRows(rows, ctx);
  const fixRows = (checkId, rows, actionId) => rows.filter((r) => { const x = A.settingFix(r); return x.fix && x.fix.action === actionId; }).map((row) => ({ checkId, row }));
  const isPolicy = (settingId) => S.SETTINGS[settingId].key.toLowerCase().includes('\\policies\\');

  // --- Windows itself (support, Smart App Control, S mode) ---
  const winRow = rowsOf('settings.windows')[0] || null;
  const support = sound('settings.windows') && winRow ? windowsSupport(winRow, inp.scanUtc || null) : windowsSupport(null, inp.scanUtc || null);
  const winSound = sound('settings.windows') && !!winRow;
  if (winSound && (support.status === 'ended' || support.status === 'esu-only')) {
    addChange({
      id: 'change:windows-support', group: 'security', part: null, checkIds: ['settings.windows'],
      title: support.status === 'ended' ? 'This version of Windows no longer gets security updates' : support.name + ' gets security updates only with Extended Security Updates',
      why: [support.sentence, support.advice], severity: support.status === 'ended' ? 'action' : 'ask', keepSeverity: true,
      fixByHand: support.advice, reinstall: support.status === 'ended' ? ['windows-out-of-support'] : [],
      extra: { windowsSupport: support },
    });
  }
  if (winSound) {
    const ciTm = timingOf(winRow.dates, ctx);
    if (winRow.smartAppControl === 'off' && (ciTm.timing === 'inside' || ciTm.timing === 'possibly-inside')) {
      addChange({
        id: 'change:smart-app-control', group: 'security', part: 'windows', checkIds: ['settings.windows'], title: 'Smart App Control is off',
        why: ['The setting that holds Smart App Control and S mode changed on or after the chosen date (last change ' + fmtTime(ciTm.utc, ctx.offset) + '). It is off on most PCs, so this may mean nothing.',
          'It cannot be switched back on from here. On a fully updated PC it can be switched on again in Windows Security; never switch it off to run our tools.'],
        severity: 'ask', tm: ciTm, keepSeverity: true,
      });
    }
  }

  // --- Antivirus and Defender ---
  const products = rowsOf('settings.antivirus');
  const isDefenderName = (n) => DEFENDER_NAMES.includes(lower(n).trim());
  // Security Center's productState: the second byte from the top says on (0x1x) [OWN; VERIFY].
  const productOn = (p) => typeof p.productState === 'number' && ((p.productState >> 12) & 0xF) === 1;
  const others = products.filter((p) => !isDefenderName(p.displayName));
  // Fix-and-join (logic ADV2-03): a product Windows first heard from inside the
  // chosen period may be the scammer's "antivirus". It is a finding to ask
  // about, and it never stands in for Defender in a clear row.
  const historyRows = rowsOf('settings.antivirushistory');
  const firstHeard = (name) => {
    const h = historyRows.filter((x) => plain(x) && lower(x.productName).trim() === lower(name).trim());
    const ds = h.flatMap((x) => x.dates || []).filter((d) => d && S.isIsoUtc(d.utc)).map((d) => d.utc).sort();
    return ds.length ? ds[0] : null;
  };
  const arrivedInPeriod = (p) => { const t = toMs(firstHeard(p.displayName)); return t !== null && t >= ctx.sinceMs; };
  const otherActiveAll = others.filter(productOn);
  const otherActive = otherActiveAll.filter((p) => !arrivedInPeriod(p));
  const defRow = rowsOf('settings.defender')[0] || null;
  const passive = !!defRow && (/passive/i.test(String(defRow.runningMode || '')) || otherActiveAll.length > 0);
  const defenderInCharge = !!defRow && defRow.statusRead === true && !passive;
  if (sound('settings.defender') && defRow) {
    if (defRow.statusRead === true) {
      if (defenderInCharge && (defRow.antivirusEnabled === false || defRow.realTimeProtection === false || defRow.prefRealTimeOff === true)) {
        addChange({ id: 'change:defender-off', group: 'security', part: 'defender', checkIds: ['settings.defender'], title: defRow.antivirusEnabled === false ? 'Microsoft Defender is switched off' : 'Defender\'s real-time protection is off',
          why: ['No other antivirus is protecting this PC in its place, so programs are not checked as they arrive.'], severity: 'action', keepSeverity: true,
          fixByHand: 'Switch it back on in Windows Security, Virus and threat protection.' });
        facts.protectionOffNow = true;
      }
      // Fix-and-join (logic ADV2-02): Defender stood down (passive) with no other
      // antivirus switched on in its place means nothing is protecting the PC.
      if (passive && !otherActiveAll.length) {
        addChange({ id: 'change:defender-passive', group: 'security', part: 'defender', checkIds: ['settings.defender', 'settings.antivirus'], title: 'Nothing is protecting this PC from viruses',
          why: ['Microsoft Defender is standing down (passive mode) as if another antivirus were in charge, but no other antivirus is switched on.'], severity: 'action', keepSeverity: true,
          fixByHand: 'Remove what put Defender in passive mode, or install and switch on an antivirus, then check Windows Security.' });
        facts.protectionOffNow = true;
      }
      if (defRow.policyDisableAntiSpyware === 1 || defRow.policyRealTimeOff === 1) {
        addChange({ id: 'change:defender-policy', group: 'security', part: 'defender', checkIds: ['settings.defender'], title: 'A policy switches Microsoft Defender off',
          why: ['A Windows policy tells Defender not to protect this PC' + (otherActive.length ? ', although ' + otherActive[0].displayName + ' is protecting it.' : '.')], severity: otherActive.length ? 'ask' : 'action', policy: true,
          fixByHand: 'Remove the policy by hand (HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows Defender), then check Windows Security.' });
      }
      if (defenderInCharge && defRow.tamperProtection === false) {
        addChange({ id: 'change:tamper-off', group: 'security', part: 'tamper', checkIds: ['settings.defender'], title: 'Defender\'s tamper protection is off',
          why: ['With it off, a program can switch Defender\'s protection off without being stopped.'], severity: 'ask', fixByHand: 'Switch it on in Windows Security, Virus and threat protection settings.' });
      }
      if (defenderInCharge && typeof defRow.signatureAgeDays === 'number' && defRow.signatureAgeDays > RULES.signatureAgeDaysAsk) {
        addChange({ id: 'change:defender-out-of-date', group: 'security', part: 'defender', checkIds: ['settings.defender'], title: 'Defender\'s virus list is ' + defRow.signatureAgeDays + ' days old',
          why: ['Defender has not been able to update its list of known threats. Windows Update may be paused or blocked.'], severity: 'ask', fixByHand: 'Run "Check for updates" in Windows Security.' });
      }
      if (defRow.policyHideExclusions === 1) {
        addChange({ id: 'change:exclusions-hidden', group: 'security', part: 'exclusions', checkIds: ['settings.defender', 'settings.exclusions'], title: 'Defender is set to hide what it ignores',
          why: ['A policy hides Defender\'s list of exclusions, even from an administrator. The exclusions still apply.'], severity: 'action', policy: true,
          fixByHand: 'Remove the policy value HideExclusionsFromLocalAdmins by hand, then scan again.' });
      }
    } else if (!otherActive.length) {
      // Not an "off" and not a "fine": a could-not-check row of its own (added in section 3).
      facts.defenderNotRead = true;
    }
  }
  if (sound('settings.antivirushistory') && sound('settings.antivirus')) {
    const nowNames = new Set(products.map((p) => lower(p.displayName).trim()));
    for (const h of rowsOf('settings.antivirushistory')) {
      const name = lower(h.productName).trim();
      if (isDefenderName(name) || nowNames.has(name)) continue;
      const last = (h.dates || []).filter((d) => d && S.isIsoUtc(d.utc)).map((d) => d.utc).sort().pop() || null;
      const lastMs = toMs(last);
      if (lastMs !== null && lastMs < ctx.sinceMs) continue;     // gone before the chosen date
      const tm = last ? { timing: 'inside', utc: last, source: 'event-time', strength: 'firm', dates: (h.dates || []).map((d) => ({ utc: d.utc, source: d.source, strength: 'firm' })) } : null;
      addChange({ id: 'change:antivirus-removed:' + name, group: 'security', part: 'antivirus', checkIds: ['settings.antivirushistory', 'settings.antivirus'], title: cut(h.productName, 80) + ' is no longer installed',
        why: [last ? 'Windows last heard from it on ' + fmtTime(last, ctx.offset) + '. It is no longer registered.' : 'It is no longer registered with Windows.',
          'The customer\'s subscription may still be paid up, so it can be put back.'], severity: 'action', tm, fixByHand: 'Reinstall it from the maker\'s website with the customer\'s account.' });
    }
  }

  for (const p of others.filter(arrivedInPeriod)) {
    const tm = timingOf([{ utc: firstHeard(p.displayName), source: 'event-time' }], ctx);
    addChange({ id: 'change:antivirus-new:' + lower(p.displayName).trim(), group: 'security', part: 'antivirus', checkIds: ['settings.antivirus', 'settings.antivirushistory'],
      title: cut(p.displayName, 80) + ' first appeared in the period',
      why: [whenSentence(tm, 'Windows first heard from it', ctx), 'Check that the customer chose it. Fake antivirus programs are a common part of these scams.'],
      severity: 'ask', tm, keepSeverity: true, fixByHand: 'If the customer did not choose it, remove it in Settings, Apps, and switch Defender back on.' });
  }

  // --- Defender exclusions ---
  const defEvents = rowsOf('settings.defenderevents').filter((e) => !(ctx.jobStartMs !== null && e.dates && e.dates.some((d) => toMs(d.utc) >= ctx.jobStartMs)));
  const KIND_KEY = { path: 'paths', process: 'processes', extension: 'extensions', ip: 'ipaddresses' };
  const words = (t) => ' ' + String(t).replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const registered = others.filter((p) => !arrivedInPeriod(p));
  const productWords = Array.from(new Set(registered.flatMap((p) => {
    const n = lower(p.displayName);
    return SELF_EXCLUDING_PRODUCTS.filter((w) => words(n).includes(words(w))).concat([n.split(/\s+/)[0]].filter((w) => w && w.length >= 3));
  })));
  const wordInFolders = (v) => v.split('\\').some((part) => productWords.some((w) => words(part).includes(words(w))));
  const productDirs = registered.flatMap((p) => [p.productExe, p.reportingExe]).filter((x) => typeof x === 'string' && x).map((x) => lower(x).slice(0, lower(x).lastIndexOf('\\') + 1)).filter(Boolean);
  let selfExclusions = 0;
  for (const r of rowsOf('settings.exclusions')) {
    const value = String(r.value);
    const v = lower(value);
    const ev = defEvents.filter((e) => e.eventId === 5007 && lower(e.newValue).includes('\\exclusions\\' + KIND_KEY[r.kind] + '\\' + v));
    const tm = timingOf((r.dates || []).concat(ev.flatMap((e) => e.dates || [])), ctx);
    const mine = wordInFolders(v) || productDirs.some((d) => v.startsWith(d));
    if (mine && tm.timing !== 'inside') { selfExclusions += 1; continue; }
    const folder = r.kind === 'path' ? (v.endsWith('\\') ? v : v + '\\') : null;
    const holds = programs.filter((p) => p.status !== 'fixed' && (folder ? lower(p.path).startsWith(folder) || lower(p.path) === v : r.kind === 'process' ? leaf(p.path) === leaf(v) : false));
    const unknownInside = holds.filter((p) => p.signature && ['NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError'].includes(p.signature.status));
    const what = { path: 'a folder', process: 'a program', extension: 'a type of file', ip: 'an internet address' }[r.kind];
    const why = [whenSentence(tm, 'Added', ctx), value];
    if (holds.length) why.push((holds.length === 1 ? 'It holds ' + leaf(holds[0].path) + ', a new program' : 'It holds ' + holds.length + ' new programs') + ' found by this check.');
    if (r.source === 'policy') why.push('It was set by a policy.');
    const reinstall = [];
    if (unknownInside.length) reinstall.push('exclusion-holds-unknown-program');
    addChange({ id: 'change:exclusion:' + S.rowKey('settings.exclusions', r), group: 'security', part: 'exclusions', checkIds: ['settings.exclusions'],
      title: 'Defender told to ignore ' + what, why, severity: 'action', tm, policy: r.source === 'policy',
      rows: [{ checkId: 'settings.exclusions', row: r }], actionId: 'remove-defender-exclusion', reinstall, extra: { holdsPrograms: holds.map((p) => p.id).filter(Boolean), exclusionKind: r.kind } });
    const orgPolicy = r.source === 'policy' && orgFor(tm) && !REINSTALL_THRESHOLDS_STAGE2.organisationCounts;
    if (!orgPolicy && (tm.timing === 'inside' || (tm.timing === 'possibly-inside' && REINSTALL_THRESHOLDS_STAGE2.exclusionPossiblyInsideCounts))) facts.exclusionAdded = true;
  }

  // --- Defender's own record of changes ---
  const offEvents = defEvents.filter((e) => [5001, 5010, 5012].includes(e.eventId)).map((e) => ({ e, tm: timingOf(e.dates, ctx) })).filter((x) => x.tm.timing === 'inside');
  if (offEvents.length) {
    const first = offEvents.sort((a, b) => toMs(a.tm.utc) - toMs(b.tm.utc))[0];
    const onNow = !!defRow && defRow.statusRead === true && defRow.realTimeProtection === true;
    addChange({ id: 'change:defender-switched-off-event', group: 'security', part: 'defenderevents', checkIds: ['settings.defenderevents'], title: 'Defender\'s protection was switched off',
      why: [whenSentence(first.tm, 'Defender recorded that protection was switched off on', ctx), onNow ? 'It is on again now.' : 'It may still be off.'],
      severity: 'action', tm: first.tm, fixByHand: onNow ? 'Nothing to switch back on: record it and leave it with a reason.' : 'Switch it back on in Windows Security.' });
    facts.protectionOffInPeriod = true;
  }
  const blocked = defEvents.filter((e) => e.eventId === 5013).map((e) => timingOf(e.dates, ctx)).filter((tm) => tm.timing === 'inside');
  if (blocked.length) {
    addChange({ id: 'change:tamper-blocked', group: 'security', part: 'defenderevents', checkIds: ['settings.defenderevents'], title: 'Something tried to change Defender\'s settings',
      why: [whenSentence(blocked[0], 'Tamper protection stopped it at', ctx), plural(blocked.length, 'attempt was', 'attempts were') + ' stopped.'], severity: 'ask', tm: blocked[0],
      fixByHand: 'Nothing was changed. Leave it with a reason once the rest is understood.' });
  }

  // --- Windows Update ---
  const upd = settingRows('settings.update');
  const updRow = (id) => upd.find((r) => r.settingId === id) || null;
  const pauseEnd = ['update.pause-expiry', 'update.pause-quality-end', 'update.pause-feature-end'].map((id) => updRow(id)).filter(present).map((r) => ({ r, ms: Date.parse(String(r.text || '').trim()) })).filter((x) => Number.isFinite(x.ms));
  const pauseStart = ['update.pause-start', 'update.pause-quality-start', 'update.pause-feature-start'].map((id) => updRow(id)).filter(present).map((r) => ({ r, ms: Date.parse(String(r.text || '').trim()) })).filter((x) => Number.isFinite(x.ms));
  const pausedUntil = pauseEnd.length ? Math.max(...pauseEnd.map((x) => x.ms)) : null;
  const nowMs = ctx.scanMs !== null ? ctx.scanMs : Date.now();
  if (pausedUntil !== null && pausedUntil > nowMs) {
    const startMs = pauseStart.length ? Math.min(...pauseStart.map((x) => x.ms)) : null;
    const startUtc = startMs !== null ? new Date(startMs).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
    const tm = startUtc ? timingOf([{ utc: startUtc, source: 'setting-value' }], ctx) : settingTm(pauseEnd.map((x) => x.r));
    const weeks = startMs !== null ? Math.round((pausedUntil - startMs) / (7 * 86400000)) : null;
    const rows = fixRows('settings.update', upd.filter((r) => r.settingId.startsWith('update.pause-') && present(r)), 'resume-windows-update');
    addChange({ id: 'change:update-paused', group: 'security', part: 'update', checkIds: ['settings.update'],
      title: weeks && weeks >= 1 ? 'Windows Update was paused for ' + weeks + (weeks === 1 ? ' week' : ' weeks') : 'Windows Update is paused until ' + fmtShortDay(new Date(pausedUntil).toISOString(), ctx.offset),
      why: [whenSentence(tm, 'Paused', ctx), 'No security updates arrive until ' + fmtShortDay(new Date(pausedUntil).toISOString(), ctx.offset) + '.'],
      severity: 'action', tm, rows, actionId: 'resume-windows-update' });
  }
  const updPolicies = upd.filter((r) => r.settingId.startsWith('update.policy-') && isOn(r));
  if (updPolicies.length) {
    const server = updPolicies.find((r) => r.settingId === 'update.policy-wu-server');
    const tm = settingTm(updPolicies);
    addChange({ id: 'change:update-policy', group: 'security', part: 'update', checkIds: ['settings.update'],
      title: server ? 'Windows Update is sent to a private server' : 'A policy switches Windows Update off',
      why: [server ? 'Updates are told to come from ' + cut(server.text, 120) + ' instead of Microsoft.' : 'A Windows policy stops updates arriving or hides the Windows Update page.', whenSentence(tm, 'Set', ctx)],
      severity: 'action', tm, policy: true, rows: fixRows('settings.update', updPolicies, 'resume-windows-update'), actionId: 'resume-windows-update' });
  }

  // --- Services ---
  for (const s of rowsOf('settings.services')) {
    const label = S.WATCHED_SERVICES[s.name];
    const tm = timingOf(s.dates, ctx);
    if (SERVICES_KEEP_ON.includes(s.name) && s.installed && s.startMode === 'disabled') {
      if (s.name === 'WinDefend' && otherActive.length) continue;
      addChange({ id: 'change:service-off:' + s.name, group: 'security', part: 'services', checkIds: ['settings.services'], title: 'The ' + label + ' service has been switched off',
        // Review: "Windows has no record" was said even when the record was simply not read; whenSentence says only what is known.
        why: [whenSentence(tm, 'Switched off', ctx), 'Windows needs it to keep itself safe or up to date.'],
        severity: 'action', tm, fixByHand: 'Set its start type back to Automatic (or Manual) in Services, then restart.' });
    } else if (SERVICES_MUST_EXIST.includes(s.name) && !s.installed) {
      addChange({ id: 'change:service-missing:' + s.name, group: 'security', part: 'services', checkIds: ['settings.services'], title: 'The ' + label + ' service is missing',
        why: ['It is part of every Windows and has been removed.'], severity: 'action', keepSeverity: true, fixByHand: 'Repair Windows (System File Checker, then DISM) or reinstall.' });
    } else if ((s.name === 'RemoteRegistry' || s.name === 'WinRM' || s.name === 'sshd') && s.installed && (s.state === 'running' || s.startMode === 'auto')) {
      const sshd = s.name === 'sshd';
      addChange({ id: 'change:service-on:' + s.name, group: 'security', part: 'services', checkIds: ['settings.services'], title: label + ' is switched on',
        why: [sshd ? 'It lets another computer run commands on this one.' : 'It lets another computer reach this one\'s settings over the network. Home PCs do not need it.', whenSentence(tm, 'Switched on', ctx)],
        severity: sshd ? 'action' : 'ask', tm, policy: s.name === 'WinRM', fixByHand: 'Stop it and set its start type to Disabled in Services, if nobody needs it.' });
    }
  }

  // --- Remote Desktop and Remote Assistance ---
  const rem = settingRows('settings.remote');
  const remRow = (id) => rem.find((r) => r.settingId === id) || null;
  const rdpOnByUser = numberIs(remRow('rdp.deny-connections'), 0);
  const rdpOnByPolicy = numberIs(remRow('rdp.policy-deny-connections'), 0);
  const policyBlocks = numberIs(remRow('rdp.policy-deny-connections'), 1);
  if ((rdpOnByUser && !policyBlocks) || rdpOnByPolicy) {
    const dll = remRow('rdp.service-dll');
    const patched = present(dll) && typeof dll.text === 'string' && leaf(dll.text) !== 'termsrv.dll';
    const home = winRow && typeof winRow.editionId === 'string' && /^core/i.test(winRow.editionId);
    // Dated by the value that turns it on (a policy wins over the setting).
    const tm = settingTm([rdpOnByPolicy ? remRow('rdp.policy-deny-connections') : remRow('rdp.deny-connections')]);
    const why = [];
    if (patched) why.push('Remote Desktop has been patched (its service file is ' + cut(leaf(dll.text), 60) + ', not termsrv.dll) so it works on an edition of Windows that does not include it.');
    else {
      why.push(tm.timing === 'before' ? 'It was already on before the chosen date. Leave it if the customer uses it.' : whenSentence(tm, 'Switched on', ctx));
      if (home) why.push('This edition of Windows (Home) does not let other computers connect with Remote Desktop, so it is probably not usable.');
    }
    if (numberIs(remRow('rdp.network-level-auth'), 0)) why.push('Sign-in is not checked before a session starts.');
    const port = remRow('rdp.port');
    if (present(port) && typeof port.number === 'number' && port.number !== 3389) why.push('It listens on port ' + port.number + ' instead of the usual 3389.');
    addChange({ id: 'change:remote-desktop', group: 'security', part: 'remote', checkIds: ['settings.remote'], title: 'Remote Desktop is on', why,
      severity: patched ? 'action' : tm.timing === 'before' ? 'info' : home ? 'ask' : 'action', keepSeverity: true, tm, policy: rdpOnByPolicy && !rdpOnByUser,
      rows: fixRows('settings.remote', rem.filter((r) => r.settingId === 'rdp.deny-connections' || r.settingId === 'rdp.policy-deny-connections'), 'switch-off-remote-desktop'),
      actionId: 'switch-off-remote-desktop', reinstall: patched ? ['deep-persistence'] : [] });
  }

  // --- Firewall ---
  const fwOff = rowsOf('settings.firewall').filter((p) => p.enabled === false);
  const fwOpen = rowsOf('settings.firewall').filter((p) => p.enabled !== false && p.inbound === 'allow');
  if (fwOff.length || fwOpen.length) {
    const tm = timingOf(fwOff.concat(fwOpen).flatMap((p) => p.dates || []), ctx);
    const names = fwOff.map((p) => p.profile);
    addChange({ id: 'change:firewall', group: 'security', part: 'firewall', checkIds: ['settings.firewall'],
      title: fwOff.length ? 'Windows Firewall is off for ' + listText(names) + ' networks' : 'Windows Firewall lets every connection in on ' + listText(fwOpen.map((p) => p.profile)) + ' networks',
      why: [whenSentence(tm, 'Changed', ctx), otherActive.length ? 'If ' + otherActive[0].displayName + ' has its own firewall, this may be on purpose.' : 'Nothing else is guarding this PC\'s connections.'],
      severity: otherActive.length ? 'ask' : 'action', tm, fixByHand: 'Switch it back on in Windows Security, Firewall and network protection.' });
  }

  // --- SmartScreen ---
  const ss = settingRows('settings.smartscreen');
  const ssOff = ss.filter((r) => (r.settingId === 'smartscreen.explorer' && present(r) && /^off$/i.test(String(r.text || '').trim()))
    || (r.settingId !== 'smartscreen.explorer' && numberIs(r, 0)));
  if (ssOff.length) {
    const tm = settingTm(ssOff);
    addChange({ id: 'change:smartscreen', group: 'security', part: 'smartscreen', checkIds: ['settings.smartscreen'],
      title: ssOff.every((r) => r.settingId.startsWith('smartscreen.edge')) ? 'SmartScreen is off in Edge' : 'SmartScreen is switched off',
      why: ['Downloaded programs and dangerous websites are no longer checked before they open.', whenSentence(tm, 'Switched off', ctx)], severity: 'action', tm,
      policy: ssOff.every((r) => isPolicy(r.settingId)), fixByHand: 'Switch it back on in Windows Security, App and browser control.' });
  }

  // --- UAC ---
  const uac = settingRows('settings.uac');
  const uacRow = (id) => uac.find((r) => r.settingId === id) || null;
  const uacBad = [];
  if (numberIs(uacRow('uac.enable-lua'), 0)) uacBad.push(['uac.enable-lua', 'The "Do you want to allow this app" prompt is switched off altogether', 'action']);
  if (numberIs(uacRow('uac.consent-admin'), 0)) uacBad.push(['uac.consent-admin', 'Administrators are never asked before changes are made', 'action']);
  if (numberIs(uacRow('uac.secure-desktop'), 0)) uacBad.push(['uac.secure-desktop', 'The "Do you want to allow this app" prompt can be answered by a remote tool', 'ask']);
  if (numberIs(uacRow('uac.remote-token-filter'), 1)) uacBad.push(['uac.remote-token-filter', 'Administrators keep full rights over the network', 'ask']);
  for (const [sid, title, sev] of uacBad) {
    const r = uacRow(sid);
    const tm = settingTm([r]);
    addChange({ id: 'change:' + sid, group: 'security', part: 'uac', checkIds: ['settings.uac'], title, why: [whenSentence(tm, 'Set', ctx)], severity: sev, tm, policy: true,
      fixByHand: 'Put it back with "Change User Account Control settings" (the default level).' });
  }

  // --- Lock-in policies (and the blocked-programs list) ---
  const lockRows = settingRows('settings.lockin');
  const blockedList = rowsOf('settings.blockedtools').filter((b) => b.kind === 'disallow-run' || b.kind === 'restrict-run');
  const lockIds = Array.from(new Set(lockRows.map((r) => r.settingId)));
  for (const sid of lockIds) {
    const rows = lockRows.filter((r) => r.settingId === sid && isOn(r));
    if (!rows.length) continue;
    const tm = settingTm(rows);
    if (LOCKIN_ONLY_IF_RECENT.includes(sid)) {
      if (tm.timing !== 'possibly-inside' && tm.timing !== 'inside') continue;
      if (sid === 'lockin.screensaver' && rows.every((r) => /\\system32\\[^\\]+\.scr$/i.test(String(r.text || '')))) continue;
    }
    const [title, effect] = LOCKIN_TEXT[sid] || [capital(S.SETTINGS[sid].note), ''];
    const why = [(isPolicy(sid) ? 'A policy switches it off. ' : '') + whenSentence(tm, 'Set', ctx), effect];
    if (sid === 'lockin.disallow-run' || sid === 'lockin.restrict-run') {
      const kind = sid === 'lockin.disallow-run' ? 'disallow-run' : 'restrict-run';
      const names = blockedList.filter((b) => b.kind === kind).map((b) => cut(b.target, 60));
      if (names.length) why.push('The list: ' + names.slice(0, 12).join(', ') + (names.length > 12 ? ' and ' + (names.length - 12) + ' more.' : '.'));
    }
    addChange({ id: 'change:' + sid, group: 'damage', part: 'lockin', checkIds: sid.endsWith('-run') ? ['settings.lockin', 'settings.blockedtools'] : ['settings.lockin'], title, why,
      severity: LOCKIN_ONLY_IF_RECENT.includes(sid) ? 'ask' : 'action', tm, policy: isPolicy(sid),
      rows: fixRows('settings.lockin', rows, 'remove-lockin-policy'), actionId: 'remove-lockin-policy',
      fixByHand: 'Put it back by hand: this setting has no fix from here yet.' });
  }

  // --- Debuggers, exit monitors and the blocked lists without their switch ---
  for (const b of rowsOf('settings.blockedtools')) {
    const tm = timingOf(b.dates, ctx);
    if (b.kind === 'ifeo-debugger' || b.kind === 'silent-exit-monitor') {
      const cmd = String(b.command || '');
      // Process Explorer's own "Replace Task Manager" (set on purpose).
      // Fix-and-join (logic ADV2-08): only when the file is in a folder that needs an
      // administrator to write to (Program Files or Windows). Any other folder is raised.
      const exe = lower(cmd.split(/\s+(?=[-/])/)[0]).replace(/^"+|"+$/g, '');
      const adminFolder = /^[a-z]:\\(program files( \(x86\))?|windows)\\/.test(exe) && !/\\temp\\/.test(exe);
      if (b.kind === 'ifeo-debugger' && leaf(b.target) === 'taskmgr.exe' && /^procexp(64|64a)?\.exe$/.test(leaf(exe)) && adminFolder) continue;
      addChange({ id: 'change:blocked:' + S.rowKey('settings.blockedtools', b), group: 'damage', part: 'blockedtools', checkIds: ['settings.blockedtools'],
        title: b.kind === 'ifeo-debugger' ? cut(b.target, 60) + ' is set to start something else' : 'A program starts whenever ' + cut(b.target, 60) + ' closes',
        why: [b.kind === 'ifeo-debugger' ? 'Starting it runs this instead: ' + cut(cmd, 200) : 'This runs each time: ' + cut(cmd, 200), whenSentence(tm, 'Set', ctx)],
        severity: 'action', tm, reinstall: ['debugger-or-shell-replaced'], fixByHand: 'Remove the value by hand after copying it for the evidence.',
        extra: { blockedKind: b.kind, blockedTarget: leaf(b.target) } });
    }
  }
  for (const kind of ['disallow-run', 'restrict-run']) {
    const sid = kind === 'disallow-run' ? 'lockin.disallow-run' : 'lockin.restrict-run';
    const entries = blockedList.filter((b) => b.kind === kind);
    if (!entries.length || lockRows.some((r) => r.settingId === sid && isOn(r))) continue;
    const tm = timingOf(entries.flatMap((b) => b.dates || []), ctx);
    addChange({ id: 'change:blocked-list:' + kind, group: 'damage', part: 'blockedtools', checkIds: ['settings.blockedtools'], title: 'A list of programs to block is set up, but switched off',
      why: ['The list: ' + entries.slice(0, 12).map((b) => cut(b.target, 60)).join(', ') + '.', whenSentence(tm, 'Set', ctx)], severity: 'ask', tm, policy: true });
  }

  // --- Winlogon: shell, Userinit, messages before sign-in ---
  const wl = settingRows('settings.winlogon');
  const wlRow = (id, scope) => wl.find((r) => r.settingId === id && (!scope || r.scope === scope)) || null;
  const shell = wlRow('winlogon.shell');
  if (present(shell) && typeof shell.text === 'string' && shell.text.trim() !== '' && leaf(shell.text.trim()) !== 'explorer.exe') {
    const tm = settingTm([shell]);
    addChange({ id: 'change:winlogon.shell', group: 'damage', part: 'winlogon', checkIds: ['settings.winlogon'], title: 'Windows\' desktop has been replaced',
      why: ['At sign-in Windows starts this instead of the normal desktop: ' + cut(shell.text, 200), whenSentence(tm, 'Set', ctx)], severity: 'action', tm, reinstall: ['debugger-or-shell-replaced'],
      fixByHand: 'Set the Shell value back to explorer.exe by hand after copying it for the evidence.' });
  }
  const ui = wlRow('winlogon.userinit');
  if (present(ui) && typeof ui.text === 'string' && !/^(c:\\windows\\system32\\)?userinit\.exe,?\s*$/i.test(ui.text.trim())) {
    const tm = settingTm([ui]);
    addChange({ id: 'change:winlogon.userinit', group: 'damage', part: 'winlogon', checkIds: ['settings.winlogon'], title: 'Something extra runs at every sign-in',
      why: ['Windows\' sign-in program has been changed to: ' + cut(ui.text, 200), whenSentence(tm, 'Set', ctx)], severity: 'action', tm, reinstall: ['debugger-or-shell-replaced'],
      fixByHand: 'Set Userinit back to C:\\Windows\\system32\\userinit.exe, by hand after copying it for the evidence.' });
  }
  for (const sid of ['winlogon.user-shell', 'winlogon.policy-shell']) {
    const r = wlRow(sid);
    if (!isOn(r)) continue;
    const tm = settingTm([r]);
    addChange({ id: 'change:' + sid, group: 'damage', part: 'winlogon', checkIds: ['settings.winlogon'], title: 'This account starts a different desktop',
      why: ['At sign-in this account gets this instead of the normal desktop: ' + cut(r.text, 200), whenSentence(tm, 'Set', ctx)], severity: 'action', tm,
      policy: sid === 'winlogon.policy-shell', reinstall: ['debugger-or-shell-replaced'], fixByHand: 'Remove the value by hand after copying it for the evidence.' });
  }
  const legal = ['winlogon.legal-caption', 'winlogon.legal-text', 'winlogon.legal-caption-old', 'winlogon.legal-text-old'].map((id) => wlRow(id)).filter(isOn);
  if (legal.length) {
    const tm = settingTm(legal);
    const caption = legal.find((r) => r.settingId.startsWith('winlogon.legal-caption'));
    addChange({ id: 'change:winlogon.legal', group: 'damage', part: 'winlogon', checkIds: ['settings.winlogon'], title: 'A message is shown before sign-in',
      why: [caption ? 'Its title: "' + cut(caption.text, 120) + '".' : 'It has no title.', whenSentence(tm, 'Set', ctx)], severity: 'ask', tm, policy: true,
      fixByHand: 'Remove the message values by hand if the customer does not want them.' });
  }
  const oem = ['winlogon.oem-phone', 'winlogon.oem-url'].map((id) => wlRow(id)).filter(isOn);
  const oemTm = settingTm(oem);
  if (oem.length && (oemTm.timing === 'inside' || oemTm.timing === 'possibly-inside')) {
    addChange({ id: 'change:winlogon.oem', group: 'damage', part: 'winlogon', checkIds: ['settings.winlogon'], title: 'A "support" phone number or web address is shown in Windows',
      why: ['Windows\' System page now shows: ' + oem.map((r) => cut(r.text, 80)).join(', ') + '.', whenSentence(oemTm, 'Set', ctx)], severity: 'ask', tm: oemTm,
      fixByHand: 'Check it is the maker\'s own number; if not, remove it by hand.' });
  }

  // --- Start-up password, safe-mode shell, System Restore ---
  const rec = settingRows('settings.recovery');
  const recRow = (id) => rec.find((r) => r.settingId === id) || null;
  const syskey = recRow('recovery.syskey-mode');
  if (present(syskey) && (syskey.number === 2 || syskey.number === 3)) {
    addChange({ id: 'change:recovery.syskey-mode', group: 'damage', part: 'startup-password', checkIds: ['settings.recovery'], title: 'A start-up password has been set',
      why: ['Windows asks for a password or a key disk before it starts (the old "Syskey" kind, which scammers use to lock people out).', whenSentence(settingTm([syskey]), 'Set', ctx)],
      severity: 'action', keepSeverity: true, tm: settingTm([syskey]), reinstall: ['deep-persistence'], fixByHand: 'This cannot be undone from here.' });
  }
  const smShell = recRow('recovery.safe-mode-shell');
  if (present(smShell) && typeof smShell.text === 'string' && leaf(smShell.text.trim()) !== 'cmd.exe') {
    addChange({ id: 'change:recovery.safe-mode-shell', group: 'damage', part: 'recovery', checkIds: ['settings.recovery'], title: 'Safe mode with Command Prompt starts something else',
      why: ['It starts: ' + cut(smShell.text, 200), whenSentence(settingTm([smShell]), 'Set', ctx)], severity: 'action', tm: settingTm([smShell]), reinstall: ['deep-persistence'],
      fixByHand: 'Set AlternateShell back to cmd.exe by hand after copying it for the evidence.' });
  }
  const srOff = ['recovery.restore-policy-off', 'recovery.restore-policy-config-off'].map((id) => recRow(id)).filter((r) => numberIs(r, 1));
  if (srOff.length) {
    addChange({ id: 'change:recovery.restore-policy', group: 'damage', part: 'recovery', checkIds: ['settings.recovery'], title: 'A policy switches System Restore off',
      why: ['Restore points cannot be made or used.', whenSentence(settingTm(srOff), 'Set', ctx)], severity: 'ask', tm: settingTm(srOff), policy: true, fixByHand: 'Remove the policy by hand.' });
  }
  const interval = recRow('recovery.restore-interval');
  if (numberIs(interval, 0)) {
    const tm = settingTm([interval]);
    if (tm.timing === 'inside' || tm.timing === 'possibly-inside') {
      addChange({ id: 'change:recovery.restore-interval', group: 'damage', part: 'recovery', checkIds: ['settings.recovery'], title: 'System Restore may have been switched off',
        why: [whenSentence(tm, 'Switched off', ctx), 'Many PCs come with it off, so this may mean nothing.'], severity: 'ask', tm, fixByHand: 'Switch it on in System Protection if the customer wants it.' });
    }
  }

  // --- How the PC starts ---
  const boot = rowsOf('settings.boot')[0] || null;
  if (boot) {
    const add = (key, title, why, sev, deep) => addChange({ id: 'change:boot.' + key, group: 'damage', part: 'boot', checkIds: ['settings.boot'], title, why: [why],
      severity: sev, keepSeverity: true, reinstall: deep ? ['deep-persistence'] : [], fixByHand: 'Change it back with bcdedit by hand, after a note of the old value.' });
    if (typeof boot.safeBoot === 'string' && boot.safeBoot) add('safeboot', 'This PC is set to start in safe mode every time', 'Every start goes into safe mode (' + cut(boot.safeBoot, 30) + '), where most protection does not run.', 'action', true);
    if (boot.safeBootAlternateShell === true) add('alternate-shell', 'Safe mode is set to start with a command prompt', 'Every start goes into safe mode with a command prompt in place of the desktop.', 'action', true);
    if (boot.testSigning === true) add('test-signing', 'Windows is set to load unsigned drivers', 'Test signing is on, so drivers nobody vouches for can load.', 'action', true);
    if (boot.integrityChecksOff === true) add('integrity', 'Windows\' driver checks are switched off', 'Windows does not check drivers before loading them.', 'action', true);
    if (boot.recoveryEnabled === false) add('recovery-off', 'Windows\' automatic repair is switched off', 'If Windows cannot start, it will not offer to repair itself.', 'ask', false);
    if (boot.bootStatusPolicy === 'IgnoreAllFailures') add('ignore-failures', 'Start-up failures are hidden', 'Windows is told to ignore failed starts instead of offering repair.', 'ask', false);
    if (boot.recoveryEnvironment === false) add('winre-off', 'Windows\' recovery tools are switched off', 'They can be switched off by some updates as well, so this may mean nothing on its own.', 'info', false);
  }

  // --- What may run in safe mode ---
  for (const e of rowsOf('settings.safeboot')) {
    const n = lower(e.name).replace(/[^a-z0-9]/g, '');
    let toolName = null;
    if (inp.matcher && typeof inp.matcher.identifyService === 'function') {
      const m = inp.matcher.identifyService({ name: e.name });
      if (m && m.tool && m.remoteControl && m.level !== 'weak') toolName = m.name || e.name;
    }
    if (!toolName && SAFEBOOT_REMOTE_NAMES.some((w) => n.includes(w))) toolName = e.name;
    if (!toolName) continue;
    const tm = timingOf(e.dates, ctx);
    addChange({ id: 'change:safeboot:' + S.rowKey('settings.safeboot', e), group: 'damage', part: 'safeboot', checkIds: ['settings.safeboot'], title: cut(toolName, 60) + ' is allowed to run in safe mode',
      why: ['A remote-control program left here still runs when the PC starts in safe mode' + (e.mode === 'network' ? ' with networking' : '') + '.', whenSentence(tm, 'Added', ctx)],
      severity: 'action', tm, reinstall: ['deep-persistence'], fixByHand: 'Remove the entry by hand after copying it for the evidence (SafeBoot\\' + (e.mode === 'network' ? 'Network' : 'Minimal') + ').' });
  }

  // --- Drive encryption ---
  for (const v of rowsOf('settings.encryption')) {
    const types = (v.protectorTypes || []).map((t) => lower(t));
    if (v.locked === true) {
      addChange({ id: 'change:encryption-locked:' + v.mountPoint, group: 'damage', part: 'encryption', checkIds: ['settings.encryption'], title: 'Drive ' + cut(v.mountPoint, 10) + ' is locked',
        why: ['It is encrypted and needs its password or recovery key before anything on it can be read.'], severity: 'action', keepSeverity: true, fixByHand: 'Find the recovery key in the customer\'s Microsoft account before doing anything else.' });
    } else if (v.volumeStatus === 'EncryptionInProgress' || ((types.includes('password') || types.includes('externalkey')) && !types.includes('tpm') && v.volumeType === 'OperatingSystem')) {
      addChange({ id: 'change:encryption:' + v.mountPoint, group: 'damage', part: 'encryption', checkIds: ['settings.encryption'],
        title: v.volumeStatus === 'EncryptionInProgress' ? 'Drive ' + cut(v.mountPoint, 10) + ' is being encrypted' : 'Drive ' + cut(v.mountPoint, 10) + ' needs a password at start-up',
        why: ['If the customer did not set this up, someone else may hold the only password. Make sure the recovery key is to hand before any reinstall.'], severity: 'ask', keepSeverity: true,
        fixByHand: 'Check with the customer; find the recovery key in their Microsoft account.' });
    }
  }

  // --- Devices ---
  for (const dv of rowsOf('settings.devices')) {
    const cls = lower(dv.deviceClass);
    const tm = timingOf(dv.dates, ctx);
    const name = cut(dv.name || dv.instanceId, 80);
    if (dv.kind === 'deleted' && tm.timing === 'inside') {
      addChange({ id: 'change:device:' + S.rowKey('settings.devices', dv), group: 'damage', part: 'devices', checkIds: ['settings.devices'], title: name + ' was removed',
        why: [whenSentence(tm, 'Removed', ctx), 'Windows usually puts it back at the next restart.'], severity: 'action', tm, fixByHand: 'Restart, or use "Scan for hardware changes" in Device Manager.' });
    } else if (dv.kind === 'disabled') {
      // Fix-and-join (logic ADV2-07): every switched-off device is a row, so the clear
      // row never says "no devices disabled" beside one. Ones the customer is less
      // likely to miss are worded and ranked lower.
      const matters = RULES.devicesThatMatter.includes(cls);
      addChange({ id: 'change:device:' + S.rowKey('settings.devices', dv), group: 'damage', part: 'devices', checkIds: ['settings.devices'], title: name + ' is switched off',
        why: ['Windows does not record when it was switched off. The customer may have done it on purpose.'].concat(matters ? [] : ['It is not one of the devices people need to use the PC, so this is less likely to matter.']),
        severity: matters ? 'ask' : 'info', keepSeverity: true, fixByHand: 'Switch it back on in Device Manager if the customer did not do it.' });
    }
  }

  // --- Recycle Bin ---
  const recycled = rowsOf('settings.recyclebin').map((r) => ({ r, t: toMs(((r.dates || []).find((d) => d && d.source === 'recycle-deleted') || {}).utc) })).filter((x) => x.t !== null && x.t >= ctx.sinceMs).sort((a, b) => a.t - b.t);
  let bulk = null;
  for (let i = 0, j = 0; j < recycled.length; j += 1) {
    while (recycled[j].t - recycled[i].t > RULES.bulkDeletion.minutes * 60000) i += 1;
    if (j - i + 1 >= RULES.bulkDeletion.items && (!bulk || j - i + 1 > bulk.n)) bulk = { n: j - i + 1, from: recycled[i], to: recycled[j] };
  }
  if (bulk) {
    const fromUtc = new Date(bulk.from.t).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const tm = timingOf([{ utc: fromUtc, source: 'recycle-deleted' }], ctx);
    addChange({ id: 'change:recycle-bulk', group: 'damage', part: 'bulk-deletions', checkIds: ['settings.recyclebin'], title: bulk.n + ' files and folders were deleted at once',
      why: [whenSentence(tm, 'Items were deleted from', ctx), recycled.length + ' items in all went into the Recycle Bin since the chosen date; ' + recycled.filter((x) => x.r.contentThere === true).length + ' can still be restored from it.'],
      severity: 'action', tm, fixByHand: 'Restore them from the Recycle Bin with the customer, if they did not delete them.' });
  }

  // --- Accounts ---
  const acctEvents = rowsOf('accounts.events').map((e) => ({ e, tm: timingOf(e.dates, ctx) }))
    .filter((x) => x.tm.timing === 'inside' && !(ctx.jobStartMs !== null && toMs(x.tm.utc) >= ctx.jobStartMs));
  const members = rowsOf('accounts.groups');
  const adminSids = new Set(members.filter((m) => m.groupSid === 'S-1-5-32-544').map((m) => m.memberSid));
  const chosen = accounts.find((a) => a.isChosen) || null;
  // Fix-and-join (logic ADV2-09): only a group list that was read properly can say
  // the account is not an administrator.
  if (looked('accounts.groups') && chosen) facts.standardUser = !adminSids.has(chosen.sid);
  const rid = (sid) => String(sid).split('-').pop();
  const nameOf = (sid, fallback) => { const a = accounts.find((x) => x.sid === sid); return cut((a && a.name) || fallback || 'an account with no name', 60); };
  const madeAdmin = new Map();
  for (const x of acctEvents.filter((x) => x.e.eventId === 4732 && x.e.groupSid === 'S-1-5-32-544' && x.e.memberSid)) if (!madeAdmin.has(x.e.memberSid)) madeAdmin.set(x.e.memberSid, x.tm);
  const reported = new Set();
  for (const a of accounts) {
    if (!a.accountExists || BUILT_IN_RIDS.includes(rid(a.sid))) continue;
    const created = acctEvents.find((x) => x.e.eventId === 4720 && x.e.targetSid === a.sid);
    const arrival = timingOf((a.dates || []).filter((d) => d && d.source === 'folder-created'), ctx);
    const isNew = !!created || arrival.timing === 'inside';
    const admin = adminSids.has(a.sid);
    const hidden = a.hiddenFromSignIn === true && a.enabled !== false;
    const madeTm = madeAdmin.get(a.sid);
    const undated = !isNew && !a.hasProfile && !a.isChosen && !a.isRunningAs && arrival.timing === 'unknown' && !looked('accounts.events');
    if (!isNew && !hidden && !madeTm && !undated) continue;
    const tm = created ? created.tm : isNew ? arrival : madeTm || timingOf([], ctx);
    const title = isNew ? (admin ? 'A new administrator account: ' : 'A new Windows account: ') + nameOf(a.sid)
      : hidden ? (admin ? 'A hidden administrator account: ' : 'A hidden account: ') + nameOf(a.sid)
        : madeTm ? nameOf(a.sid) + ' was made an administrator' : 'An account we cannot date: ' + nameOf(a.sid);
    const why = [];
    if (isNew) why.push(whenSentence(tm, 'Made', ctx));
    if (madeTm && isNew) why.push('Made an administrator ' + fmtTime(madeTm.utc, ctx.offset) + '.');
    else if (madeTm) why.push(whenSentence(madeTm, 'Made an administrator', ctx));
    if (hidden) why.push('It does not appear on the sign-in screen.');
    if (undated) why.push('It has never been signed in to, and Windows\' security log does not reach back far enough to say when it was made.');
    if (a.enabled === false) why.push('It is switched off.');
    const reinstall = [];
    if (admin && (isNew || madeTm) && REINSTALL_THRESHOLDS_STAGE2.newAdminAccountRecommends) reinstall.push('new-or-hidden-admin-account');
    if (admin && hidden && REINSTALL_THRESHOLDS_STAGE2.hiddenAdminRecommends && !reinstall.length) reinstall.push('new-or-hidden-admin-account');
    const offer = a.enabled !== false && !a.isChosen && !a.isRunningAs && typeof a.name === 'string' && a.name;
    addChange({ id: 'change:account:' + a.sid, group: 'accounts-network', part: 'new-accounts', checkIds: ['accounts.local'].concat(created || madeTm ? ['accounts.events'] : []).concat(admin ? ['accounts.groups'] : []),
      title, why, severity: undated ? 'ask' : 'action', keepSeverity: true, tm, rows: offer ? [{ checkId: 'accounts.local', row: a }] : [], actionId: 'disable-account', reinstall,
      fixByHand: a.isChosen || a.isRunningAs ? 'This is the account in use, so it is not switched off from here.' : 'It is already switched off.' });
    reported.add(a.sid);
  }
  // Made an administrator, but the account is not in the list (or already reported above).
  for (const [sid, tm] of madeAdmin) {
    if (reported.has(sid)) continue;
    addChange({ id: 'change:made-admin:' + sid, group: 'accounts-network', part: 'new-accounts', checkIds: ['accounts.events'], title: nameOf(sid, acctEvents.find((x) => x.e.memberSid === sid).e.targetName) + ' was made an administrator',
      why: [whenSentence(tm, 'Made an administrator', ctx)], severity: 'action', tm, reinstall: REINSTALL_THRESHOLDS_STAGE2.newAdminAccountRecommends ? ['new-or-hidden-admin-account'] : [] });
  }
  // The customer's own account taken away, switched off or removed.
  for (const x of acctEvents) {
    const e = x.e;
    let title = null;
    if (e.eventId === 4733 && e.groupSid === 'S-1-5-32-544') title = nameOf(e.memberSid, e.targetName) + ' was taken out of the administrators';
    else if (e.eventId === 4725) title = nameOf(e.targetSid, e.targetName) + '\'s account was switched off';
    else if (e.eventId === 4726) title = 'An account was removed: ' + cut(e.targetName || 'no name recorded', 60);
    else if (e.eventId === 4781) title = 'An account was renamed: ' + cut(e.targetName || 'no name recorded', 60);
    if (!title) continue;
    // Fix-and-join (logic ADV2-13): the event time is part of the id, so two events of
    // one kind for one account are two rows.
    addChange({ id: 'change:account-event:' + e.eventId + ':' + (e.targetSid || e.memberSid || 'unnamed') + ':' + x.tm.utc, group: 'accounts-network', part: e.eventId === 4726 ? 'deleted-accounts' : 'new-accounts', checkIds: ['accounts.events'],
      title, why: [whenSentence(x.tm, 'Windows recorded this on', ctx), e.subjectName ? 'Windows records it as done by ' + cut(e.subjectName, 60) + '.' : ''], severity: 'action', tm: x.tm,
      fixByHand: 'Put it right with the customer present.' });
  }
  // Accounts gone but their folder is still there.
  for (const a of accounts.filter((x) => !x.accountExists && x.hasProfile)) {
    if (acctEvents.some((x) => x.e.eventId === 4726 && x.e.targetSid === a.sid)) continue;
    if (looked('accounts.events')) continue;      // the log covers the period and has no removal: an old leftover
    addChange({ id: 'change:account-gone:' + a.sid, group: 'accounts-network', part: 'deleted-accounts', checkIds: ['accounts.local'], title: 'An account has gone but its folder is still there',
      why: ['Its folder: ' + cut(a.profilePath || 'not recorded', 120), 'Windows\' security log does not reach back far enough to say when the account was removed.'], severity: 'ask', keepSeverity: true,
      fixByHand: 'Ask the customer whether they removed it.' });
  }
  // Password changes.
  for (const a of accounts.filter((x) => x.accountExists)) {
    const set = (a.dates || []).find((d) => d && d.source === 'password-set' && toMs(d.utc) !== null && toMs(d.utc) >= ctx.sinceMs && !(ctx.jobStartMs !== null && toMs(d.utc) >= ctx.jobStartMs));
    const ev = acctEvents.find((x) => (x.e.eventId === 4723 || x.e.eventId === 4724) && x.e.targetSid === a.sid);
    if (!set && !ev) continue;
    if (reported.has(a.sid) && acctEvents.some((x) => x.e.eventId === 4720 && x.e.targetSid === a.sid)) continue;   // a new account's first password
    const tm = ev ? ev.tm : timingOf([set], ctx);
    addChange({ id: 'change:password:' + a.sid, group: 'accounts-network', part: 'password-changes', checkIds: ['accounts.local'].concat(ev ? ['accounts.events'] : []),
      title: 'The password for ' + nameOf(a.sid) + ' was changed', why: [whenSentence(tm, 'Changed', ctx), a.isChosen ? 'If the customer did not do it, someone else may know it.' : ''],
      severity: 'action', tm, fixByHand: 'Ask the customer; set a new password with them present if they did not change it.' });
  }

  // --- Sign-ins ---
  const local = (addr) => !addr || ['-', '::1', '127.0.0.1', 'localhost', '0.0.0.0'].includes(String(addr).trim().toLowerCase());
  const afterJob = (tm) => ctx.jobStartMs !== null && toMs(tm.utc) >= ctx.jobStartMs;
  const rdpIns = rowsOf('accounts.signins').filter((s) => s.eventId === 4624 && s.logonType === 10 && !local(s.address)).map((s) => ({ who: s.targetName, addr: s.address, tm: timingOf(s.dates, ctx), check: 'accounts.signins' }))
    .concat(rowsOf('accounts.remotesignins').filter((s) => !local(s.address)).map((s) => ({ who: s.user, addr: s.address, tm: timingOf(s.dates, ctx), check: 'accounts.remotesignins' })))
    .filter((x) => x.tm.timing === 'inside' && !afterJob(x.tm)).sort((a, b) => toMs(a.tm.utc) - toMs(b.tm.utc));
  if (rdpIns.length) {
    const addrs = Array.from(new Set(rdpIns.map((x) => cut(x.addr, 45))));
    addChange({ id: 'change:rdp-signins', group: 'accounts-network', part: 'remotesignins', checkIds: Array.from(new Set(rdpIns.map((x) => x.check))), title: 'Someone signed in over Remote Desktop',
      why: [whenSentence(rdpIns[0].tm, 'First at', ctx), 'From ' + addrs.slice(0, 5).join(', ') + (addrs.length > 5 ? ' and ' + (addrs.length - 5) + ' more' : '') + (rdpIns[0].who ? ', as ' + cut(rdpIns[0].who, 60) : '') + '.'],
      severity: 'action', tm: rdpIns[0].tm, fixByHand: 'Switch Remote Desktop off (Security settings), and change the password of that account.' });
  }
  const failed = rowsOf('accounts.signins').filter((s) => s.eventId === 4625).map((s) => timingOf(s.dates, ctx)).filter((tm) => tm.timing === 'inside' && !afterJob(tm));
  if (failed.length >= RULES.failedSignInsAsk) {
    addChange({ id: 'change:failed-signins', group: 'accounts-network', part: 'signins', checkIds: ['accounts.signins'], title: failed.length + ' failed sign-ins since the chosen date',
      why: ['Someone may have been guessing a password. The first was ' + fmtTime(failed[0].utc, ctx.offset) + '.'], severity: 'ask', tm: failed[0], fixByHand: 'Ask the customer; change the password if it was not them.' });
  }
  // An administrator prompt approved before the job began (CR-09). Only said when the job's start is known.
  if (sound('accounts.signins') && ctx.jobStartMs !== null) {
    const approvals = rowsOf('accounts.signins').filter((s) => s.eventId === 4624 && s.elevated === true && leaf(s.processName) === 'consent.exe').map((s) => timingOf(s.dates, ctx))
      .filter((tm) => tm.timing === 'inside' && !afterJob(tm));
    facts.adminApprovalSeen = approvals.length > 0 ? true : looked('accounts.signins') ? false : null;
  }

  // --- Logs wiped ---
  const cleared = rowsOf('accounts.logscleared').map((l) => ({ l, tm: timingOf(l.dates, ctx) }));
  const clearedIn = cleared.filter((x) => x.tm.timing === 'inside' && !afterJob(x.tm));
  if (clearedIn.length) {
    const first = clearedIn.sort((a, b) => toMs(a.tm.utc) - toMs(b.tm.utc))[0];
    const which = Array.from(new Set(clearedIn.map((x) => x.l.log === 'security' ? 'Security' : cut(x.l.clearedLog || 'System', 40))));
    addChange({ id: 'change:logs-cleared', group: 'accounts-network', part: 'logscleared', checkIds: ['accounts.logscleared'], title: 'Windows\' ' + listText(which) + ' log' + (which.length > 1 ? 's were' : ' was') + ' wiped',
      why: [whenSentence(first.tm, 'Wiped', ctx), 'What happened before then on this PC cannot be seen.'], severity: 'action', keepSeverity: true, tm: first.tm,
      reinstall: REINSTALL_THRESHOLDS_STAGE2.logsClearedFromScan ? ['logs-cleared'] : [], fixByHand: 'Nothing to undo: record it.' });
  }

  // --- What Windows records ---
  for (const r of rowsOf('accounts.audit')) {
    if (!own(AUDIT_THAT_MATTERS, r.subcategory) || r.settingValue !== 0) continue;
    addChange({ id: 'change:audit:' + r.subcategory, group: 'accounts-network', part: 'audit', checkIds: ['accounts.audit'], title: 'Windows is not recording ' + AUDIT_THAT_MATTERS[r.subcategory],
      why: ['So the security log cannot show when they happen. Windows records them on a normal PC.'], severity: 'ask', keepSeverity: true, policy: true, fixByHand: 'Switch it back on with auditpol by hand.' });
  }

  // --- Signing in without a password ---
  const al = settingRows('accounts.autologon');
  const alRow = (id) => al.find((r) => r.settingId === id) || null;
  const alOn = alRow('autologon.enabled');
  if (present(alOn) && (String(alOn.text || '').trim() === '1' || alOn.number === 1)) {
    const user = alRow('autologon.user');
    const pw = alRow('autologon.password');
    addChange({ id: 'change:autologon', group: 'accounts-network', part: 'autologon', checkIds: ['accounts.autologon'], title: 'Windows signs in by itself',
      why: ['Anyone who switches the PC on gets in' + (present(user) && user.text ? ' as ' + cut(user.text, 60) : '') + '.', present(pw) ? 'A password for it is stored in plain text in the registry.' : 'No password is stored in plain text for it.',
        whenSentence(settingTm([alOn]), 'Set', ctx)], severity: 'ask', tm: settingTm([alOn]), fixByHand: 'Switch it off with the customer (netplwiz), if they did not set it up.' });
  }

  // --- Proxy ---
  const px = settingRows('accounts.proxy');
  for (const scope of ['machine', 'profile']) {
    const r = (id) => px.find((x) => x.settingId === id && x.scope === scope) || null;
    const windowsProxy = numberIs(r('proxy.enable'), 1) && isOn(r('proxy.server'));
    const script = isOn(r('proxy.auto-config'));
    const forced = ['proxy.chrome-mode', 'proxy.chrome-server', 'proxy.chrome-auto-config', 'proxy.edge-mode', 'proxy.edge-server', 'proxy.edge-auto-config'].map(r).filter(isOn);
    const forcedReal = forced.filter((x) => !(x.settingId.endsWith('-mode') && /^(direct|system)$/i.test(String(x.text || '').trim())));
    if (!windowsProxy && !script && !forcedReal.length) continue;
    const rows = px.filter((x) => x.scope === scope && present(x));
    const tm = settingTm(rows);
    const addr = windowsProxy ? cut(r('proxy.server').text, 120) : script ? cut(r('proxy.auto-config').text, 160) : cut((forcedReal.find((x) => !x.settingId.endsWith('-mode')) || forcedReal[0]).text, 120);
    addChange({ id: 'change:proxy:' + scope, group: 'accounts-network', part: 'proxy', checkIds: ['accounts.proxy'],
      title: forcedReal.length && !windowsProxy && !script ? 'A proxy is forced on the web browser' : 'Web traffic is sent through a proxy',
      why: [(script ? 'A script chooses where it goes: ' : 'It goes through: ') + addr, scope === 'machine' ? 'This is set for the whole PC.' : 'This is set for the chosen account.', whenSentence(tm, 'Set', ctx)],
      severity: 'action', tm, policy: !windowsProxy && !script, rows: fixRows('accounts.proxy', rows, 'remove-proxy'), actionId: 'remove-proxy' });
  }
  const winhttp = px.find((x) => x.settingId === 'proxy.winhttp' && present(x));
  if (winhttp && winhttpProxy(winhttp.text)) {
    addChange({ id: 'change:proxy-winhttp', group: 'accounts-network', part: 'proxy', checkIds: ['accounts.proxy'], title: 'Windows\' own traffic may be sent through a proxy',
      why: ['The proxy setting Windows\' services use is not "direct" (how it is read is still to be confirmed on a real PC).', whenSentence(settingTm([winhttp]), 'Set', ctx)],
      severity: 'ask', tm: settingTm([winhttp]), fixByHand: 'Look with "netsh winhttp show proxy"; reset it by hand if nobody set it on purpose.' });
  }

  // --- Hosts file ---
  const hostLines = rowsOf('accounts.hosts');
  let oldHostLines = 0;
  const loopNames = ['localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback'];
  for (const h of hostLines) {
    if (h.defaultPath === false) continue;
    const harmless = ['127.0.0.1', '::1'].includes(String(h.address)) && (h.names || []).every((n) => loopNames.includes(lower(n)));
    if (harmless) continue;
    const tm = timingOf((h.dates || []).filter((d) => d && d.source === 'file-modified'), ctx);
    if (tm.timing === 'before') { oldHostLines += 1; continue; }
    const block = ['0.0.0.0', '127.0.0.1', '::', '::1'].includes(String(h.address));
    const names = (h.names || []).slice(0, 4).map((n) => cut(n, 60));
    addChange({ id: 'change:hosts:' + S.rowKey('accounts.hosts', h), group: 'accounts-network', part: 'hosts', checkIds: ['accounts.hosts'],
      title: block ? 'The hosts file blocks ' + listText(names) : 'The hosts file sends ' + listText(names) + ' somewhere else',
      why: [block ? 'Those web addresses will not open on this PC.' : 'They go to ' + cut(h.address, 45) + ' instead of the real site.', tm.timing === 'unknown' ? 'When the line was added cannot be told.' : 'The hosts file was changed on or after the chosen date (last change ' + fmtTime(tm.utc, ctx.offset) + '), but not necessarily this line.'],
      severity: block ? 'ask' : 'action', tm, rows: [{ checkId: 'accounts.hosts', row: h }], actionId: 'remove-hosts-line', extra: { hostsLine: h.lineNumber } });
  }
  const odd = hostLines.find((h) => h.defaultPath === false);
  if (odd) {
    addChange({ id: 'change:hosts-path', group: 'accounts-network', part: 'hosts', checkIds: ['accounts.hosts'], title: 'Windows reads a different hosts file',
      why: ['The file it reads: ' + cut(odd.path, 160)], severity: 'action', keepSeverity: true, fixByHand: 'Set DataBasePath back to %SystemRoot%\\System32\\drivers\\etc by hand.' });
  }

  // --- Name servers ---
  const privateIp = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe80:|fd|fc|127\.)/i.test(String(a));
  let publicDns = [];
  for (const d of rowsOf('accounts.dns')) {
    const odds = (d.staticServers || []).filter((a) => !privateIp(a) && !RULES.publicResolvers.includes(String(a).trim()));
    publicDns = publicDns.concat((d.staticServers || []).filter((a) => RULES.publicResolvers.includes(String(a).trim())));
    if (!odds.length) continue;
    const tm = timingOf(d.dates, ctx);
    addChange({ id: 'change:dns:' + S.rowKey('accounts.dns', d), group: 'accounts-network', part: 'dns', checkIds: ['accounts.dns'], title: 'Name servers set by hand on ' + cut(d.interfaceAlias || 'a network connection', 40),
      why: ['Web addresses are looked up at ' + odds.slice(0, 3).map((a) => cut(a, 45)).join(', ') + ', which is not a well-known name server or the router.', whenSentence(tm, 'Set', ctx)],
      severity: 'ask', tm, fixByHand: 'Set the connection back to "Automatic (DHCP)" in Settings, Network.' });
  }

  // --- Ports forwarded ---
  for (const p of rowsOf('accounts.portproxy')) {
    const tm = timingOf(p.dates, ctx);
    addChange({ id: 'change:portproxy:' + S.rowKey('accounts.portproxy', p), group: 'accounts-network', part: 'portproxy', checkIds: ['accounts.portproxy'], title: 'A port is forwarded to another computer',
      why: ['Connections to ' + cut(p.listen, 60) + ' are passed on to ' + cut(p.connect, 60) + '.', whenSentence(tm, 'Set', ctx)], severity: 'action', keepSeverity: true, tm,
      rows: [{ checkId: 'accounts.portproxy', row: p }], actionId: 'remove-port-proxy' });
  }

  // --- Browser extensions ---
  for (const x of rowsOf('accounts.extensions')) {
    const tm = timingOf(x.dates, ctx);
    const perms = (x.permissions || []).map((p) => lower(p));
    const risky = perms.filter((p) => RULES.riskyPermissions.includes(p));
    const oddPlace = RULES.oddInstallLocations.includes(x.installLocation) || !!x.outsidePath;
    const forced = x.forcedByPolicy === true && !orgFor(tm);
    const orgForced = x.forcedByPolicy === true && orgFor(tm) && !oddPlace;
    const recent = tm.timing === 'inside' || tm.timing === 'possibly-inside';
    if (!oddPlace && !forced && !recent) continue;
    const why = [];
    if (oddPlace) why.push(x.outsidePath ? 'It was loaded from a folder, not installed from the store: ' + cut(x.outsidePath, 120) : 'It was not installed from the store.');
    if (forced) why.push('A policy forces it to stay installed.');
    if (risky.length) why.push('It can read and change ' + (risky.some((p) => p.includes('*') || p === '<all_urls>') ? 'every web page, including banking' : 'what the browser does') + '.');
    why.push(whenSentence(tm, 'Installed', ctx));
    addChange({ id: 'change:extension:' + S.rowKey('accounts.extensions', x), group: 'accounts-network', part: 'extensions', checkIds: ['accounts.extensions'],
      title: (x.browser === 'edge' ? 'Edge' : 'Chrome') + ' extension: ' + cut(x.name || x.extensionId, 60), why,
      severity: oddPlace || forced || risky.length ? 'action' : 'ask', keepSeverity: oddPlace || forced, tm, policy: orgForced,
      fixByHand: orgForced ? 'A policy keeps it installed: ask the organisation\'s IT.' : 'Remove it in the browser\'s extensions page with the customer.' });
  }

  // ---- 3. "Could not check" rows, one per check that did not look properly --
  const securityLog = new Set(['accounts.signins', 'accounts.events']);
  const coverageRows = [];
  for (const id of expected) {
    const def = S.CHECKS[id];
    const st = state.get(id);
    const c = byId.get(id);
    const reasons = [];
    const why = [];
    let errorCode = null;
    let detail = null;
    const rows = c && Array.isArray(c.rows) ? c.rows.length : 0;
    if (st === 'missing') { reasons.push('missing'); why.push('This check was not run.'); }
    else if (st === 'doubled') { reasons.push('malformed'); why.push('This check came back twice, so neither result is trusted.'); }
    else if (st === 'malformed') { reasons.push('malformed'); errorCode = 'malformed-output'; why.push(S.FAIL_CODES['malformed-output'].note); }
    else {
      if (c.status === 'failed' || c.status === 'timedOut' || c.status === 'skipped') {
        errorCode = S.errorCode(c) || 'error';
        reasons.push(c.status);
        why.push(S.FAIL_CODES[errorCode].note);
        const tail = typeof c.error === 'string' && c.error.includes(':') ? c.error.slice(c.error.indexOf(':') + 1).trim() : '';
        detail = tail ? tail.slice(0, 300) : null;
        if (rows) why.push(rows === 1 ? 'It did read one item before it stopped, and that has been used.' : 'It did read ' + rows + ' items before it stopped, and those have been used.');
      }
      if (c.truncated === true) { reasons.push('truncated'); why.push('There was more than this check could list: it stopped at ' + (rows === 1 ? 'one item.' : rows + ' items.')); }
      const from = toMs(c.coverageFrom);
      if (def.coverage && from !== null && from > ctx.sinceMs) { reasons.push('coverage-short'); }
      else if (def.coverage && from === null && (c.status === 'ok' || c.status === 'empty')) { reasons.push('coverage-unknown'); why.push('Windows did not say how far back this record goes, so we cannot say it covers the chosen date.'); }
    }
    if (id === 'settings.defender' && facts.defenderNotRead && !reasons.length) { reasons.push('status-not-read'); why.push('Microsoft Defender did not say whether it is protecting this PC, and no other antivirus is registered in its place.'); }
    if (!reasons.length) continue;
    const row = {
      id: 'check:' + id, kind: 'check', group: def.group, title: def.title, checkId: id, status: 'could-not-check', severity: null,
      why, reason: reasons[0], reasons, errorCode, detail, rowsRead: rows, notApplicable: errorCode === 'not-applicable' && reasons.length === 1,
      notes: st === 'sound' && Array.isArray(c.notes) ? c.notes.slice() : [], evidence: [], checkIds: [id],
    };
    for (const n of row.notes) row.why.push('Note: ' + n);
    // Fix-and-join (logic ADV2-22): the date the record reaches back to travels with the row.
    if (reasons.includes('coverage-short')) { row.coverageFrom = c.coverageFrom; coverageRows.push({ row, from: c.coverageFrom, id }); }
    findings.push(row);
  }
  // Coverage wording: "Sign-ins before Sat 12 Dec" and its likes. One row for the Security log.
  const sec = coverageRows.filter((x) => securityLog.has(x.id));
  if (sec.length) {
    const from = sec.map((x) => x.from).sort().pop();
    const keep = sec.find((x) => x.id === 'accounts.signins') || sec[0];
    keep.row.title = 'Sign-ins before ' + fmtDay(from, ctx.offset);
    keep.row.id = 'check:security-log';
    keep.row.checkIds = sec.map((x) => x.id);
    keep.row.coverageFrom = from;
    keep.row.why.unshift('Windows\' security log only goes back to ' + fmtShortDay(from, ctx.offset) + ' on this PC.');
    if (sec.some((x) => x.id === 'accounts.events')) keep.row.why.push('Accounts made, changed or removed before then were checked from the list of accounts and their folders instead, which shows new and removed accounts and password changes but not every change.');
    for (const x of sec) if (x !== keep) findings.splice(findings.indexOf(x.row), 1);
  }
  const LOG_NAMES = { 'settings.defenderevents': 'Defender\'s log', 'settings.antivirushistory': 'The Application log', 'settings.services': 'The System log', 'settings.devices': 'The device log',
    'settings.recyclebin': 'The Recycle Bin', 'accounts.remotesignins': 'Remote Desktop\'s logs' };
  for (const x of coverageRows.filter((y) => !securityLog.has(y.id))) {
    x.row.title = x.row.title + ' before ' + fmtDay(x.from, ctx.offset);
    x.row.why.unshift((LOG_NAMES[x.id] || 'Windows\' record') + ' only goes back to ' + fmtShortDay(x.from, ctx.offset) + ' on this PC.');
  }
  // Whether Windows still gets security updates, when it cannot be told.
  if (winSound && support.status === 'unknown') {
    findings.push({ id: 'check:windows-support', kind: 'check', group: 'security', title: 'Whether Windows still gets security updates', checkId: 'settings.windows', status: 'could-not-check', severity: null,
      why: [support.sentence], reason: 'not-in-table', reasons: ['not-in-table'], errorCode: null, detail: null, rowsRead: 1, notApplicable: false, notes: [], evidence: [], checkIds: ['settings.windows'] });
  }

  // ---- 4. "Clear" rows, built only from the parts that looked properly ----
  const partOk = (part) => (PART_CHECKS[part] || []).every((id) => looked(id)) && !usedParts.has(part);
  for (const g of GROUPS) {
    const spec = CLEAR_PARTS[g];
    const ok = spec.order.filter((p) => {
      if (!PART_CHECKS[p].some((id) => expectSet.has(id))) return false;
      if (!partOk(p)) return false;
      // Parts that need more than "the check looked".
      if (p === 'tamper') return defenderInCharge && defRow.tamperProtection === true;
      if (p === 'defender') return defenderInCharge || otherActive.length > 0;
      // Fix-and-join (logic ADV2-02): "antivirus" is only claimed when some product is on.
      if (p === 'antivirus') return products.length > 0 && (defenderInCharge || otherActive.length > 0);
      // Fix-and-join (logic ADV2-06): an account made and removed without ever being
      // signed in to leaves no folder, so only event 4726 shows it. "No deleted
      // accounts" needs the account events check to have run (ok or empty, not cut
      // short). A log that does not reach back far enough is allowed, because its
      // own row ("Sign-ins before ...") says what that means, as the approved sample does.
      if (p === 'deleted-accounts') { const ev = byId.get('accounts.events'); return sound('accounts.events') && (ev.status === 'ok' || ev.status === 'empty') && ev.truncated !== true; }
      if (p === 'windows') return !!winRow;
      return true;
    });
    if (!ok.length) continue;
    // With another antivirus in charge, tamper protection is Defender's business, not this PC's:
    // "<antivirus> in place of Defender" takes its place in the title.
    const headSpec = g === 'security' && !defenderInCharge && otherActive.length ? spec.headline.map((p) => (p === 'tamper' ? 'defender' : p)) : spec.headline;
    const headline = headSpec.filter((p) => ok.includes(p));
    const extras = ok.filter((p) => !headline.includes(p));
    const titleParts = headline.length ? headline : extras.splice(0, Math.min(extras.length, 3));
    const label = (p) => {
      if (p === 'defender' && !defenderInCharge && otherActive.length) return cut(otherActive[0].displayName, 60) + ' in place of Defender';
      return spec.labels[p];
    };
    const title = capital(titleParts.map(label).join(', '));
    const why = [];
    if (g === 'security') {
      why.push('All as expected.');
      if (winSound && support.status === 'supported') why.push(support.sentence);
      if (selfExclusions) why.push(plural(selfExclusions, 'exclusion in Defender belongs', 'exclusions in Defender belong') + ' to installed security software, which adds them for itself.');
      if (otherActive.length && !titleParts.includes('defender')) why.push(cut(otherActive[0].displayName, 60) + ' is protecting this PC in place of Defender.');
    } else if (g === 'damage') {
      const src = titleParts.map((p) => spec.sources[p]).filter(Boolean);
      why.push(src.length ? capital(listText(src)) + ' checked.' : 'All as expected.');
    } else {
      const un = extras.filter((p) => spec.unchanged.includes(p));
      why.push(un.length ? capital(listText(un.map((p) => spec.labels[p]))) + ' unchanged.' : 'All as expected.');
      for (const p of un) extras.splice(extras.indexOf(p), 1);
      if (oldHostLines) why.push('The hosts file has ' + plural(oldHostLines, 'line', 'lines') + ' from before the chosen date.');
      if (publicDns.length) why.push('A well-known name server is set by hand (' + Array.from(new Set(publicDns)).slice(0, 2).join(', ') + '), which people choose on purpose.');
      const oldClear = cleared.filter((x) => x.tm.timing === 'before');
      if (oldClear.length && !usedParts.has('logscleared')) why.push('A log was last wiped before the chosen date, on ' + fmtShortDay(oldClear[oldClear.length - 1].tm.utc, ctx.offset) + '.');
    }
    if (extras.length) why.push('Also checked: ' + listText(extras.map(label)) + '.');   // review ADV2-24: no double negative after "as expected"
    // CR-01: only an 'empty' check is worded as nothing found, and always "in what we checked".
    const emptyParts = ok.filter((p) => PART_CHECKS[p].every((id) => byId.get(id).status === 'empty'));
    if (emptyParts.length) why.push('For ' + listText(emptyParts.map((p) => EMPTY_NOUNS[p] || spec.labels[p])) + ': nothing found in what we checked.');
    const checkIds = Array.from(new Set(ok.flatMap((p) => PART_CHECKS[p])));
    findings.push({
      id: 'clear:' + g, kind: 'check', group: g, title, checkId: checkIds[0], status: 'clear', severity: null, why, reason: null, reasons: [], errorCode: null, detail: null,
      rowsRead: checkIds.reduce((n, id) => n + (byId.get(id).rows || []).length, 0), notApplicable: false, notes: [], evidence: [], checkIds,
      parts: ok.map((p) => ({ part: p, label: label(p), checks: PART_CHECKS[p].slice() })),
    });
  }

  // ---- 5. Facts for the reinstall advice ---------------------------------
  const outFacts = {};
  if (REINSTALL_THRESHOLDS_STAGE2.protectionOffFromScan && (facts.protectionOffNow || facts.protectionOffInPeriod || facts.exclusionAdded)) outFacts.protectionOff = true;
  if (REINSTALL_THRESHOLDS_STAGE2.logsClearedFromScan && clearedIn.length) outFacts.logsCleared = true;
  if (typeof facts.standardUser === 'boolean') outFacts.standardUser = facts.standardUser;
  if (typeof facts.adminApprovalSeen === 'boolean') outFacts.adminApprovalSeen = facts.adminApprovalSeen;

  // Order within each group: decisions first (most serious first), then could-not-check, then clear.
  const ORDER = ['needs-decision', 'could-not-check', 'left', 'fixed', 'clear'];
  const pos = new Map(findings.map((f, i) => [f, i]));
  findings.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || ORDER.indexOf(a.status) - ORDER.indexOf(b.status)
    || (SEV[b.severity] || 0) - (SEV[a.severity] || 0) || pos.get(a) - pos.get(b));

  return {
    findings,
    facts: outFacts,
    windows: winSound ? support : null,
    organisation,
    checks: { all: S.STAGE2_CHECK_IDS.length, expected: expected.length, looked: expected.filter((id) => sound(id) && (byId.get(id).status === 'ok' || byId.get(id).status === 'empty')).length },
    problems,
  };
}

/**
 * Does the WinHttpSettings value (hex text) name a proxy? Layout from memory
 * [VERIFY]: DWORD 0x18, DWORD counter, DWORD flags (1 = direct; 2 set = proxy).
 * Returns false when the value cannot be read: never claims a proxy it cannot see.
 */
function winhttpProxy(hex) {
  const s = String(hex || '').replace(/[^0-9a-f]/gi, '');
  if (s.length < 24) return false;
  const byte = (i) => parseInt(s.slice(i * 2, i * 2 + 2), 16);
  const flags = byte(8) | (byte(9) << 8) | (byte(10) << 16) | (byte(11) << 24);
  return (flags & 2) === 2;
}

/**
 * The second-stage reinstall reasons the findings show (judge.reinstallAdvice
 * adds them). Each finding carries the reason ids it can raise in `reinstall`.
 * @param {object[]} findings
 * @param {object} [thresholds]  overrides for REINSTALL_THRESHOLDS_STAGE2
 * @returns {{id: string, detail: string|null, findingIds: string[]}[]}
 */
function reinstallReasons(findings, thresholds) {
  const th = Object.assign({}, REINSTALL_THRESHOLDS_STAGE2, plain(thresholds) ? thresholds : {});
  const out = new Map();
  for (const f of Array.isArray(findings) ? findings : []) {
    if (!plain(f) || f.kind !== 'change' || !Array.isArray(f.reinstall)) continue;
    if (f.organisation && !th.organisationCounts) continue;
    for (const id of f.reinstall) {
      if (id === 'windows-out-of-support' && !th.windowsOutOfSupportCounts) continue;
      if (id === 'debugger-or-shell-replaced' && !th.debuggerOrShellRecommends) continue;
      if (id === 'deep-persistence' && !th.deepPersistenceFromScan) continue;
      if (id === 'logs-cleared' && !th.logsClearedFromScan) continue;
      if (id === 'new-or-hidden-admin-account' && !th.newAdminAccountRecommends && !th.hiddenAdminRecommends) continue;
      if (!out.has(id)) out.set(id, { id, detail: null, findingIds: [], titles: [] });
      const r = out.get(id);
      r.findingIds.push(f.id);
      r.titles.push(f.title);
    }
  }
  return Array.from(out.values()).map((r) => ({ id: r.id, detail: r.titles.slice(0, 3).join('; ') + (r.titles.length > 3 ? '; and ' + (r.titles.length - 3) + ' more.' : '.'), findingIds: r.findingIds }));
}

// Facts where the risky answer is false rather than true.
const FACT_RISKY_WHEN_FALSE = Object.freeze(['standardUser']);

/**
 * Facts from the scan joined with the technician's own answers. A fact one
 * side does not know (left out or null) comes from the other side. When both
 * know it, the answer that RAISES the advice wins: the technician can add a
 * reason the scan missed, but a scan finding is never cancelled by a tick
 * (lowering the advice needs judge.overrideReinstall and a typed reason).
 */
function mergeFacts(fromScan, fromTechnician) {
  const a = plain(fromScan) ? fromScan : {};
  const b = plain(fromTechnician) ? fromTechnician : {};
  const out = {};
  for (const k of new Set(Object.keys(a).concat(Object.keys(b)))) {
    const x = a[k] == null ? null : a[k];
    const y = b[k] == null ? null : b[k];
    if (x === null || y === null) { out[k] = x === null ? y : x; continue; }
    if (typeof x === 'boolean' && typeof y === 'boolean') out[k] = FACT_RISKY_WHEN_FALSE.includes(k) ? x && y : x || y;
    else out[k] = y;
  }
  return out;
}

module.exports = {
  // tables
  GROUPS, RULES, SELF_EXCLUDING_PRODUCTS, DEFENDER_NAMES, SAFEBOOT_REMOTE_NAMES, BUILT_IN_RIDS, SERVICES_KEEP_ON, SERVICES_MUST_EXIST, AUDIT_THAT_MATTERS,
  LOCKIN_TEXT, LOCKIN_ONLY_IF_RECENT, FACT_RISKY_WHEN_FALSE, CLEAR_PARTS, EMPTY_NOUNS, PART_CHECKS, STRENGTH, REINSTALL_REASONS_STAGE2, REINSTALL_THRESHOLDS_STAGE2, SUPPORT,
  // judgement
  judgeSettings, windowsSupport, reinstallReasons, mergeFacts,
  // helpers worth testing on their own
  timingOf, whenSentence, winhttpProxy, fmtTime, fmtDay,
};
