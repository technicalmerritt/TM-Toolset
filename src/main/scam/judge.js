'use strict';

// Scam recovery: judgement.
//
// Pure functions, no I/O. Takes the settled check results of the three
// collectors (schema.settleChecks) and turns them into findings: the ONE list
// that the tiles, the result rows, the report and the timeline are all built
// from.
//
// Rules that hold everywhere (from the second-pass review):
//
//   * A check that failed, timed out, was skipped, was cut short or does not
//     reach back to the chosen date ALWAYS becomes a visible "could not check"
//     row with its reason (CR-01). Only a check that looked properly and found
//     nothing that needs a decision becomes a "nothing found" row.
//   * Severity comes from timing (first seen on or after the chosen date; used
//     since; arrived during a remote session) and from persistence (a service,
//     starts with Windows, unattended access). Never from which program it is.
//   * A 'weak' identity is never a finding on its own.
//   * Tier 4 tools and accessibility software are context: never described as
//     remote-control programs and never offered for removal.
//   * Programs that are part of Windows (Quick Assist) are on every PC, so
//     their being there means nothing: only signs of USE count.
//   * "First seen" is the earliest believable date (timeline.firstSeen).
//   * Whether a Syncro agent is ours is decided by the main process and handed
//     in as true / false / null. This file never reads the account name and
//     never copies a collector row into its output, so the name cannot leak.
//   * New programs are ranked by explicit reasons, never by a number. What is
//     hidden as routine is counted and listed, never dropped.
//   * A program whose arrival cannot be dated is never waved through: it is
//     listed under "date not known", the check that found it reads "could not
//     check", and one the never-hide rules catch is shown as a row as well.
//   * A tool's own log that was written to since the chosen date but could not
//     be read or dated means "may have been used since", never "not used".
//   * "Every check ran" is only ever said when every check did.
//
// Everything a person reads (title, why[], reason text) is plain UK English.

const S = require('./schema.js');
const T = require('./timeline.js');
const O = require('./owner.js');
const JS = require('./judge-settings.js');

// ---------------------------------------------------------------------------
// The matcher (identify.js), behind a parameter so tests can pass a stub
// ---------------------------------------------------------------------------

/** identify.js bound to a tool list: the shape judgeScan's `deps.matcher` takes. */
function bindMatcher(identify, db) {
  return {
    identifyFile: (row) => identify.identifyFile(row, db),
    identifyName: (name, opts) => identify.identifyName(name, db, opts),
    identifyService: (row) => identify.identifyService(row, db),
    identifyUninstall: (row) => identify.identifyUninstall(row, db),
    findTool: (id) => identify.findTool(db, id),
  };
}

let shipped = null;
function defaultMatcher() {
  if (!shipped) shipped = bindMatcher(require('./identify.js'), require('./rmm-db.json'));
  return shipped;
}

// ---------------------------------------------------------------------------
// Tables the owner will tune. Data only; the rules that use them are below.
// ---------------------------------------------------------------------------

// Tool kinds that are part of Windows. Presence is not a finding; use is.
const BUILT_IN_KINDS = Object.freeze(['windows-store-app', 'windows-builtin']);
// Evidence kinds that show a program being USED rather than merely present.
const USE_EVIDENCE = Object.freeze(['process', 'prefetch', 'toollog', 'pca']);

// Tool logs: the file name looked up in the tool list to get the tool's name
// and tier, and what to call the tool when the list has no entry.
const TOOLLOG_TOOL = Object.freeze({
  supremo: { probe: 'supremo.exe', name: 'Supremo' },
  anydesk: { probe: 'anydesk.exe', name: 'AnyDesk' },
  teamviewer: { probe: 'teamviewer.exe', name: 'TeamViewer' },
  ultraviewer: { probe: 'ultraviewer_desktop.exe', name: 'UltraViewer' },
  'quick-assist': { probe: 'quickassist.exe', name: 'Quick Assist', kind: 'windows-store-app' },
  'chrome-remote-desktop': { probe: 'remoting_host.exe', name: 'Chrome Remote Desktop' },
  'zoho-assist': { probe: 'zohours.exe', name: 'Zoho Assist' },
});
// Artefacts that mean "set up to be reached with nobody at the PC".
const UNATTENDED_ARTEFACTS = Object.freeze(['chrome-remote-desktop.host-json']);

// NEW PROGRAMS: what is hidden as routine. Hidden items are always counted
// and listed (newPrograms.hidden), never dropped. The never-hide list below
// is tested FIRST and always wins.
const AUTO_HIDE = Object.freeze({
  // 1. Windows itself: Windows says the file is its own, or it sits in one of
  //    Windows' own update folders.
  windowsFolders: ['\\windows\\winsxs\\', '\\windows\\softwaredistribution\\', '\\windows\\servicing\\', '\\$windows.~bt\\', '\\windows\\system32\\', '\\windows\\syswow64\\'],
  // 2. Routine publishers. Needs a signature with Status Valid, the signer on
  //    this list (compared after normalising case and punctuation) AND the
  //    file in one of the usual places below. Never taken from the company
  //    name inside the file, which anyone can fake. Bench-owed: the exact
  //    signer strings are from memory.
  routinePublishers: [
    'Microsoft Corporation', 'Microsoft Windows', 'Microsoft Windows Publisher', 'Google LLC', 'Mozilla Corporation',
    'Adobe Inc.', 'Adobe Systems Incorporated', 'Apple Inc.', 'Intel Corporation', 'NVIDIA Corporation',
    'Advanced Micro Devices, Inc.', 'Realtek Semiconductor Corp.', 'HP Inc.', 'Dell Inc', 'Dell Technologies Inc.',
    'Lenovo', 'ASUSTeK COMPUTER INC.', 'Acer Incorporated', 'Canon Inc.', 'Seiko Epson Corporation', 'Brother Industries, Ltd.',
  ],
  routineFolders: ['\\program files\\', '\\program files (x86)\\', '\\windowsapps\\', '\\programdata\\microsoft\\',
    '\\appdata\\local\\microsoft\\', '\\appdata\\local\\google\\', '\\appdata\\local\\mozilla'],
  // 3. Antivirus engine and definition updates (validly signed only).
  securityUpdateNames: ['mpsigstub.exe', 'mpcmdrun.exe', 'mpam-fe.exe', 'mpam-d.exe'],
  securityUpdateFolders: ['\\windows defender\\platform\\', '\\microsoft\\windows defender\\'],
  // 4. Our own tools: anything under a folder the caller names (the TM
  //    Toolset stick and its tools). "Appeared after the job began" is NOT a
  //    reason to hide: a scammer who is still connected can drop files too.
});

const NEVER_HIDE = Object.freeze({
  // Parts of Windows that can hand over the screen or a command line.
  builtInRemote: ['quickassist.exe', 'msra.exe', 'mstsc.exe', 'sshd.exe', 'ssh.exe', 'winrs.exe', 'tscon.exe', 'psr.exe'],
  // Apps from routine publishers that can share the screen. Most are on the
  // tool list as context entries; this is the net for the ones that are not.
  screenSharing: ['zoom.exe', 'ms-teams.exe', 'teams.exe', 'webex.exe', 'webexmta.exe', 'ciscowebexstart.exe', 'g2mcomm.exe',
    'gotomeeting.exe', 'discord.exe', 'whatsapp.exe', 'telegram.exe', 'slack.exe', 'remoting_host.exe'],
  // Signature statuses that count as "not signed" for the never-hide rule
  // (in a folder users can write to) and for the reinstall advice.
  // NotChecked and CheckFailed are NOT here: not looked at is not unsigned.
  unsignedStatuses: ['NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError'],
});

// Words in a name, description or product that make a program sound like a
// remote-support tool. A reason for ranking, never a finding on its own.
const REMOTE_WORDS = Object.freeze(['remote', 'support', 'assist', 'assistance', 'viewer', 'vnc', 'rmm', 'desk', 'control', 'helpdesk', 'quicksupport']);
// The same idea for names with no gaps in them. Windows' run records are all
// in capitals (REMOTESUPPORT.EXE), so whole words cannot be picked out: these
// are looked for anywhere in a file name. Kept short, and without "desk",
// "control" and "viewer", which sit inside too many ordinary names
// (DESKTOP, CONTROL.EXE, PHOTOVIEWER).
const REMOTE_NAME_PARTS = Object.freeze(['remote', 'support', 'helpdesk', 'assist', 'vnc', 'rmm']);
// Ordinary parts of Windows whose names trip the words above. They are not
// "remote-sounding" (control.exe is Control Panel). This only switches off
// that one reason: every other rule still applies to a file with this name.
const NOT_REMOTE_NAMES = Object.freeze(['control.exe']);

const NEW_PROGRAM_RULES = Object.freeze({
  // About this many rows are shown; the rest stay in the list, marked collapsed.
  visibleCap: 15,
  // A program first seen within this many minutes before a remote session
  // began, or during it, "arrived during a remote session".
  sessionMarginMinutes: 10,
});

// The reasons a new program is listed. `text` is what the technician reads.
const PROGRAM_REASONS = Object.freeze({
  'system-in-user-session': 'It is running as the system account on someone\'s desktop, which ordinary programs do not do.',
  'service-plus-desktop-process': 'It has a background service and is also running on the desktop, the way remote-control programs do.',
  'typed-name': 'Its name contains what the customer remembers the program being called.',
  'built-in-remote': 'It is a part of Windows that lets someone else see or control this PC, and it was run for the first time since the chosen date.',
  'screen-sharing-app': 'It can share the screen with someone else.',
  'weak-list-match': 'It has something in common with a remote-control program on our list, but not enough to say it is one.',
  'runs-as-service': 'It was set up as a background service.',
  'starts-with-windows': 'It starts by itself when Windows starts.',
  'firewall-rule': 'Windows Firewall has a rule that lets it accept connections.',
  'firewall-prompt-allowed': 'Someone clicked "Allow" when Windows Firewall asked about it.',
  'remote-sounding-name': 'Its name or description sounds like a remote-support tool.',
  'arrived-during-session': 'It arrived while a remote session was going on.',
  'downloaded': 'It was downloaded from the internet.',
  'user-folder': 'It is in a folder that needs no administrator rights to write to.',
  'not-signed': 'It is not signed, so nothing vouches for who made it.',
  'signature-not-valid': 'It has a signature that is not valid. That is worse than no signature.',
  'signature-not-checked': 'Its signature was not checked.',
  'signed': 'It is signed.',
  'running-now': 'It is running now.',
  'file-gone': 'The program file is no longer there.',
  'ran-no-file-seen': 'Windows recorded it running for the first time since the chosen date, but no new program file of that name was found. It may have been deleted since, or it may be an older program that was run for the first time.',
  'cloud-only': 'The file is in OneDrive and not on this PC, so it was not opened.',
  'publisher-not-verified': 'The publisher named in the entry could not be confirmed from a signed file.',
});

// "Should Windows be reinstalled?" Every threshold in one place. These are the
// owner's to set: no public body publishes them (critic.md CR-02).
const REINSTALL_THRESHOLDS = Object.freeze({
  // RECOMMEND: a session with nobody at the PC. With no call times given, a
  // session counts as "outside the call" when it starts more than this many
  // minutes after the FIRST session of that tool ended...
  sameCallMinutes: 90,
  // ...and, when this is true, only if the tool had unattended access (a
  // service that starts with Windows, or saved access). Without it a second
  // session more likely means the customer was rung again and let them in.
  laterSessionNeedsUnattendedAccess: true,
  // When the call times ARE given (input.callWindows), a session outside all
  // of them by more than this margin counts, on the same unattended-access rule.
  callMarginMinutes: 30,
  // A single session longer than this many hours also counts. 0 = rule off.
  longSessionHours: 0,
  // RECOMMEND: an unidentified program that is still there, is not signed
  // (NEVER_HIDE.unsignedStatuses) and has persistence. Set to false to count
  // only persistence that needed administrator rights (a service, a
  // machine-wide start-up entry) and not a per-user start-up entry.
  perUserPersistenceCounts: true,
  // OFFER: does a check that was skipped because the source does not exist on
  // this version of Windows count as "a check could not run"? (It still
  // shows as a "could not check" row either way.)
  notApplicableCounts: false,
});

// Every reason id is in the contract (schema.REINSTALL_REASONS), including
// 'unidentified-program-persists' and 'grounds-not-confirmed', which began
// life here as local additions.
const REINSTALL_REASONS = S.REINSTALL_REASONS;

// What each level says, at the top of the report. Never "clean".
const REINSTALL_TEXT = Object.freeze({
  recommend: 'We recommend reinstalling Windows.',
  offer: 'Reinstalling Windows is the safest option. Here is why you might, and why you might not.',
  'no-reason-found': 'We found no reason to reinstall Windows. That is not the same as saying the PC is clean.',
});

// What a check that looked properly and found nothing says, in words a
// technician reads. (schema.CHECKS[id].emptyMeans is the contract's wording
// for the people who write collectors, and is never shown.)
const CLEAR_TEXT = Object.freeze({
  'quick.online': 'This PC has no network connection at the moment.',
  'quick.processes': 'No programs were found running.',
  'quick.services': 'No background services were found running.',
  'remote.uninstall': 'No installed programs were found.',
  'remote.services': 'No background services were found.',
  'remote.autoruns': 'Nothing is set to start by itself with Windows.',
  'remote.files': 'No program outside Windows is named by a service, a start-up entry or an installed program.',
  'remote.prefetch': 'Windows has no record of programs being run.',
  'remote.toollogs': 'None of the logs and settings that remote-control programs leave behind is on this PC.',
  'remote.syncro': 'No Syncro agent, and no trace of one, is on this PC.',
  'newprog.uninstall': 'No program has been installed since the chosen date.',
  'newprog.services': 'No background service has been added or changed since the chosen date.',
  'newprog.files': 'No new program file has appeared since the chosen date in the folders that were searched: this account\'s own folders, the folders every account shares, and the top of the main drive. Program Files and other accounts\' folders are not searched.',
  'newprog.prefetch': 'No program was run for the first time since the chosen date.',
  'newprog.pca': 'Windows 11\'s record shows no program opened since the chosen date.',
  'newprog.firewall': 'No firewall rule names a program outside Windows and its Store apps.',
});

// Why a check that ran is still "could not check".
const CHECK_REASON_TEXT = Object.freeze({
  'coverage-unknown': 'Windows did not say how far back this record goes, so we cannot say it covers the chosen date.',
  'dates-not-known': (n) => (n === 1 ? 'One program this check found has' : n + ' programs this check found have')
    + ' no date we can rely on, so we cannot say whether ' + (n === 1 ? 'it' : 'they') + ' arrived before or after the chosen date. '
    + (n === 1 ? 'It is' : 'They are') + ' listed under "Date not known".',
});
// Reasons that do not mean the check itself failed to look.
const SOFT_CHECK_REASONS = Object.freeze(['coverage-short', 'coverage-unknown', 'dates-not-known']);

const SEVERITY_RANK = { action: 3, ask: 2, info: 1 };
const LEVEL_RANK = { certain: 4, strong: 3, likely: 2, weak: 1 };
const STATUS_ORDER = ['needs-decision', 'could-not-check', 'left', 'fixed', 'clear'];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const lower = (p) => (typeof p === 'string' ? p.replace(/\//g, '\\').toLowerCase() : '');
// Quotes are taken off the ends with a loop: a pattern such as /"+$/ takes
// time that grows with the square of a long run of quotes.
const stripQuotes = (s) => { let a = 0; let b = s.length; while (a < b && s[a] === '"') a += 1; while (b > a && s[b - 1] === '"') b -= 1; return s.slice(a, b); };
const leaf = (p) => { const s = typeof p === 'string' ? stripQuotes(p.replace(/\//g, '\\')) : ''; const i = s.lastIndexOf('\\'); return i === -1 ? s : s.slice(i + 1); };
const ms = (utc) => (S.isIsoUtc(utc) ? Date.parse(utc) : null);
const raise = (sev) => (sev === 'info' ? 'ask' : 'action');
const cap = (sev, max) => (SEVERITY_RANK[sev] > SEVERITY_RANK[max] ? max : sev);

// The same normalising identify.js uses for signers: case, accents, punctuation and spaces ignored.
function foldKey(s) {
  return String(s == null ? '' : s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function signerOf(facts) {
  if (!facts) return '';
  if (typeof facts.signerName === 'string' && facts.signerName.trim()) return facts.signerName.trim();
  if (typeof facts.signerSubject === 'string') {
    const m = /(?:^|,)\s*CN=("(?:[^"]|"")*"|[^,]+)/i.exec(facts.signerSubject);
    if (m) return m[1].replace(/^"|"$/g, '').replace(/""/g, '"').trim();
  }
  return '';
}

function wordingOf(match) {
  const x = match || {};
  if (x.accessibility === true || x.kind === S.ACCESSIBILITY_KIND) return 'accessibility';
  const tier = S.TIERS[x.tier];
  return tier && tier.remoteControl ? 'remote-control' : 'context';
}

const isHit = (r) => !!r && typeof r.tool === 'string' && r.tool !== '' && (r.finding === true || (r.finding !== false && (r.level !== 'weak' || r.disguised === true)));
const isWeak = (r) => !!r && typeof r.tool === 'string' && r.tool !== '' && !isHit(r);
function best(results) {
  let b = null;
  for (const r of results) {
    if (!r || !r.tool) continue;
    if (!b || (LEVEL_RANK[r.level] || 0) + (r.disguised ? 0.5 : 0) > (LEVEL_RANK[b.level] || 0) + (b.disguised ? 0.5 : 0)) b = r;
  }
  return b;
}

// "https://www.example.com/a?b=c" -> "www.example.com". Only the host is kept:
// the rest of a download address can carry a token. Web and FTP addresses
// only (a file:// address holds a folder name, not a host). A backslash ends
// the host the way a slash does, a name and password before "@" and a port
// are dropped, and what is left must look like a host name or nothing is
// returned: this text is shown to a person.
function hostOf(url) {
  const s = String(url == null ? '' : url).trim().slice(0, 2048);
  const scheme = /^(?:https?|ftp):\/\//i.exec(s);
  if (!scheme) return null;
  let rest = s.slice(scheme[0].length);
  const end = rest.search(/[/\\?#]/);
  if (end !== -1) rest = rest.slice(0, end);
  const at = rest.lastIndexOf('@');
  if (at !== -1) rest = rest.slice(at + 1);
  const port = /:\d{1,5}$/.exec(rest);
  if (port) rest = rest.slice(0, port.index);
  rest = rest.toLowerCase();
  return rest.length <= 253 && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(rest) ? rest : null;
}

// The collector cuts Zone.Identifier text at schema.ZONE_TEXT_MAX_CHARS; this
// reads no more than a few times that, whatever it is handed.
const ZONE_READ_MAX = S.ZONE_TEXT_MAX_CHARS * 4;

/** The Zone.Identifier text of a downloaded file, read down to what is safe to show. */
function readZone(zoneText) {
  if (typeof zoneText !== 'string' || !zoneText) return null;
  // Line by line, first value wins. (One pattern over the whole text takes
  // time that grows with the square of its length.)
  const got = { zoneid: null, hosturl: null, referrerurl: null };
  for (const line of zoneText.slice(0, ZONE_READ_MAX).split(/\r\n|\n|\r/)) {
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim().toLowerCase();
    if (!own(got, k) || got[k] !== null) continue;
    const v = line.slice(eq + 1).trim();
    if (v) got[k] = v;
  }
  const zoneId = got.zoneid !== null && /^\d$/.test(got.zoneid) ? Number(got.zoneid) : null;
  return { zoneId, fromInternet: zoneId === 3 || zoneId === 4, host: hostOf(got.hosturl), referrerHost: hostOf(got.referrerurl) };
}

const USER_FOLDER = /^[a-z]:\\(users\\|programdata\\|windows\\temp\\|\$recycle\.bin\\|[^\\]+$)/;
// Folders only an administrator can write to. (A folder made at the top of
// C: is NOT one: Windows lets any signed-in user write to those.)
const ADMIN_FOLDER = /^[a-z]:\\(program files( \(x86\))?|windows)\\/;
// The narrower set used to say "this copy did not come from an installer":
// someone's own folders, the temp folder, the recycle bin or the top of a
// drive. ProgramData is left out: installed programs keep updaters there.
const STRAY_FOLDER = /^[a-z]:\\(users\\|windows\\temp\\|\$recycle\.bin\\|[^\\]+$)/;
function inUserFolder(path, origins) {
  if (Array.isArray(origins) && origins.includes('user-writable')) return true;
  return USER_FOLDER.test(lower(path));
}

function nameWords(text) {
  return String(text || '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
}

/** Does a file name (and, when given, the description and product inside the file) sound like a remote-support tool? */
function soundsRemote(name, facts) {
  if (NOT_REMOTE_NAMES.includes(String(name || '').toLowerCase())) return false;
  const words = nameWords(name).concat(facts ? nameWords(facts.description).concat(nameWords(facts.product)) : []);
  if (words.some((w) => REMOTE_WORDS.includes(w))) return true;
  const bare = String(name || '').toLowerCase().replace(/\.[a-z0-9]{1,5}$/, '');
  return REMOTE_NAME_PARTS.some((part) => bare.includes(part));
}

// ---------------------------------------------------------------------------
// New programs: hide, never hide, and which group
// ---------------------------------------------------------------------------

/**
 * Where one new, unidentified program goes. Pure, and exported so the tables
 * above can be tested on their own.
 *
 * @param {object} c  the candidate:
 *   path, name, facts (a file row's facts or null), origins, zone (readZone),
 *   service (bool), autorun (bool), firewall ({queryUser} or null),
 *   running (bool), systemInUserSession (bool), desktopProcess (bool),
 *   weakMatch (bool), fileGone (bool), cloudOnly (bool), duringSession (bool),
 *   installedEntry (bool: an installed-programs entry, not a file),
 *   ranOnly (bool: known only from Windows' record of it running; no file was seen)
 * @param {{ourPathPrefixes?: string[], routinePublishers?: string[], typedNameUsable?: boolean}} [opts]
 *   typedNameUsable false = the name the customer remembers is too short to
 *   search with (schema.TOOL_NAME_MIN), so a 'typed-name' origin is ignored.
 * @returns {{place: 'finding'|'hidden'|'quiet', group: string|null, hideRule: string|null, neverHide: string[], reasons: string[]}}
 */
function classifyProgram(c, opts) {
  const o = opts || {};
  const facts = c.facts || null;
  const path = lower(c.path);
  const name = (typeof c.name === 'string' && c.name ? c.name : leaf(c.path)).toLowerCase();
  const sig = facts ? facts.sigStatus : null;
  const valid = sig === 'Valid';
  const unsigned = NEVER_HIDE.unsignedStatuses.includes(sig);
  const signer = valid ? foldKey(signerOf(facts)) : '';
  const routine = new Set(AUTO_HIDE.routinePublishers.concat(Array.isArray(o.routinePublishers) ? o.routinePublishers : []).map(foldKey));
  const userFolder = !!c.path && inUserFolder(c.path, c.origins);
  const persistence = !!c.service || !!c.autorun;
  const reasons = [];
  const add = (r) => { if (!reasons.includes(r)) reasons.push(r); };

  // --- reasons ---
  if (c.systemInUserSession) add('system-in-user-session');
  if (c.service && c.desktopProcess) add('service-plus-desktop-process');
  if (Array.isArray(c.origins) && c.origins.includes('typed-name') && o.typedNameUsable !== false) add('typed-name');
  if (NEVER_HIDE.builtInRemote.includes(name)) add('built-in-remote');
  if (NEVER_HIDE.screenSharing.includes(name)) add('screen-sharing-app');
  if (c.weakMatch) add('weak-list-match');
  if (c.service) add('runs-as-service');
  if (c.autorun) add('starts-with-windows');
  if (c.firewall) add(c.firewall.queryUser ? 'firewall-prompt-allowed' : 'firewall-rule');
  if (soundsRemote(c.name || leaf(c.path), facts)) add('remote-sounding-name');
  if (c.duringSession) add('arrived-during-session');
  if (c.zone && c.zone.fromInternet) add('downloaded');
  if (userFolder) add('user-folder');
  if (c.fileGone) add('file-gone');
  if (c.ranOnly) add('ran-no-file-seen');
  if (c.cloudOnly) add('cloud-only');
  if (c.installedEntry && !facts) add('publisher-not-verified');
  if (facts) add(valid ? 'signed' : sig === 'NotSigned' ? 'not-signed' : unsigned ? 'signature-not-valid' : 'signature-not-checked');
  if (c.running) add('running-now');

  // --- behaves like remote control: explicit combinations, no score ---
  const has = (r) => reasons.includes(r);
  const fw = has('firewall-rule') || has('firewall-prompt-allowed');
  // A remote-sounding NAME with persistence is not enough when the file is
  // validly signed and sits where only an administrator can write: that is
  // every maker's "Support Assistant" and every printer's "Remote Setup".
  // (Persistence still raises such a row's severity; see place() in judgeScan.)
  const signedInAdminFolder = valid && !userFolder && ADMIN_FOLDER.test(path);
  const actsRemote = has('system-in-user-session') || has('service-plus-desktop-process') || has('typed-name')
    || (fw && persistence) || (has('remote-sounding-name') && (fw || (persistence && !signedInAdminFolder)));

  // --- never hide (tested first, always wins) ---
  const neverHide = [];
  if (has('built-in-remote')) neverHide.push('built-in-remote');
  if (has('screen-sharing-app')) neverHide.push('screen-sharing-app');
  if (c.weakMatch) neverHide.push('weak-list-match');
  if (actsRemote) neverHide.push('acts-like-remote-control');
  if (unsigned && userFolder) neverHide.push('unsigned-in-user-folder');

  // --- hide as routine ---
  let hideRule = null;
  if (!neverHide.length) {
    const ours = (Array.isArray(o.ourPathPrefixes) ? o.ourPathPrefixes : []).map((p) => S.pathKey(p)).filter(Boolean);
    const key = S.pathKey(c.path);
    if (key && ours.some((p) => key === p || key.startsWith(p + '\\'))) hideRule = 'our-tools';
    else if (facts && facts.isOsBinary === true) hideRule = 'windows-itself';
    else if (valid && routine.has(signer) && AUTO_HIDE.windowsFolders.some((f) => path.includes(f))) hideRule = 'windows-itself';
    else if (valid && routine.has(signer) && (AUTO_HIDE.securityUpdateNames.includes(name) || AUTO_HIDE.securityUpdateFolders.some((f) => path.includes(f)))) hideRule = 'security-update';
    else if (valid && routine.has(signer) && AUTO_HIDE.routineFolders.some((f) => path.includes(f))) hideRule = 'routine-publisher';
  }
  if (hideRule) return { place: 'hidden', group: null, hideRule, neverHide, reasons };

  // --- which group ---
  if (actsRemote || has('built-in-remote')) return { place: 'finding', group: 'acts-like-remote-control', hideRule: null, neverHide, reasons };
  const unknown = !valid || userFolder || has('downloaded') || persistence || c.fileGone || c.ranOnly || c.weakMatch || has('screen-sharing-app') || has('arrived-during-session');
  if (unknown) return { place: 'finding', group: 'new-and-unknown', hideRule: null, neverHide, reasons };
  // Validly signed, somewhere that needed administrator rights to write to,
  // no persistence: listed quietly, not as a row that needs a decision.
  return { place: 'quiet', group: 'new-known-publisher', hideRule: null, neverHide, reasons };
}

const HIDE_TEXT = Object.freeze({
  'windows-itself': 'Part of Windows',
  'routine-publisher': 'Updates and programs from well-known publishers, in their usual folders',
  'security-update': 'Antivirus updates',
  'our-tools': 'Our own tools',
});

// ---------------------------------------------------------------------------
// The main function
// ---------------------------------------------------------------------------

const AUTORUN_TEXT = { 'run-key': 'registry Run entry', 'runonce-key': 'registry RunOnce entry', 'startup-folder': 'Startup folder shortcut', 'scheduled-task': 'scheduled task' };
const KIND_TEXT = {
  'meeting-app': 'a meeting app. Someone in a call can be shown the screen or be given control of it',
  messenger: 'a messaging app. Some of these can share the screen',
  'tunnel-vpn': 'a tool that opens a private connection between this PC and another network',
  'file-sync': 'a file-copying and syncing tool',
  'terminal-client': 'a tool for connecting from this PC to other computers',
  'it-inventory': 'an IT management tool',
  'input-sharing': 'a tool for sharing a keyboard and mouse between computers',
  'windows-builtin': 'a part of Windows',
  'web-only': 'a service used through a web browser',
};

/**
 * Turn check results into findings.
 *
 * @param {object} input
 * @param {object[]} input.checks        settled CheckResults from the collectors (schema.settleChecks)
 * @param {string} input.sinceUtc        the chosen date
 * @param {string} [input.scanUtc]       when the scan ran (a collector's generatedAtUtc); used to refuse dates in the future
 * @param {object} [input.host]          a collector's host block (utcOffsetMinutes, computerName)
 * @param {boolean|null|object} [input.syncroMatched]  main's answer: is the Syncro account on this PC ours?
 *        true / false / null (could not compare), or one answer per registry view ({ HKLM32: true }).
 * @param {object} [input.overrides]     owner changes by finding id: { 'tool:teamviewer': { owner, reason, by, atUtc } }
 * @param {object} [input.facts]         what the technician or later checks know; see reinstallAdvice
 * @param {{fromUtc: string, toUtc: string}[]} [input.callWindows]  when the customer was on the phone, if known
 * @param {string} [input.typedName]     what the customer remembers the program being called
 * @param {string[]} [input.ourPathPrefixes]  folders holding our own tools (the stick), hidden from the new-programs list
 * @param {string[]} [input.routinePublishers]  extra signers to treat as routine (the installed antivirus)
 * @param {string[]} [input.expectedChecks]   check ids that should be present (default: all of them). A check
 *        that was handed in is always judged, whether or not it is named here; a list that names no check we
 *        know counts as "all of them". So this can only ever ask for more rows, never fewer.
 * @param {boolean|null} [input.workPc]    the technician's answer: the PC is used for work (second stage)
 * @param {string} [input.jobStartUtc]   when the job began: later events are the app's own (second stage)
 * @param {string} [input.timeZoneId]    the PC's Windows time zone id (collect-new context.clock.timeZoneId),
 *        so second-stage times from the other side of a clock change show that day's clock time
 * @param {{matcher?: object, reinstallThresholds?: object}} [deps]
 */
function judgeScan(input, deps) {
  const inp = plain(input) ? input : {};
  if (!S.isIsoUtc(inp.sinceUtc)) throw new TypeError('judgeScan: sinceUtc must be an ISO UTC date');
  const since = inp.sinceUtc;
  const sinceMs = Date.parse(since);
  const now = S.isIsoUtc(inp.scanUtc) ? inp.scanUtc : undefined;
  const dateOpts = { sinceUtc: since, nowUtc: now };
  const host = plain(inp.host) ? inp.host : {};
  const problems = [];
  // An offset no time zone has is not used: times are then shown in UTC.
  const offset = T.usableOffset(host.utcOffsetMinutes);
  if (host.utcOffsetMinutes != null && offset === null) problems.push('The time zone this PC reported could not be used, so times are shown in UTC.');
  const when = (utc, precision) => T.formatWhen(utc, { utcOffsetMinutes: offset, precision });
  const m = (deps && deps.matcher) || defaultMatcher();
  // The name the customer remembers. Too short to search with = not used.
  const typedRaw = typeof inp.typedName === 'string' ? inp.typedName.trim() : '';
  const typedUsable = typedRaw !== '' && S.usableToolName(typedRaw);
  if (typedRaw !== '' && !typedUsable) problems.push('The name the customer remembers is too short to search with, so it was not used.');

  // ---- 1. The checks, one per id ----------------------------------------
  // Expected = what the caller named (all of them when it named none we
  // know) PLUS every known check that was handed in. A failed check must get
  // its row even when the caller's list leaves it out.
  const named = Array.isArray(inp.expectedChecks) ? inp.expectedChecks.filter((id) => typeof id === 'string' && own(S.CHECKS, id)) : null;
  if (Array.isArray(inp.expectedChecks) && !named.length) problems.push('The list of checks to expect named no check we know, so every check is expected.');
  const expectSet = new Set(named && named.length ? named : S.CHECK_IDS);
  const byId = new Map();
  const state = new Map();     // id -> 'sound' | 'missing' | 'doubled' | 'malformed'
  let unknownChecks = 0;
  for (const raw of S.asArray(inp.checks)) {
    if (!plain(raw) || typeof raw.id !== 'string' || !own(S.CHECKS, raw.id)) { unknownChecks += 1; continue; }
    if (byId.has(raw.id)) { state.set(raw.id, 'doubled'); continue; }
    const c = S.normaliseCheck(raw);
    // A check that has been through stripMainOnly lacks the main-only fields:
    // put them back as null for the shape test only.
    const hide = S.MAIN_ONLY_FIELDS[S.CHECKS[c.id].row] || [];
    const probe = hide.length && Array.isArray(c.rows)
      ? Object.assign({}, c, { rows: c.rows.map((r) => { if (!plain(r)) return r; const x = Object.assign({}, r); for (const k of hide) if (!own(x, k)) x[k] = null; return x; }) })
      : c;
    byId.set(c.id, c);
    state.set(c.id, S.validateCheck(probe).length ? 'malformed' : 'sound');
  }
  if (unknownChecks) problems.push(unknownChecks + ' check result(s) with an unknown id were ignored.');
  for (const id of byId.keys()) expectSet.add(id);
  const expected = S.CHECK_IDS.filter((id) => expectSet.has(id));
  for (const id of expected) if (!byId.has(id)) state.set(id, 'missing');
  const rowsOf = (id) => (state.get(id) === 'sound' ? byId.get(id).rows : []);
  const usedBy = new Map();    // check id -> Set of finding ids that drew on it
  const markUsed = (checkIds, findingId) => { for (const id of checkIds) { if (!usedBy.has(id)) usedBy.set(id, new Set()); usedBy.get(id).add(findingId); } };

  // ---- 2. Facts joined across checks --------------------------------------
  const factsByPath = new Map();           // path key -> file facts row
  for (const id of ['remote.files', 'newprog.files']) for (const r of rowsOf(id)) if (r.exists && !factsByPath.has(S.pathKey(r.path))) factsByPath.set(S.pathKey(r.path), r);
  const procByPid = new Map();
  const procByPath = new Map();
  for (const r of rowsOf('quick.processes')) {
    procByPid.set(r.pid, r);
    if (r.path) { const k = S.pathKey(r.path); if (!procByPath.has(k)) procByPath.set(k, []); procByPath.get(k).push(r); if (!factsByPath.has(k)) factsByPath.set(k, r); }
  }
  const online = rowsOf('quick.online').some((r) => r.connectivity === 'internet');

  // ---- 3. Which tool is each thing? ---------------------------------------
  const tools = new Map();                 // tool id -> { match, items: Map }
  const weakPaths = new Set();             // files with a weak match only: they stay in the new-programs list
  const claimed = new Set();               // path keys that belong to a listed tool
  const claimedNames = new Set();          // prefetch / file names that belong to a listed tool
  function note(match, item) {
    if (isWeak(match)) { if (item.path) weakPaths.add(S.pathKey(item.path)); return false; }
    if (!isHit(match)) return false;
    let g = tools.get(match.tool);
    if (!g) { g = { match, items: new Map() }; tools.set(match.tool, g); }
    if ((LEVEL_RANK[match.level] || 0) + (match.disguised ? 0.5 : 0) > (LEVEL_RANK[g.match.level] || 0) + (g.match.disguised ? 0.5 : 0)) g.match = match;
    const k = item.kind + '|' + item.key;
    const cur = g.items.get(k);
    // Fix-and-join: which stored rows this item came from, so the engine can
    // offer a fix on one of them ({ checkId, rowKey }, as judge-settings does).
    const rk = item.row ? S.rowKey(item.checkId, item.row) : null;
    const ref = rk ? { checkId: item.checkId, rowKey: rk } : null;
    if (cur) {
      if (ref && !cur.rows.some((x) => x.checkId === ref.checkId && x.rowKey === ref.rowKey)) cur.rows.push(ref);
      if (!cur.checkIds.includes(item.checkId)) cur.checkIds.push(item.checkId);
      for (const d of item.dates || []) if (!cur.dates.some((x) => x.utc === d.utc && x.source === d.source)) cur.dates.push(d);
      cur.extra = Object.assign({}, item.extra, cur.extra);
      if (!cur.path && item.path) cur.path = item.path;
    } else {
      g.items.set(k, { kind: item.kind, key: item.key, what: item.what, path: item.path || null, dates: (item.dates || []).map((d) => ({ utc: d.utc, source: d.source })), checkIds: [item.checkId], rows: ref ? [ref] : [], extra: item.extra || {} });
    }
    if (item.path && item.kind !== 'uninstall') claimed.add(S.pathKey(item.path));
    if (item.path) claimedNames.add(leaf(item.path).toLowerCase());
    return true;
  }
  const infoMatch = (toolId, fallback, level, reasons) => {
    const t = (typeof m.findTool === 'function' && m.findTool(toolId)) || null;
    const tier = t && S.TIERS[t.tier] ? t.tier : fallback.tier;
    const kind = (t && t.kind) || fallback.kind || 'remote-desktop';
    const info = S.TIERS[tier];
    const accessibility = kind === S.ACCESSIBILITY_KIND;
    return {
      tool: toolId, name: (t && t.name) || fallback.name, tier, kind, level, reasons,
      remoteControl: info.remoteControl && !accessibility, offerRemoval: info.offerRemoval && !accessibility, accessibility,
      finding: true, disguised: false, claimsToBe: null, ownerCheck: (t && t.ownerCheck) || fallback.ownerCheck || null, others: [],
    };
  };
  const fileMatch = (path) => {
    if (!path) return null;
    const facts = factsByPath.get(S.pathKey(path));
    return m.identifyFile(facts || { path, name: leaf(path), sigStatus: 'NotChecked' });
  };

  for (const r of rowsOf('quick.processes')) {
    note(m.identifyFile(r), { row: r, checkId: 'quick.processes', kind: 'process', key: r.path ? S.pathKey(r.path) : r.name.toLowerCase(), what: 'Running now: ' + r.name, path: r.path, dates: r.dates, extra: { sessionId: r.sessionId, ownerSid: r.ownerSid } });
  }
  for (const r of rowsOf('quick.services')) {
    const proc = procByPid.get(r.pid);
    // A shared host process (svchost) holds many services: its file says nothing about this one.
    const match = best([m.identifyService(r), r.exePath ? fileMatch(r.exePath) : proc && proc.path ? m.identifyFile(proc) : null]);
    note(match, { row: r, checkId: 'quick.services', kind: 'service', key: r.name.toLowerCase(), what: 'Background service: ' + (r.displayName || r.name), path: r.exePath, dates: [], extra: { startMode: r.startMode, running: true } });
  }
  for (const id of ['remote.services', 'newprog.services']) for (const r of rowsOf(id)) {
    note(best([m.identifyService(r), fileMatch(r.exePath)]), { row: r, checkId: id, kind: 'service', key: r.name.toLowerCase(), what: 'Background service: ' + (r.displayName || r.name), path: r.exePath, dates: r.dates, extra: { startMode: r.startMode, exeExists: r.exeExists, running: r.state === 'running' ? true : undefined } });
  }
  for (const id of ['remote.uninstall', 'newprog.uninstall']) for (const r of rowsOf(id)) {
    note(m.identifyUninstall(r), { row: r, checkId: id, kind: 'uninstall', key: r.hive + '|' + r.keyName.toLowerCase(), what: 'Installed program: ' + r.displayName, path: r.installLocation, dates: r.dates, extra: { hive: r.hive } });
  }
  for (const r of rowsOf('remote.autoruns')) {
    note(fileMatch(r.exePath), { row: r, checkId: 'remote.autoruns', kind: 'autorun', key: (r.location + '|' + r.name).toLowerCase(), what: 'Starts with Windows: ' + r.name + ' (' + AUTORUN_TEXT[r.kind] + ')', path: r.exePath, dates: r.dates, extra: { enabled: r.enabled, scope: r.scope, exeExists: r.exeExists } });
  }
  for (const id of ['remote.files', 'newprog.files']) for (const r of rowsOf(id)) {
    const zone = readZone(r.zoneText);
    note(m.identifyFile(r), { row: r, checkId: id, kind: 'file', key: S.pathKey(r.path), what: 'Program file: ' + leaf(r.path) + (r.exists ? '' : ' (no longer there)'), path: r.path, dates: r.dates, extra: { exists: r.exists, origins: r.origins, sigStatus: r.sigStatus, downloadedFrom: zone && zone.fromInternet ? zone.host : null } });
  }
  for (const id of ['remote.prefetch', 'newprog.prefetch']) for (const r of rowsOf(id)) {
    const match = m.identifyName(r.exeName, { nameCut: r.nameCut });
    if (note(match, { row: r, checkId: id, kind: 'prefetch', key: r.pfName.toLowerCase(), what: 'Windows\' record of it running: ' + r.exeName, path: null, dates: r.dates, extra: {} })) claimedNames.add(r.exeName.toLowerCase());
  }
  for (const r of rowsOf('newprog.pca')) {
    note(m.identifyName(r.path), { row: r, checkId: 'newprog.pca', kind: 'pca', key: (r.file + '|' + r.path).toLowerCase(), what: 'Windows 11\'s record of it being opened: ' + leaf(r.path), path: null, dates: r.dates, extra: {} });
  }
  // Only a rule that lets connections IN, and is switched on, says anything.
  const letsIn = (r) => r.action !== 'block' && r.direction !== 'out' && r.active !== false;
  for (const r of rowsOf('newprog.firewall')) {
    if (!letsIn(r)) continue;
    note(fileMatch(r.appPath), { row: r, checkId: 'newprog.firewall', kind: 'firewall', key: r.ruleId.toLowerCase(), what: 'Firewall rule: ' + (r.name || leaf(r.appPath)), path: r.appPath, dates: r.dates, extra: { queryUser: r.queryUser } });
  }
  const toolLogRows = rowsOf('remote.toollogs');
  for (const r of toolLogRows) {
    const def = S.TOOLLOG_ARTEFACTS[r.artefact];
    const known = TOOLLOG_TOOL[def.tool];
    const probe = m.identifyName(known.probe);
    const match = infoMatch(def.tool, { name: known.name, tier: probe && probe.tool === def.tool && probe.tier ? probe.tier : 1, kind: known.kind || (probe && probe.tool === def.tool ? probe.kind : null) }, 'likely', ['own-records']);
    const dates = (r.dates || []).slice();
    const lines = T.toolLogEvents(r, { utcOffsetMinutes: offset });
    if (lines.events.length) {
      dates.push({ utc: lines.events[0].utc, source: 'tool-log-line' });
      const last = lines.events[lines.events.length - 1];
      if (last.utc !== lines.events[0].utc) dates.push({ utc: last.utc, source: 'tool-log-line' });
    }
    const whatKind = def.kind === 'registry' ? 'a setting' : def.kind === 'event' ? 'a Windows event' : def.read === 'times' ? 'a file (dates only, not opened)' : 'a log file';
    note(match, { row: r, checkId: 'remote.toollogs', kind: 'toollog', key: (r.artefact + '|' + r.path).toLowerCase(), what: match.name + '\'s own records: ' + whatKind, path: null, dates, extra: { artefact: r.artefact, value: def.read === 'count' ? r.value : undefined, read: def.read, contentRead: r.contentRead, linesRead: r.lines.length, undatedLines: lines.undatedLines, offsetUnknown: lines.reason === 'local-time-offset-unknown' } });
  }
  const syncroRows = rowsOf('remote.syncro');
  for (const r of syncroRows) {
    // Only these named fields are read. The account name is never touched.
    const match = infoMatch('syncro', { name: 'Syncro', tier: 3, kind: 'rmm-agent', ownerCheck: 'syncro' }, 'strong', ['own-records']);
    note(match, { row: r, checkId: 'remote.syncro', kind: 'syncro', key: r.regView, what: r.regView === 'none' ? 'Syncro services or folders, with no settings in the registry' : 'Syncro agent settings in the registry', path: null, dates: r.dates, extra: { serviceNames: r.serviceNames.slice(), serviceRunning: r.serviceRunning, hasUuid: r.hasUuid } });
  }

  // ---- 4. Remote sessions ---------------------------------------------------
  const sessions = T.sessionsFromToolLogs(toolLogRows, { utcOffsetMinutes: offset, nowUtc: now }).map((s) => {
    const g = tools.get(s.tool);
    return Object.assign({}, s, { findingId: 'tool:' + s.tool, toolName: g ? g.match.name : (TOOLLOG_TOOL[s.tool] || {}).name || s.tool, inWindow: Date.parse(s.endUtc) >= sinceMs });
  });
  const marginMs = NEW_PROGRAM_RULES.sessionMarginMinutes * 60000;
  const duringSession = (utc) => { const t = ms(utc); return t !== null && sessions.some((s) => s.inWindow && t >= Date.parse(s.startUtc) - marginMs && t <= Date.parse(s.endUtc) + marginMs); };

  // ---- 5. Tool findings -----------------------------------------------------
  const findings = [];
  const context = [];
  let partOfWindowsUnused = 0;

  const syncroGroup = tools.get('syncro');
  const syncroFirst = syncroGroup ? T.firstSeen(Array.from(syncroGroup.items.values()).flatMap((i) => i.dates), dateOpts) : null;
  const syncro = O.syncroState(syncroRows, inp.syncroMatched, { seenElsewhere: !!syncroGroup && !syncroRows.length });
  const syncroFacts = { state: syncro.state, timing: syncroFirst ? syncroFirst.timing : 'unknown', firstSeenUtc: syncroFirst ? syncroFirst.utc : null };

  for (const [toolId, g] of tools) {
    const match = g.match;
    const wording = wordingOf(match);
    const builtIn = BUILT_IN_KINDS.includes(match.kind);
    const all = Array.from(g.items.values());
    const toolSessions = sessions.filter((s) => s.tool === toolId);
    const items = builtIn ? all.filter((i) => USE_EVIDENCE.includes(i.kind)) : all;
    if (builtIn && !items.length && !toolSessions.length) { partOfWindowsUnused += 1; continue; }

    const id = 'tool:' + toolId;
    const dates = items.flatMap((i) => i.dates);
    const fs = T.firstSeen(dates, dateOpts);
    const sessionsInWindow = toolSessions.filter((s) => s.inWindow);
    const running = all.some((i) => i.kind === 'process');
    const ran = running || sessionsInWindow.length > 0 || T.ranSince(dates, dateOpts);
    const present = all.some((i) => i.kind === 'process' || (i.kind === 'service' && i.extra.exeExists !== false) || i.kind === 'uninstall'
      || (i.kind === 'file' && i.extra.exists) || (i.kind === 'syncro' && i.extra.serviceNames.length > 0)) || builtIn;

    // persistence
    const liveServices = all.filter((i) => (i.kind === 'service' && i.extra.exeExists !== false) || (i.kind === 'syncro' && i.extra.serviceNames.length > 0));
    const autoService = liveServices.some((i) => i.kind === 'syncro' || i.extra.startMode == null || ['auto', 'boot', 'system'].includes(i.extra.startMode));
    const autorun = all.some((i) => i.kind === 'autorun' && i.extra.enabled !== false && i.extra.exeExists !== false);
    const savedAccess = all.some((i) => i.kind === 'toollog' && (UNATTENDED_ARTEFACTS.includes(i.extra.artefact) || (i.extra.artefact === 'chrome-remote-desktop.paired-clients' && Number(i.extra.value) > 0)));
    const persistence = [];
    if (liveServices.length) persistence.push('service');
    if ((liveServices.length && autoService) || autorun) persistence.push('starts-with-windows');
    if (wording === 'remote-control' && ((liveServices.length && autoService) || savedAccess)) persistence.push('unattended-access');
    const machineWide = liveServices.length > 0 || all.some((i) => i.kind === 'uninstall' && i.extra.hive !== 'HKU') || all.some((i) => i.kind === 'autorun' && i.extra.scope === 'machine');

    // A fresh copy downloaded in the period, of a tool that was already here.
    const createdSince = (i) => i.dates.some((d) => d.source === 'file-created' && ms(d.utc) !== null && ms(d.utc) >= sinceMs);
    const newCopy = fs.timing === 'before' && all.some((i) => i.kind === 'file' && i.extra.exists && inUserFolder(i.path, i.extra.origins) && createdSince(i));
    // A copy that no installer put there: a new file in someone's own folders,
    // or the tool running from them. "Ours by association" does not cover it.
    const strayCopy = all.some((i) => i.path && STRAY_FOLDER.test(lower(i.path)) && ((i.kind === 'file' && i.extra.exists && createdSince(i)) || i.kind === 'process'));

    // Its own log was written to since the chosen date, but the lines could
    // not be read or could not be dated: "not used since" cannot be said.
    const writtenSince = (i) => { const mod = i.dates.filter((d) => d.source === 'file-modified' && ms(d.utc) !== null); return !mod.length || mod.some((d) => ms(d.utc) >= sinceMs); };
    const possiblyUsed = !ran && all.some((i) => i.kind === 'toollog' && i.extra.read === 'lines' && (i.extra.contentRead === false || i.extra.undatedLines > 0) && writtenSince(i));
    const looseTimes = all.some((i) => i.kind === 'toollog' && i.extra.offsetUnknown === true);

    let label = O.labelTool({ tool: toolId, ownerCheck: match.ownerCheck, timing: fs.timing, firstSeenUtc: fs.utc, sinceUtc: since, usedInWindow: ran, possiblyUsed, strayCopy, syncro: syncroFacts });

    // Tier 4 that was here before the chosen date is context, not a row.
    if (wording !== 'remote-control' && fs.timing === 'before') {
      context.push({
        tool: toolId, name: match.name, wording, kind: match.kind, usedSince: ran,
        firstSeen: { utc: fs.utc, source: fs.source },
        text: wording === 'accessibility'
          ? match.name + ' is accessibility software: a screen reader used by blind and partially sighted people. It was on this PC before the chosen date. Leave it in place.'
          : match.name + ' is ' + (KIND_TEXT[match.kind] || 'listed for context only') + '. It was on this PC before the chosen date' + (ran ? ' and has been used since.' : '.'),
      });
      continue;
    }

    // --- severity: timing and persistence only ---
    let severity = fs.timing === 'inside' ? 'action' : fs.timing === 'before' ? (ran || possiblyUsed ? 'ask' : 'info') : 'ask';
    const severityWhy = [];
    if (wording === 'remote-control') {
      if (persistence.length && severity !== 'action') { severity = raise(severity); severityWhy.push('persistence'); }
      if (newCopy && severity !== 'action') { severity = raise(severity); severityWhy.push('new-copy'); }
    }
    // What is left of a Syncro agent that has been removed. Timing still
    // counts: one that came AND went since the chosen date is not "old".
    if (label.syncroState === 'someone-elses') severity = 'action';
    else if (label.syncroState === 'leftover-someone-elses') severity = fs.timing === 'before' ? 'ask' : 'action';
    else if (label.syncroState === 'leftover' || label.syncroState === 'leftover-ours') {
      if (fs.timing === 'before') severity = 'info';
      else if (label.syncroState === 'leftover-ours') severity = cap(severity, 'ask');
    }
    else if (label.basis === 'account-matches-but-new') severity = cap(severity, 'ask');
    if (wording === 'accessibility') severity = cap(severity, 'ask');

    // --- why ---
    const why = [];
    if (wording === 'accessibility') {
      why.push(match.name + ' is accessibility software: a screen reader used by blind and partially sighted people.');
    } else if (wording === 'context') {
      why.push(match.name + ' is ' + (KIND_TEXT[match.kind] || 'listed for context only') + '.');
    } else if (!present) {
      why.push(match.name + ' has been used on this PC: traces of it remain, but the program itself was not found.');
    } else if (match.level === 'certain') {
      why.push(match.name + ' is on this PC. The file is signed by its maker, so we are sure which program it is.');
    } else if (match.level === 'strong') {
      why.push(match.name + ' is on this PC, going by details inside the file, a service or an installed-programs entry.');
    } else {
      why.push('This looks like ' + match.name + ', going by a file name, a folder or its own records. No signature confirms it.');
    }
    if (match.disguised) why.push('The file is named like something else' + (match.claimsToBe ? ' (' + match.claimsToBe + ')' : '') + ' but is signed by the maker of ' + match.name + '.');
    if (fs.timing === 'inside') why.push('It first appeared on ' + when(fs.utc, fs.precision) + ', which is on or after the chosen date (' + T.SOURCE_LABELS[fs.source] + ').');
    else if (fs.timing === 'before') why.push('It was on this PC before the chosen date. The earliest sign is ' + when(fs.utc, fs.precision) + ' (' + T.SOURCE_LABELS[fs.source] + ').');
    else if (fs.basis === 'only-dates-that-move') why.push('We cannot tell when it arrived: the only dates found are ones that move when a program updates.');
    else why.push('We cannot tell when it arrived: no date that can be relied on was found for it.');
    if (sessionsInWindow.length) {
      why.push((sessionsInWindow.length === 1 ? 'One remote session shows' : sessionsInWindow.length + ' remote sessions show') + ' in its own records since the chosen date, the first on '
        + when(sessionsInWindow[0].startUtc) + (sessionsInWindow.some((s) => s.approximate) ? '. The times are worked out from its log and are approximate.' : '.'));
    } else if (ran && !running) {
      why.push(wording === 'remote-control' ? 'It has been run since the chosen date.' : 'It has been used since the chosen date.');
    } else if (possiblyUsed) {
      why.push('Its own log has been written to since the chosen date, but we could not read when. It may have been used since.');
    }
    if (looseTimes) why.push('Its log is written in this PC\'s local time and the PC\'s time zone was not read, so the times from it may be out by some hours.');
    const from = all.map((i) => i.extra.downloadedFrom).find(Boolean);
    if (from && fs.timing !== 'before') why.push('It was downloaded from ' + from + '.');
    const urgent = running && online && wording === 'remote-control' && label.owner !== 'ours';
    if (running) why.push(urgent ? 'It is running now and this PC is online. Disconnect this PC from the internet before doing anything else.' : 'It is running now.');
    if (wording === 'remote-control') {
      if (persistence.includes('unattended-access')) why.push(liveServices.length ? 'It is set up as a background service that starts with Windows, so it can be reached with nobody at the PC.' : 'It has saved access set up, so it can be reached with nobody at the PC.');
      else if (persistence.includes('service')) why.push('It has a background service.');
      else if (persistence.includes('starts-with-windows')) why.push('It starts by itself when Windows starts.');
      if (newCopy) why.push('A fresh copy of it was downloaded since the chosen date.');
    } else {
      why.push(wording === 'accessibility'
        ? 'Ask the customer whether they, or someone helping them, installed it. Leave it in place unless they say they did not ask for it.'
        : 'It is listed for context. Ask the customer whether they installed it or were asked to.');
    }
    for (const line of label.why) why.push(line);

    // --- status ---
    let status = 'needs-decision';
    if (label.owner === 'ours') {
      status = 'left';
      severity = 'info';
      if (toolId === 'syncro' && syncro.live && !syncro.running) {
        if (syncro.runningKnown) {
          status = 'needs-decision';
          severity = 'ask';
          why.push('Our agent is installed but is not running. Check whether it was switched off.');
        } else {
          why.push('We could not tell whether our agent is running. Check it in Services.');
        }
      }
    }

    // --- the technician's own choice ---
    const override = plain(inp.overrides) && own(inp.overrides, id) ? inp.overrides[id] : null;
    if (override) {
      const done = O.applyOverride(label, override, { timing: fs.timing });
      if (!done.ok) {
        problems.push('An owner change was not applied: ' + done.error);
      } else {
        const added = done.label.why.slice(label.why.length);
        label = done.label;
        for (const line of added) why.push(line);
        if (['ours', 'customers-own', 'work', 'makers-support-tool'].includes(label.owner)) status = 'left';
        else { status = 'needs-decision'; if (label.owner === 'old') severity = 'info'; }
      }
    }

    const evidence = all.map((i) => Object.assign({ kind: i.kind, what: i.what, path: i.path, dates: i.dates, checkIds: i.checkIds, rows: i.rows.slice() }, i.extra.downloadedFrom ? { downloadedFrom: i.extra.downloadedFrom } : {}));
    const checkIds = Array.from(new Set(all.flatMap((i) => i.checkIds)));
    markUsed(checkIds, id);
    if (urgent) markUsed(['quick.online'], id);

    findings.push({
      id,
      kind: wording === 'remote-control' ? 'remote-tool' : 'context-tool',
      title: match.name,
      tool: toolId,
      tier: match.tier,
      wording,
      identity: { level: match.level, reasons: Array.isArray(match.reasons) ? match.reasons.slice() : [], disguised: !!match.disguised, claimsToBe: match.claimsToBe || null },
      status,
      severity,
      severityFrom: { timing: fs.timing, ranSince: ran, possiblyUsed, persistence: severityWhy.includes('persistence'), newCopy: severityWhy.includes('new-copy') },
      why,
      owner: label,
      firstSeen: { timing: fs.timing, utc: fs.utc, source: fs.source, precision: fs.precision, basis: fs.basis },
      present,
      runningNow: running,
      persistence,
      machineWide,
      sessions: toolSessions.map((s) => s.id),
      // Tier 4 and accessibility software are never offered for removal, and neither is anything marked as ours.
      offerRemoval: wording === 'remote-control' && match.offerRemoval !== false && label.owner !== 'ours',
      evidence,
      checkIds,
    });
  }

  // An owner change for something that is not a remote tool in this scan is
  // said, not dropped. (Only remote tools take an owner; new programs do not.)
  if (plain(inp.overrides)) {
    const strays = Object.keys(inp.overrides).filter((key) => !findings.some((f) => f.id === key)).length;
    if (strays) problems.push(strays === 1 ? 'An owner change was not applied: no remote tool in this scan has the id it was for.' : strays + ' owner changes were not applied: no remote tool in this scan has the ids they were for.');
  }

  // ---- 6. New programs that are on no list ---------------------------------
  const cands = new Map();
  const blank = () => ({ key: null, path: null, name: null, facts: null, exists: false, origins: [], zone: null, dates: [], fileDates: [], checkIds: [], evidence: [], service: false, autorun: false, firewall: null, fileGone: false, ranOnly: false, cloudOnly: false, installedEntry: false, perUserOnly: true });
  const cand = (key, seed) => { let c = cands.get(key); if (!c) { c = Object.assign(blank(), { key }, seed); cands.set(key, c); } return c; };
  const addEv = (c, checkId, what, dates, row) => {
    if (!c.checkIds.includes(checkId)) c.checkIds.push(checkId);
    const rk = row ? S.rowKey(checkId, row) : null;
    const e = c.evidence.find((x) => x.what === what);
    if (e) {
      if (!e.checkIds.includes(checkId)) e.checkIds.push(checkId);
      for (const d of dates) if (!e.dates.some((x) => x.utc === d.utc && x.source === d.source)) e.dates.push(d);
      if (rk && !e.rows.some((x) => x.checkId === checkId && x.rowKey === rk)) e.rows.push({ checkId, rowKey: rk });
    } else c.evidence.push({ kind: 'program', what, path: c.path, dates: dates.map((d) => ({ utc: d.utc, source: d.source })), checkIds: [checkId], rows: rk ? [{ checkId, rowKey: rk }] : [] });
    for (const d of dates) c.dates.push(d);
  };
  const free = (path) => !!path && !claimed.has(S.pathKey(path));

  for (const id of ['newprog.files', 'remote.files']) for (const r of rowsOf(id)) {
    if (!free(r.path) || !r.exists) continue;
    const c = cand(S.pathKey(r.path), { path: r.path, name: leaf(r.path) });
    if (!c.facts) c.facts = r;
    c.exists = true;
    for (const o of r.origins) if (!c.origins.includes(o)) c.origins.push(o);
    c.zone = c.zone || readZone(r.zoneText);
    c.cloudOnly = c.cloudOnly || r.cloudOnly;
    for (const d of r.dates) c.fileDates.push(d);       // the file's OWN dates, apart from what points at it
    addEv(c, id, 'Program file: ' + leaf(r.path), r.dates, r);
  }
  for (const r of rowsOf('newprog.services')) {
    if (r.exePath && !free(r.exePath)) continue;
    if (Array.from(tools.values()).some((g) => g.items.has('service|' + r.name.toLowerCase()))) continue;
    const c = cand(r.exePath ? S.pathKey(r.exePath) : 'service:' + r.name.toLowerCase(), { path: r.exePath, name: r.exePath ? leaf(r.exePath) : r.name });
    c.service = true; c.perUserOnly = false;
    if (r.exeExists === false) c.fileGone = true; else if (r.exeExists === true) c.exists = true;
    addEv(c, 'newprog.services', 'Background service: ' + (r.displayName || r.name), r.dates, r);
  }
  for (const r of rowsOf('newprog.firewall')) {
    if (!free(r.appPath) || !letsIn(r)) continue;
    const k = S.pathKey(r.appPath);
    if (!cands.has(k) && !r.dates.length) continue;          // an undated rule alone does not make a program new
    const c = cand(k, { path: r.appPath, name: leaf(r.appPath) });
    c.firewall = { queryUser: r.queryUser };
    if (r.appExists === false && !c.facts) c.fileGone = true; else if (r.appExists === true) c.exists = true;
    addEv(c, 'newprog.firewall', 'Firewall rule: ' + (r.name || leaf(r.appPath)), r.dates, r);
  }
  // Things that attach to a program already in the list (they do not add one).
  for (const id of ['remote.services', 'quick.services']) for (const r of rowsOf(id)) {
    const c = r.exePath ? cands.get(S.pathKey(r.exePath)) : null;
    if (!c || (id === 'remote.services' && r.exeExists === false)) continue;
    c.service = true; c.perUserOnly = false;
    addEv(c, id, 'Background service: ' + (r.displayName || r.name), id === 'remote.services' ? r.dates : [], r);
  }
  for (const r of rowsOf('remote.autoruns')) {
    const c = r.exePath ? cands.get(S.pathKey(r.exePath)) : null;
    if (!c || r.enabled === false) continue;
    c.autorun = true;
    if (r.scope === 'machine') c.perUserOnly = false;
    addEv(c, 'remote.autoruns', 'Starts with Windows: ' + r.name + ' (' + AUTORUN_TEXT[r.kind] + ')', r.dates, r);
  }
  for (const c of cands.values()) {
    const procs = c.path ? procByPath.get(S.pathKey(c.path)) || [] : [];
    if (!procs.length) continue;
    c.running = true;
    c.desktopProcess = procs.some((p) => typeof p.sessionId === 'number' && p.sessionId >= 1);
    c.systemInUserSession = procs.some((p) => p.ownerSid === 'S-1-5-18' && typeof p.sessionId === 'number' && p.sessionId >= 1 && p.isOsBinary !== true);
    addEv(c, 'quick.processes', 'Running now: ' + procs[0].name, procs[0].dates, procs[0]);
  }
  // Records of programs RUNNING, joined by file name (Prefetch cuts long names at 29 characters).
  const byLeaf = new Map();
  for (const c of cands.values()) if (c.name) { const k = c.name.toLowerCase(); if (!byLeaf.has(k)) byLeaf.set(k, []); byLeaf.get(k).push(c); }
  const ranOnly = [];
  const typed = typedUsable ? typedRaw.toLowerCase() : '';
  for (const r of rowsOf('newprog.prefetch')) {
    const name = r.exeName.toLowerCase();
    if (claimedNames.has(name)) continue;
    let hits = byLeaf.get(name) || [];
    if (!hits.length && r.nameCut) hits = Array.from(byLeaf.entries()).filter(([k]) => k.startsWith(name)).flatMap(([, v]) => v);
    if (hits.length) { for (const c of hits) addEv(c, 'newprog.prefetch', 'Windows\' record of it running: ' + r.exeName, r.dates, r); continue; }
    const builtInRemote = NEVER_HIDE.builtInRemote.includes(name);
    const typedHit = typed !== '' && name.includes(typed);
    if (builtInRemote || typedHit || soundsRemote(r.exeName, null)) {
      // The run record has no folder in it, so whether the file is still
      // there is not known. That is said, not guessed (a part of Windows is there).
      const c = cand('ran:' + name, { path: null, name: r.exeName, ranOnly: !builtInRemote, exists: builtInRemote });
      if (typedHit) c.origins.push('typed-name');
      addEv(c, 'newprog.prefetch', 'Windows\' record of it running: ' + r.exeName, r.dates, r);
    } else {
      ranOnly.push({ name: r.exeName, whenUtc: (r.dates.find((d) => d.source === 'prefetch-created') || {}).utc || null, checkId: 'newprog.prefetch' });
    }
  }
  for (const r of rowsOf('newprog.pca')) {
    const name = leaf(r.path).toLowerCase();
    if (claimedNames.has(name)) continue;
    const hits = byLeaf.get(name) || [];
    if (hits.length) for (const c of hits) addEv(c, 'newprog.pca', 'Windows 11\'s record of it being opened: ' + leaf(r.path), r.dates, r);
    else ranOnly.push({ name: leaf(r.path), whenUtc: (r.dates[0] || {}).utc || null, checkId: 'newprog.pca' });
  }
  // Installed-programs entries with no listed tool behind them.
  const installed = [];
  for (const r of rowsOf('newprog.uninstall')) {
    const key = r.hive + '|' + r.keyName.toLowerCase();
    if (Array.from(tools.values()).some((g) => g.items.has('uninstall|' + key))) continue;
    if (installed.some((x) => x.key === key)) continue;       // the same entry handed in twice is one entry
    const folder = r.installLocation ? S.pathKey(r.installLocation) : '';
    const inside = folder ? Array.from(factsByPath.entries()).filter(([k]) => k.startsWith(folder + '\\')).map(([, v]) => v) : [];
    installed.push({ row: r, key, facts: inside.find((f) => f.sigStatus === 'Valid') || inside[0] || null });
  }

  const hidden = new Map();
  const quiet = [];
  const dateUncertain = [];
  let hereBefore = 0;
  const programFindings = [];
  const classifyOpts = { ourPathPrefixes: inp.ourPathPrefixes, routinePublishers: inp.routinePublishers, typedNameUsable: typedRaw === '' ? undefined : typedUsable };
  const undatedByCheck = new Map();   // check id -> how many programs it found that could not be dated
  const usedIds = new Set(findings.map((x) => x.id));
  const brief = (c) => ({ name: c.name, path: c.path, signer: c.facts && c.facts.sigStatus === 'Valid' ? signerOf(c.facts) : null, firstSeenUtc: c.firstSeen ? c.firstSeen.utc : null });

  const place = (c, baseId, title) => {
    c.firstSeen = T.firstSeen(c.dates, dateOpts);
    c.weakMatch = !!c.path && weakPaths.has(S.pathKey(c.path));
    c.duringSession = c.firstSeen.timing === 'inside' && duringSession(c.firstSeen.utc);
    const cls = classifyProgram(c, classifyOpts);

    // --- here before the chosen date? Two cases are still shown. ---
    let oldEntryNewFile = false;
    let datedBefore = false;
    if (c.firstSeen.timing === 'before') {
      // (a) The program FILE is new and not validly signed, and only what
      //     points at it (a service, a start-up entry, a run record) is old:
      //     an old entry can be given a new program to run.
      const mine = c.fileDates.length ? T.firstSeen(c.fileDates, dateOpts) : null;
      if (mine && mine.timing === 'inside' && !(c.facts && c.facts.sigStatus === 'Valid')) { oldEntryNewFile = true; c.entrySeen = c.firstSeen; c.firstSeen = mine; c.duringSession = duringSession(mine.utc); }
      // (b) It has the name the customer remembers. The chosen date is the
      //     customer's best guess, and may be a day or two out.
      else if (cls.reasons.includes('typed-name')) datedBefore = true;
      else { hereBefore += 1; return; }
    }
    if (cls.place === 'hidden') { if (!hidden.has(cls.hideRule)) hidden.set(cls.hideRule, []); hidden.get(cls.hideRule).push(brief(c)); return; }

    // --- no date that can be relied on (none at all, or only dates that
    //     move when a program updates). A program whose file has gone is
    //     kept as a row: that is evidence in itself. ---
    const undated = c.firstSeen.timing === 'unknown' && !c.fileGone;
    if (undated) {
      dateUncertain.push(brief(c));
      if (cls.place === 'quiet') return;
      // Never a silent pass: the check that found it reads "could not check".
      const from = c.checkIds[0];
      if (from) undatedByCheck.set(from, (undatedByCheck.get(from) || 0) + 1);
      // ...and what the never-hide rules catch is shown as a row as well.
      if (!cls.neverHide.length) return;
    }
    if (cls.place === 'quiet') { quiet.push(brief(c)); return; }

    let id = baseId;
    for (let n = 2; usedIds.has(id); n += 1) id = baseId + '#' + n;      // two rows never share an id
    usedIds.add(id);

    const persistence = [];
    if (c.service) persistence.push('service');
    if (c.service || c.autorun) persistence.push('starts-with-windows');
    let severity = cls.group === 'acts-like-remote-control' ? 'action' : 'ask';
    // Persistence that was already there before the chosen date is not new.
    if (persistence.length && severity !== 'action' && !oldEntryNewFile) severity = raise(severity);
    if (c.duringSession && severity !== 'action') severity = raise(severity);
    if (datedBefore) severity = 'ask';

    const why = [];
    if (datedBefore) {
      why.push('It was on this PC before the chosen date: the earliest sign is ' + when(c.firstSeen.utc, c.firstSeen.precision) + ' (' + T.SOURCE_LABELS[c.firstSeen.source] + ').');
      why.push('It is shown because its name contains what the customer remembers the program being called. Check the date with the customer: it may be earlier than they think.');
    } else if (oldEntryNewFile) {
      why.push('The program file first appeared on ' + when(c.firstSeen.utc, c.firstSeen.precision) + ', which is on or after the chosen date (' + T.SOURCE_LABELS[c.firstSeen.source] + ').');
      why.push('What starts or records it is older (' + when(c.entrySeen.utc, c.entrySeen.precision) + '), so the entry is old and the file is new. That can be an update, or an old entry given a new program to run.');
    } else if (c.firstSeen.timing === 'inside') why.push('It first appeared on ' + when(c.firstSeen.utc, c.firstSeen.precision) + ', which is on or after the chosen date (' + T.SOURCE_LABELS[c.firstSeen.source] + ').');
    else if (undated) why.push('We could not tell when this arrived: ' + (c.firstSeen.basis === 'only-dates-that-move' ? 'the only dates found for it are ones that move when a program updates.' : 'no date that can be relied on was found for it.') + ' It is shown because it is the kind of program that is never hidden.');
    else why.push('It is new or changed since the chosen date, but no date that can be relied on was found for it.');
    why.push(cls.group === 'acts-like-remote-control'
      ? 'It is not on our list of remote-control programs, but it behaves like one. That is "looks like", not "is".'
      : 'It is not on our list of remote-control programs and we do not know what it is.');
    const reasons = cls.reasons.filter((r) => r !== 'signed').map((r) => ({ id: r, text: PROGRAM_REASONS[r] }));
    const sig = c.facts ? c.facts.sigStatus : null;
    const signer = sig === 'Valid' ? signerOf(c.facts) : null;
    if (signer) reasons.push({ id: 'signed', text: 'It is signed by ' + signer + '. Signed does not mean safe: remote-control programs are signed too.' });
    if (c.zone && c.zone.fromInternet && c.zone.host) reasons.find((r) => r.id === 'downloaded').text = 'It was downloaded from ' + c.zone.host + '.';
    for (const r of reasons) why.push(r.text);

    markUsed(c.checkIds, id);
    programFindings.push({
      id,
      kind: 'new-program',
      title,
      path: c.path,
      group: cls.group,
      status: 'needs-decision',
      severity,
      severityFrom: { timing: c.firstSeen.timing, persistence: persistence.length > 0 && !oldEntryNewFile, duringSession: !!c.duringSession, typedNameBeforeDate: datedBefore, oldEntryNewFile },
      why,
      reasons,
      neverHide: cls.neverHide,
      firstSeen: { timing: c.firstSeen.timing, utc: c.firstSeen.utc, source: c.firstSeen.source, precision: c.firstSeen.precision, basis: c.firstSeen.basis },
      signature: { status: sig, signer },
      arrival: c.zone ? { fromInternet: c.zone.fromInternet, host: c.zone.host, referrerHost: c.zone.referrerHost } : null,
      // true, false, or null when it is not known (seen only in Windows' record of it running)
      present: c.ranOnly ? null : !c.fileGone && (c.exists || c.installedEntry),
      runningNow: !!c.running,
      persistence,
      machineWide: (c.service || c.autorun) && !c.perUserOnly,
      // An unknown program is never removed by us on a guess: the technician decides what it is first.
      offerRemoval: false,
      collapsed: false,
      evidence: c.evidence,
      checkIds: c.checkIds.slice(),
    });
  };

  for (const c of cands.values()) place(c, 'prog:' + c.key, c.name || 'A program with no name');
  for (const it of installed) {
    const r = it.row;
    if (r.systemComponent && !it.facts) { const fsU = T.firstSeen(r.dates, dateOpts); if (fsU.timing === 'before') hereBefore += 1; else quiet.push({ name: r.displayName, path: r.installLocation, signer: null, firstSeenUtc: fsU.utc }); continue; }
    const c = Object.assign(blank(), { key: 'installed:' + it.key, path: r.installLocation, name: r.displayName, facts: it.facts, exists: true, installedEntry: true, perUserOnly: r.hive === 'HKU' });
    addEv(c, 'newprog.uninstall', 'Installed program: ' + r.displayName, r.dates, r);
    // The files of an installed program are listed on their own when they are new; do not list it twice.
    // Fix-and-join: the entry is still added to that program's evidence (the
    // finding shares the evidence list), so "Remove" can be offered on it.
    if (it.facts && cands.has(S.pathKey(it.facts.path))) { const owner = cands.get(S.pathKey(it.facts.path)); addEv(owner, 'newprog.uninstall', 'Installed program: ' + r.displayName, [], r); continue; }
    place(c, 'prog:' + c.key, r.displayName);
  }

  const GROUPS = ['acts-like-remote-control', 'new-and-unknown'];
  programFindings.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
    || b.reasons.length - a.reasons.length || (ms(a.firstSeen.utc) || 0) - (ms(b.firstSeen.utc) || 0) || (a.id < b.id ? -1 : 1));
  programFindings.forEach((f, i) => { f.collapsed = i >= NEW_PROGRAM_RULES.visibleCap; findings.push(f); });

  // ---- 7. One row per check that has something to say ----------------------
  const checkNotes = [];
  let looked = 0;              // checks that ran and looked (ok or empty, sound)
  for (const id of expected) {
    const def = S.CHECKS[id];
    const c = byId.get(id);
    const st = state.get(id);
    const reasons = [];
    const why = [];
    let errorCode = '';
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
      if (c.truncated === true) { reasons.push('truncated'); why.push('There was more than this check could list: it stopped at ' + rows + ' items.'); }
      const from = ms(c.coverageFrom);
      if (def.coverage && from !== null && from > sinceMs) { reasons.push('coverage-short'); why.push('Windows\' record only goes back to ' + when(c.coverageFrom) + ', which is after the chosen date. Anything earlier is not covered.'); }
      // A check that has a reach and did not report it: "reach not known",
      // never "reaches back" (only said of a check that otherwise ran).
      else if (def.coverage && from === null && (c.status === 'ok' || c.status === 'empty')) { reasons.push('coverage-unknown'); why.push(CHECK_REASON_TEXT['coverage-unknown']); }
      const undatedHere = undatedByCheck.get(id) || 0;
      if (undatedHere) { reasons.push('dates-not-known'); why.push(CHECK_REASON_TEXT['dates-not-known'](undatedHere)); }
    }
    // What the collector wanted said about this check (schema: CheckResult.notes).
    const notes = st === 'sound' && Array.isArray(c.notes) ? c.notes.slice() : [];
    if (notes.length) checkNotes.push({ checkId: id, title: def.title, notes });

    if (st === 'sound' && (c.status === 'ok' || c.status === 'empty')) looked += 1;
    for (const n of notes) why.push('Note: ' + n);

    if (reasons.length) {
      findings.push({
        id: 'check:' + id, kind: 'check', title: def.title, checkId: id, status: 'could-not-check', severity: null,
        why, reason: reasons[0], reasons, errorCode: errorCode || null, detail, rowsRead: rows,
        // "Not applicable" excuses a check only when nothing else is wrong with it.
        notApplicable: errorCode === 'not-applicable' && reasons.length === 1, notes, evidence: [], checkIds: [id],
      });
    } else if (!(usedBy.get(id) && usedBy.get(id).size)) {
      const text = id === 'quick.online' && c.status === 'ok'
        ? (online ? 'This PC is connected to the internet. No remote-control program was found running.' : 'This PC is on a network but not on the internet.')
        : c.status === 'empty' ? CLEAR_TEXT[id] : rows + (rows === 1 ? ' item was' : ' items were') + ' looked at. Nothing among them needs a decision.';
      findings.push({ id: 'check:' + id, kind: 'check', title: def.title, checkId: id, status: 'clear', severity: null, why: [text].concat(why), reason: null, reasons: [], errorCode: null, detail: null, rowsRead: rows, notApplicable: false, notes, evidence: [], checkIds: [id] });
    }
  }
  // ---- 7b. The second-stage checks (settings, accounts): judge-settings.js --
  // Its rows carry a `group`; when no second-stage check was handed in it adds nothing.
  const oursIds = new Set(findings.filter((f) => f.kind === 'remote-tool' && f.owner && f.owner.owner === 'ours').map((f) => f.id));
  const stage2 = JS.judgeSettings({ checks: inp.checks, expectedChecks: inp.expectedChecks, sinceUtc: since, scanUtc: now, utcOffsetMinutes: offset, workPc: inp.workPc,
    timeZoneId: typeof inp.timeZoneId === 'string' ? inp.timeZoneId : undefined, jobStartUtc: inp.jobStartUtc, sessions: sessions.filter((s) => !oursIds.has(s.findingId)), programs: programFindings, matcher: m });
  for (const f of stage2.findings) findings.push(f);
  for (const p of stage2.problems) problems.push(p);
  // Fix-and-join (logic ADV2-11): "all" is every check that exists, first and second
  // stage, so a first-stage-only scan reads as part of a scan and never "Every check ran".
  const checksRun = { all: S.ALL_CHECK_IDS.length, expected: expected.length + stage2.checks.expected, looked: looked + stage2.checks.looked };

  // ---- 8. Order, counts, advice, timeline ----------------------------------
  sortFindings(findings);
  const newPrograms = {
    listed: programFindings.length,
    collapsed: programFindings.filter((f) => f.collapsed).length,
    hidden: { total: Array.from(hidden.values()).reduce((n, l) => n + l.length, 0), byRule: Array.from(hidden.entries()).map(([rule, items]) => ({ rule, text: HIDE_TEXT[rule], count: items.length, items })) },
    knownPublisher: { count: quiet.length, items: quiet },
    dateUncertain: { count: dateUncertain.length, items: dateUncertain },
    // Programs Windows recorded running since the chosen date that matched none of the files above.
    ranNotMatched: { count: ranOnly.length, items: ranOnly },
    hereBefore,
  };
  const reinstall = reinstallAdvice({ findings, sessions, facts: JS.mergeFacts(stage2.facts, inp.facts), callWindows: inp.callWindows, sinceUtc: since, checks: checksRun }, deps && deps.reinstallThresholds);
  const timeline = T.buildTimeline({ findings, sessions: sessions.filter((s) => findings.some((f) => f.id === s.findingId)), sinceUtc: since, nowUtc: now });
  const counts = countTiles(findings);

  return {
    sinceUtc: since,
    findings,
    counts,
    summary: summarise(findings, counts, checksRun),
    checks: checksRun,
    checkNotes,
    context,
    sessions,
    newPrograms,
    reinstall,
    timeline,
    syncro: { state: syncro.state, live: syncro.live, running: syncro.running },
    online,
    partOfWindowsUnused,
    problems,
  };
}

function sortFindings(findings) {
  const kindOrder = ['remote-tool', 'new-program', 'context-tool', 'check'];
  const sev = (f) => (f.severity ? SEVERITY_RANK[f.severity] : 0);
  const pos = new Map(findings.map((f, i) => [f, i]));
  findings.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || sev(b) - sev(a)
    || kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || pos.get(a) - pos.get(b));
  return findings;
}

// ---------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------

/**
 * The five tile numbers, counted from the findings and from nothing else, so
 * they always add up to the number of rows. Throws when a finding has a
 * status that is not one of the five: a row no tile counts must never happen.
 * @returns {{'needs-decision': number, fixed: number, left: number, clear: number, 'could-not-check': number, total: number}}
 */
function countTiles(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const out = Object.fromEntries(S.FINDING_STATUSES.map((s) => [s, 0]));
  for (const f of list) {
    if (!f || !own(out, f.status)) throw new Error('countTiles: a finding has a status that no tile counts');
    out[f.status] += 1;
  }
  out.total = list.length;
  return out;
}

/**
 * The headline. `checks` = { all, expected, looked } from judgeScan: how many
 * checks exist, how many this run was meant to make, and how many of those
 * ran and looked. "Every check ran" is only said when every check did.
 */
function summarise(findings, counts, checks) {
  const action = findings.filter((f) => f.status === 'needs-decision' && f.severity === 'action').length;
  const ck = plain(checks) ? checks : null;
  const partial = !!ck && ck.expected < ck.all;
  let headline;
  let text;
  if (ck && ck.expected === 0) {
    headline = 'could-not-check';
    text = 'No checks were run, so we cannot say anything about this PC.';
  } else if (counts['needs-decision'] > 0) {
    headline = 'needs-decision';
    text = counts['needs-decision'] === 1 ? 'One thing needs a decision.' : counts['needs-decision'] + ' things need a decision.';
    if (counts['could-not-check'] > 0) text += ' ' + (counts['could-not-check'] === 1 ? 'One check' : counts['could-not-check'] + ' checks') + ' could not be completed.';
  } else if (counts['could-not-check'] > 0) {
    // Never "nothing found" while any check could not look (CR-01).
    headline = 'could-not-check';
    text = (counts['could-not-check'] === 1 ? 'One check' : counts['could-not-check'] + ' checks') + ' could not be completed, so we cannot say nothing is there. What was checked found nothing that needs a decision.';
  } else {
    headline = 'nothing-found';
    text = partial
      ? 'The ' + ck.expected + ' checks in this part of the scan ran and found nothing that needs a decision. The other ' + (ck.all - ck.expected) + ' checks were not part of it, so this is not a full result.'
      : 'Every check ran and found nothing that needs a decision. That is not the same as proof that nothing happened.';
  }
  if (partial && headline !== 'nothing-found') text += ' Only ' + ck.expected + ' of the ' + ck.all + ' checks were part of this run.';
  return { headline, text, actionNow: action, partial };
}

// ---------------------------------------------------------------------------
// "Should Windows be reinstalled?"
// ---------------------------------------------------------------------------

/**
 * recommend / offer / no-reason-found, with the reasons (critic.md CR-02).
 *
 * Any 'recommend' reason gives recommend. Otherwise any 'offer' reason gives
 * offer. 'no-reason-found' needs every one of its grounds to be met or not to
 * apply; when one cannot be confirmed the answer is 'offer' (reason
 * 'grounds-not-confirmed'), never 'no-reason-found'. It is never "clean".
 *
 * facts (all optional; leave a fact out, or null, when it is not known):
 *   malwareFound            true: a trojan, stealer, backdoor or rootkit was found (the technician's tick)
 *   protectionOff           true: antivirus protection was off or exclusions were added in the period
 *   deepPersistence         true: a sign-in hook, boot or safe-mode change, or a new root certificate
 *   logsCleared             true / false: a Windows log was cleared or auditing changed in the period
 *   repeatIncident          true: this PC was cleaned before and a remote tool is back
 *   standardUser            true / false: the account is a standard (not administrator) account
 *   adminApprovalSeen       true / false: an administrator prompt was approved in the period
 *   dateUncertain           true: the date the scam began is not certain
 *   profilesNotChecked      true or a number: a Windows account was left out
 *   customerWantsCertainty  true
 *
 * @param {{findings: object[], sessions?: object[], facts?: object, callWindows?: object[], sinceUtc: string,
 *          checks?: {all: number, expected: number, looked: number}}} input
 *   checks: from judgeScan. When fewer checks were part of the run than exist, or none of them looked,
 *   "nothing else was found" cannot be said, and the answer is never 'no-reason-found'.
 * @param {object} [thresholds]  overrides for REINSTALL_THRESHOLDS
 */
function reinstallAdvice(input, thresholds) {
  const inp = plain(input) ? input : {};
  const th = Object.assign({}, REINSTALL_THRESHOLDS, plain(thresholds) ? thresholds : {});
  const facts = plain(inp.facts) ? inp.facts : {};
  const findings = Array.isArray(inp.findings) ? inp.findings.filter(plain) : [];
  const sessions = Array.isArray(inp.sessions) ? inp.sessions.filter(plain) : [];
  const since = ms(inp.sinceUtc);
  if (since === null) throw new TypeError('reinstallAdvice: sinceUtc must be an ISO UTC date');

  const reasons = [];
  const add = (id, detail, findingIds) => {
    const cur = reasons.find((r) => r.id === id);
    if (cur) { if (detail && !cur.details.includes(detail)) cur.details.push(detail); for (const f of findingIds || []) if (!cur.findingIds.includes(f)) cur.findingIds.push(f); return; }
    const def = REINSTALL_REASONS[id] || JS.REINSTALL_REASONS_STAGE2[id];
    reasons.push({ id, level: def.level, text: def.note, details: detail ? [detail] : [], findingIds: (findingIds || []).slice() });
  };

  const open = (f) => f.status !== 'fixed';
  const remote = findings.filter((f) => f.kind === 'remote-tool' && f.owner && f.owner.owner !== 'ours');
  // "Exposure": a remote-control program that arrived or was used in the period, or one that is someone else's Syncro.
  // "May have been used" (its log was written to but could not be read) counts: it cannot be ruled out.
  const exposure = remote.filter((f) => f.firstSeen.timing !== 'before' || f.severityFrom.ranSince || f.severityFrom.possiblyUsed === true || f.owner.syncroState === 'someone-elses');
  const programs = findings.filter((f) => f.kind === 'new-program');
  // Sessions of a tool marked as ours are our own work, not exposure.
  const ours = new Set(findings.filter((f) => f.kind === 'remote-tool' && f.owner && f.owner.owner === 'ours').flatMap((f) => [f.id, f.tool]));
  const inWindow = sessions.filter((s) => s.inWindow !== false && ms(s.endUtc) !== null && ms(s.endUtc) >= since && !ours.has(s.findingId) && !ours.has(s.tool));

  // --- recommend ---
  if (facts.malwareFound === true) add('malware-found');
  if (facts.deepPersistence === true) add('deep-persistence');
  if (facts.logsCleared === true) add('logs-cleared');
  if (facts.repeatIncident === true) add('repeat-incident');

  const calls = (Array.isArray(inp.callWindows) ? inp.callWindows : []).map((w) => ({ from: ms(w && w.fromUtc), to: ms(w && w.toUtc) })).filter((w) => w.from !== null && w.to !== null && w.to >= w.from);
  const outside = [];
  for (const f of remote) {
    const mine = inWindow.filter((s) => s.findingId === f.id || s.tool === f.tool).sort((a, b) => ms(a.startUtc) - ms(b.startUtc));
    if (!mine.length) continue;
    const unattended = f.persistence.includes('unattended-access');
    for (const [i, s] of mine.entries()) {
      const start = ms(s.startUtc);
      const end = ms(s.endUtc);
      const long = th.longSessionHours > 0 && end - start > th.longSessionHours * 3600000;
      let out;
      if (calls.length) out = !calls.some((w) => start >= w.from - th.callMarginMinutes * 60000 && end <= w.to + th.callMarginMinutes * 60000);
      else out = i > 0 && start - ms(mine[0].endUtc) > th.sameCallMinutes * 60000;
      if (long || (out && (unattended || !th.laterSessionNeedsUnattendedAccess))) outside.push({ finding: f, session: s, long });
    }
  }
  if (outside.length) {
    const names = Array.from(new Set(outside.map((x) => x.finding.title)));
    add('unattended-sessions-outside-call', names.join(', ') + ': ' + (outside.length === 1 ? 'one session' : outside.length + ' sessions') + ' outside the call.', outside.map((x) => x.finding.id));
  }

  const unidentified = programs.filter((f) => open(f) && NEVER_HIDE.unsignedStatuses.includes(f.signature.status) && f.present && f.persistence.length > 0);
  const adminLevel = unidentified.filter((f) => f.machineWide);
  const perUser = unidentified.filter((f) => !f.machineWide);
  const goneServices = programs.filter((f) => open(f) && !f.present && f.persistence.includes('service'));
  if (adminLevel.length || goneServices.length) add('unidentified-admin-program', null, adminLevel.concat(goneServices).map((f) => f.id));
  if (perUser.length && th.perUserPersistenceCounts) add('unidentified-program-persists', null, perUser.map((f) => f.id));
  if (facts.protectionOff === true && programs.some(open)) add('protection-off-and-unknown-program', null, programs.filter(open).map((f) => f.id));

  // --- offer ---
  const admin = exposure.filter((f) => f.machineWide);
  if (admin.length) add('admin-level-remote-control', admin.map((f) => f.title).join(', ') + ' was installed for the whole PC, which needs administrator rights.', admin.map((f) => f.id));
  if (facts.adminApprovalSeen === true) add('admin-level-remote-control', 'An administrator prompt was approved in the period.');
  if (exposure.length && facts.standardUser === false) add('admin-level-remote-control', 'The account is an administrator, so whoever had control could approve administrator prompts.');
  if (facts.dateUncertain === true) add('date-uncertain');
  const short = findings.filter((f) => f.kind === 'check' && f.reasons.includes('coverage-short'));
  if (short.length) add('logs-do-not-reach-back', null, short.map((f) => f.id));
  if (facts.profilesNotChecked === true || (typeof facts.profilesNotChecked === 'number' && facts.profilesNotChecked > 0)) add('profile-not-checked');
  const checkRows = findings.filter((f) => f.kind === 'check' && f.status === 'could-not-check');
  // Reach not known, and programs that could not be dated: the check did look, so these are not "could not run".
  const reachUnknown = checkRows.filter((f) => f.reasons.includes('coverage-unknown'));
  const undated = checkRows.filter((f) => f.reasons.includes('dates-not-known'));
  const couldNot = checkRows.filter((f) => f.reasons.some((r) => !SOFT_CHECK_REASONS.includes(r)) && (th.notApplicableCounts || !f.notApplicable));
  if (couldNot.length) add('checks-could-not-run', couldNot.length === 1 ? 'One check.' : couldNot.length + ' checks.', couldNot.map((f) => f.id));
  const ck = plain(inp.checks) ? inp.checks : null;
  const noneLooked = !!ck && ck.looked === 0;
  const notAllRun = !!ck && ck.expected < ck.all;
  if (noneLooked && !couldNot.length) add('checks-could-not-run', 'No check was able to look.');
  if (facts.customerWantsCertainty === true) add('customer-wants-certainty');
  // The reasons the second-stage findings carry (judge-settings.js REINSTALL_REASONS_STAGE2, plus 'logs-cleared' and 'deep-persistence').
  for (const extra of JS.reinstallReasons(findings, thresholds)) add(extra.id, extra.detail, extra.findingIds);

  // --- the grounds for "no reason found" ---
  const grounds = [];
  const ground = (id, st) => grounds.push({ id, state: st, text: S.REINSTALL_REASONS[id].note });
  const anyExposure = exposure.length > 0 || programs.length > 0 || inWindow.length > 0;
  if (!anyExposure) ground('standard-user-no-admin-approval', 'not-applicable');
  else if (facts.standardUser === false || facts.adminApprovalSeen === true) ground('standard-user-no-admin-approval', 'not-met');
  else if (facts.standardUser === true && facts.adminApprovalSeen === false) ground('standard-user-no-admin-approval', 'met');
  else ground('standard-user-no-admin-approval', 'not-known');

  ground('portable-tool-only', !exposure.length ? 'not-applicable' : admin.length ? 'not-met' : 'met');

  if (!exposure.length && !inWindow.length) ground('session-during-call-only', 'not-applicable');
  else if (outside.length) ground('session-during-call-only', 'not-met');
  else if (!inWindow.length) ground('session-during-call-only', 'not-known');     // a tool was used but its sessions cannot be seen
  else ground('session-during-call-only', 'met');

  ground('logs-reach-back', short.length ? 'not-met' : reachUnknown.length ? 'not-known' : 'met');

  const others = findings.filter((f) => f.status === 'needs-decision' && (f.severity === 'action' || f.severity === 'ask') && !exposure.includes(f));
  ground('nothing-else-found', couldNot.length || noneLooked ? 'not-met' : others.length || undated.length || notAllRun ? 'not-known' : 'met');

  let level;
  if (reasons.some((r) => r.level === 'recommend')) level = 'recommend';
  else if (reasons.some((r) => r.level === 'offer')) level = 'offer';
  else if (grounds.every((g) => g.state === 'met' || g.state === 'not-applicable')) level = 'no-reason-found';
  else {
    level = 'offer';
    const unsure = grounds.filter((g) => g.state !== 'met' && g.state !== 'not-applicable');
    add('grounds-not-confirmed', 'Not confirmed: ' + unsure.map((g) => g.text).join(' '));
  }

  const order = S.REINSTALL_LEVELS;
  reasons.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  return { level, text: REINSTALL_TEXT[level], reasons, grounds, computedLevel: level, override: null };
}

/**
 * The technician changes the level. Raising it is free; lowering it needs a
 * typed reason, which is printed.
 * @returns {{ok: true, advice: object}|{ok: false, error: string}}
 */
function overrideReinstall(advice, change) {
  const c = plain(change) ? change : {};
  if (!plain(advice) || !S.REINSTALL_LEVELS.includes(advice.computedLevel)) return { ok: false, error: 'There is no advice to change.' };
  if (!S.REINSTALL_LEVELS.includes(c.level)) return { ok: false, error: 'Choose one of the three levels.' };
  const reason = typeof c.reason === 'string' ? c.reason.replace(/\s+/g, ' ').trim().slice(0, O.OWNER_RULES.maxReasonLength) : '';
  const lowering = S.REINSTALL_LEVELS.indexOf(c.level) > S.REINSTALL_LEVELS.indexOf(advice.computedLevel);
  if (lowering && reason.length < O.OWNER_RULES.minReasonLength) return { ok: false, error: 'Type a reason for lowering the advice. It is printed on the report.' };
  return { ok: true, advice: Object.assign({}, advice, { level: c.level, text: REINSTALL_TEXT[c.level], override: { from: advice.computedLevel, to: c.level, lowered: lowering, reason: reason || null, by: typeof c.by === 'string' && c.by.trim() ? c.by.trim().slice(0, 60) : null } }) };
}

module.exports = {
  // the matcher
  bindMatcher, defaultMatcher,
  // tables
  BUILT_IN_KINDS, AUTO_HIDE, NEVER_HIDE, REMOTE_WORDS, REMOTE_NAME_PARTS, NOT_REMOTE_NAMES, NEW_PROGRAM_RULES, PROGRAM_REASONS,
  REINSTALL_THRESHOLDS, REINSTALL_REASONS, REINSTALL_TEXT, CLEAR_TEXT, CHECK_REASON_TEXT, SOFT_CHECK_REASONS,
  // judgement
  judgeScan, classifyProgram, countTiles, summarise, reinstallAdvice, overrideReinstall,
  // helpers worth testing on their own
  readZone, hostOf, wordingOf,
};
