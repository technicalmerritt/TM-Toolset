'use strict';

// Pure evaluation layer: takes the raw data object produced by collect.ps1 and
// returns scored, categorised findings. No I/O here so it is easily testable.

const win11 = require('./win11');
// Drive Health's own sums (one place for all tabs). The scanner asks it for the
// grade of a drive's facts; it never keeps a copy of the sums.
const driveVerdict = require('../../renderer/drive-verdict.js');
// Scam recovery's table of Windows support dates, read here for its list of the
// editions that follow the Home and Pro dates.
const SUPPORT_TABLE = require('../scam/windows-support.json');

const SEVERITY_WEIGHT = { critical: 22, warning: 9, info: 0, ok: 0 };
// SSD wear by Windows' own counter, in Drive Health's bands (renderer/drive-verdict.js,
// which also reads the drive itself and so can show more wear): health is
// 100 minus wear, below 85% is "Caution" and below 55% is "Failing". So more
// than 15% worn is Caution and more than 45% worn is Failing.
const WEAR_CAUTION = 16;
const WEAR_FAILING = 46;
// The limits the findings list, the Security check card and the scan summary
// share. Updates: one monthly release plus the 14 days Cyber Essentials allows;
// 60 days or more reads as "stalled". Virus definitions: more than 7 days old,
// the limit Scam recovery uses (signatureAgeDaysAsk in judge-settings.js).
const UPDATE_MAX_DAYS = 40;
const UPDATE_STALLED_DAYS = 60;
const SIG_MAX_DAYS = 7;

function num(v, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// PowerShell ConvertTo-Json serialises a single-item list as a bare object,
// not a one-element array. Coerce anything we intend to iterate into an array.
function arr(v) {
  return Array.isArray(v) ? v : v == null ? [] : [v];
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v : '');
const ownOf = (o, k) => (isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
// A whole number from a registry value or a count, or null. PowerShell can send
// a number as digits in a string.
function numOrNull(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^\s*-?\d+\s*$/.test(v)) return Number(v);
  return null;
}

// ---------------------------------------------------------------------------
// "Could not check". Collector 2.0 sends notRead: { check: reason } for every
// read that failed, and null in that check's fields. A check that was not read
// is never reported as fine. An older scan has no notRead: there, fields that
// did not exist yet are simply absent (each rule below says "could not be read"
// for them), and a check only counts as not read when its old fields are
// missing too.
// ---------------------------------------------------------------------------
const REASON_WORDS = {
  'no-cmdlet': 'this Windows does not have the command for it',
  denied: 'Windows refused access',
  timeout: 'it took too long',
  skipped: 'the scan ran out of time before it got there',
  failed: 'the check ran into an error',
  'no-answer': 'Windows gave no answer',
  'old-scan': 'the scan did not record it',
};
// Every check name the collector may put in notRead, with its plain name.
const CHECK_LABELS = {
  system: 'PC and Windows details',
  windowsVersion: 'Windows version',
  secureBoot: 'Secure Boot',
  tpm: 'TPM',
  memory: 'Memory in use',
  volumes: 'Drive space',
  volumeDisks: 'Which disk each drive letter is on',
  optimise: 'TRIM and drive optimisation',
  physicalDisks: 'Drive health',
  smart: 'Drive SMART readings',
  failurePredict: 'Drive failure prediction',
  dirtyVolumes: 'File-system flags',
  pendingReboot: 'Restart waiting',
  defender: 'Antivirus status',
  defenderExclusions: 'Antivirus exclusions',
  avProducts: 'Installed antivirus products',
  firewall: 'Windows Firewall',
  uac: 'User Account Control',
  activation: 'Windows activation',
  bitlocker: 'BitLocker',
  problemDevices: 'Device Manager problems',
  startup: 'Startup programs',
  tasks: 'Scheduled tasks',
  services: 'Windows services',
  events: 'System event log (crashes and disk errors)',
  appEvents: 'Application event log',
  minidumps: 'Crash dump files',
  lastHotfix: 'Last Windows update',
  junk: 'Temporary files',
  battery: 'Battery',
  powerPlan: 'Power plan',
  hosts: 'Hosts file',
  proxy: 'Proxy settings',
  policies: 'Lock-out policies',
  restore: 'System Restore',
  defaults: 'Windows startup values and file associations',
  printJobs: 'Print queue',
  net: 'Network connection',
  browserExt: 'Browser extensions',
  imageHealth: 'Windows system files',
  timeSync: 'Clock sync',
  accounts: 'User accounts',
};
// The checks a scan cannot do without: each one not read takes 5 off the score.
const CORE_CHECKS = ['system', 'windowsVersion', 'volumes', 'physicalDisks', 'defender', 'firewall', 'uac', 'startup', 'tasks', 'events', 'lastHotfix', 'policies', 'proxy', 'defenderExclusions'];

// { v2, reason(check) }: v2 is true for a scan that carries notRead; reason()
// gives that check's reason code, or '' when the collector read it.
function readState(data) {
  const d = isObj(data) ? data : {};
  const nr = isObj(d.notRead) ? d.notRead : null;
  const reason = (check) => {
    const r = ownOf(nr, check);
    if (r == null || r === false || r === '') return '';
    return typeof r === 'string' && r !== 'old-scan' && Object.prototype.hasOwnProperty.call(REASON_WORDS, r) ? r : 'failed';
  };
  return { v2: !!nr, reason };
}

// Every check this scan could not make: [{ check, label, reason, core }].
function notCheckedOf(data) {
  const d = isObj(data) ? data : {};
  const rs = readState(d);
  const sys = isObj(d.system) ? d.system : {};
  const sec = isObj(d.security) ? d.security : {};
  const net = isObj(d.network) ? d.network : null;
  const dex = isObj(d.defenderExclusions) ? d.defenderExclusions : null;
  const found = new Map();
  if (rs.v2) for (const check of Object.keys(CHECK_LABELS)) { const r = rs.reason(check); if (r) found.set(check, r); }
  // A core check whose fields are missing counts as not read even when notRead
  // does not name it: missing never means fine.
  const miss = (check, missing) => { if (missing && !found.has(check)) found.set(check, rs.v2 ? 'no-answer' : 'old-scan'); };
  const build = numOrNull(sys.buildNumber);
  miss('system', !isObj(d.system) || (sys.caption == null && sys.cpu == null && sys.ramGB == null && build == null));
  miss('windowsVersion', !(build > 0));
  miss('defender', sec.defenderRTP !== true && sec.defenderRTP !== false);
  miss('events', !isObj(d.events));
  if (rs.v2) {
    miss('volumes', d.volumes == null);
    miss('physicalDisks', d.physicalDisks == null);
    miss('firewall', sec.firewallProfiles == null);
    miss('uac', sec.uacDetail == null);
    miss('startup', d.startup == null);
    miss('tasks', d.tasks == null);
    miss('policies', d.policies == null);
    miss('proxy', !net || net.proxy == null);
    miss('defenderExclusions', !dex || dex.paths == null);
  } else {
    // Old scans: the old collector sent null for an empty startup, task or policy
    // list, and null for "no proxy", so only an absent field counts there.
    miss('volumes', arr(d.volumes).length === 0);
    miss('physicalDisks', arr(d.physicalDisks).length === 0);
    miss('firewall', !firewallState(d).read);
    miss('uac', numOrNull(sec.uac) == null);
    miss('startup', d.startup === undefined);
    miss('tasks', d.suspiciousTasks === undefined && d.tasks === undefined);
    miss('lastHotfix', d.lastHotfix == null);
    miss('policies', d.policyHijacks === undefined && d.policies === undefined);
    miss('proxy', !net);
    miss('defenderExclusions', !dex);
  }
  // With another antivirus in charge Defender stands down and may not answer:
  // that is not a missing check. When Defender did not answer but Windows says
  // it is running, the antivirus status is known (the card passes it), and only
  // how old its definitions are is missing.
  const av = antivirusState(d);
  if (found.has('defender') && av.others.length) found.delete('defender');
  const onlyAge = found.has('defender') && av.state === 'on';
  return Object.keys(CHECK_LABELS)
    .filter((check) => found.has(check))
    .map((check) => (check === 'defender' && onlyAge
      ? { check, label: 'Age of the antivirus definitions', reason: found.get(check), core: false }
      : { check, label: CHECK_LABELS[check], reason: found.get(check), core: CORE_CHECKS.includes(check) }));
}

// ---------------------------------------------------------------------------
// Judgements shared with the Security check card (baseline.js) and the customer
// report (report-ipc.js), so the findings list, the card and the report cannot
// disagree about the same facts. They follow Scam recovery's rules for the same
// settings (src/main/scam/judge-settings.js), which is the checked side.
// ---------------------------------------------------------------------------

// Is anything protecting this PC from viruses in real time?
//   on:      Defender's real-time protection is on, or another product is active
//   off:     Defender says it is off and nothing else is active (why 'off'), or
//            Defender did not answer, the list of products was read and none is
//            active (why 'no-answer')
//   unknown: Defender did not answer and the list of products was not read
//            (why ''), or Defender is off and the list was not read (why
//            'off-unread'). Defender switches itself off when another antivirus
//            is installed, so "off" alone proves nothing.
// SecurityCenter2 productState: 0x1000 = real-time protection on, 0x10 = out of date.
function antivirusState(data) {
  const d = isObj(data) ? data : {};
  const sec = isObj(d.security) ? d.security : {};
  const rs = readState(d);
  const products = arr(sec.avProducts).filter((a) => isObj(a) && a.name);
  const isOn = (a) => ((numOrNull(a.state) || 0) & 0x1000) !== 0;
  const isDefender = (a) => /windows defender|microsoft defender/i.test(String(a.name));
  const active = products.filter(isOn);
  const others = active.filter((a) => !isDefender(a));
  // Old scans sent null both for "no products" and for "could not read".
  const productsRead = rs.v2 ? sec.avProducts != null && !rs.reason('avProducts') : products.length > 0;
  const rtp = sec.defenderRTP === true ? true : sec.defenderRTP === false ? false : null;
  const defenderOn = rtp === true || active.some(isDefender);
  let state = 'unknown';
  let why = '';
  if (rtp === true || active.length) state = 'on';
  // An older scan sent null both for "no products" and for "not read", so there
  // Defender off keeps the answer it always had.
  else if (rtp === false && rs.v2 && !productsRead) why = 'off-unread';
  else if (rtp === false) { state = 'off'; why = 'off'; }
  else if (productsRead) { state = 'off'; why = 'no-answer'; }
  return {
    state, why, defenderOn, productsRead,
    name: others.length ? String(others[0].name) : state === 'on' ? 'Microsoft Defender' : '',
    others: others.map((a) => String(a.name)),
    othersStale: others.length ? ((numOrNull(others[0].state) || 0) & 0x10) !== 0 : false,
    avOff: state === 'off' ? true : state === 'on' ? false : null,
  };
}

// User Account Control. Microsoft ("User Account Control settings and
// configuration", read 21 December 2026): EnableLUA 0 switches it off;
// ConsentPromptBehaviorAdmin 0 is "Elevate without prompting"; the slider's
// "Never notify" is that setting, and it leaves EnableLUA at 1.
// PromptOnSecureDesktop 0 on its own is the slider's third notch (asks, does
// not dim the screen).
//   off, never-asks, no-dim, on, on-unknown (on, but an older scan did not
//   read how often it asks), unknown
function uacState(data) {
  const d = isObj(data) ? data : {};
  const sec = isObj(d.security) ? d.security : {};
  const ud = isObj(sec.uacDetail) ? sec.uacDetail : null;
  if (ud) {
    if (numOrNull(ud.enableLua) === 0) return { state: 'off' };
    if (numOrNull(ud.consentAdmin) === 0) return { state: 'never-asks' };
    if (numOrNull(ud.promptOnSecureDesktop) === 0) return { state: 'no-dim' };
    return { state: 'on' };
  }
  const old = numOrNull(sec.uac);
  if (old === 0) return { state: 'off' };
  return { state: old == null ? 'unknown' : 'on-unknown' };
}

// Windows Firewall, profile by profile.
//   read:   false when nothing about the firewall was read
//   detail: true when each profile's incoming rule was read (collector 2.0)
//   off:    profiles that are switched off
//   open:   profiles that are on but let every incoming connection in
//   unsure: a profile's state or incoming rule is missing
//   otherAv: another security product is active (it may bring its own firewall)
function firewallState(data) {
  const d = isObj(data) ? data : {};
  const sec = isObj(d.security) ? d.security : {};
  const otherAv = antivirusState(d).others.length > 0;
  const nice = (s) => { const t = String(s == null ? '' : s).trim().toLowerCase(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
  const profiles = sec.firewallProfiles == null ? [] : arr(sec.firewallProfiles).filter(isObj);
  if (profiles.length) {
    return {
      read: true, detail: true, otherAv,
      off: profiles.filter((p) => p.enabled === false).map((p) => nice(p.profile)).filter(Boolean),
      open: profiles.filter((p) => p.enabled !== false && String(p.inbound || '').toLowerCase() === 'allow').map((p) => nice(p.profile)).filter(Boolean),
      unsure: profiles.some((p) => typeof p.enabled !== 'boolean' || (p.enabled === true && !p.inbound)),
    };
  }
  // Older scans: the list of switched-off profiles ([] = none off). PowerShell
  // sends a list of one as a bare string; anything else is "not read".
  const fd = sec.firewallDisabled;
  if (!Array.isArray(fd) && !(typeof fd === 'string' && fd.trim())) return { read: false, detail: false, otherAv, off: [], open: [], unsure: true };
  return { read: true, detail: false, otherAv, off: arr(sec.firewallDisabled).map(nice).filter(Boolean), open: [], unsure: true };
}

// The lock-out policies malware and scammers set. Set means any value but 0, for
// the whole PC or for an account (as Scam recovery reads the same values).
const POLICY_LABELS = {
  DisableTaskMgr: 'Task Manager disabled',
  DisableRegistryTools: 'Registry editor disabled',
  DisableCMD: 'Command Prompt disabled',
  NoDesktop: 'Desktop hidden',
  NoRun: 'Run menu removed',
  NoControlPanel: 'Control Panel blocked',
  NoFolderOptions: 'Folder Options removed',
};
function policyState(data) {
  const d = isObj(data) ? data : {};
  if (d.policies == null) return { detail: false, set: [], labels: arr(d.policyHijacks).map((x) => String(x)).filter(Boolean) };
  const set = [];
  for (const p of arr(d.policies)) {
    if (!isObj(p) || !Object.prototype.hasOwnProperty.call(POLICY_LABELS, String(p.id))) continue;
    const n = numOrNull(p.value);
    const on = n === null ? p.value != null && p.value !== '' && p.value !== false : n !== 0;
    if (on) set.push({ id: String(p.id), label: POLICY_LABELS[String(p.id)], machine: p.scope === 'machine', account: numOrNull(p.account) });
  }
  return { detail: true, set, labels: [] };
}

// Proxy. On for the whole PC or an account when ProxyEnable is 1 and a server is
// set, or a set-up script address is set, or a browser policy forces one
// (anything but "direct" or "system"). A saved address with the switch off is
// not a proxy in use. Same tests as Scam recovery.
function proxyState(data) {
  const d = isObj(data) ? data : {};
  const net = isObj(d.network) ? d.network : {};
  const px = isObj(net.proxy) ? net.proxy : null;
  if (!px) return { detail: false, hits: [], saved: text(net.proxyServer).trim() || text(net.autoConfig).trim() };
  const hits = [];
  const one = (machine, account, o) => {
    if (!isObj(o)) return;
    const server = text(o.server).trim();
    const script = text(o.autoConfig).trim();
    if (numOrNull(o.enabled) === 1 && server) hits.push({ kind: 'manual', machine, account, address: server });
    if (script) hits.push({ kind: 'script', machine, account, address: script });
  };
  one(true, null, px.machine);
  for (const a of arr(px.accounts)) one(false, isObj(a) ? numOrNull(a.account) : null, a);
  for (const p of arr(px.policy)) {
    if (!isObj(p)) continue;
    const mode = text(p.mode).trim();
    const server = text(p.server).trim();
    const pac = text(p.pacUrl).trim();
    if ((mode && !/^(direct|system)$/i.test(mode)) || server || pac) {
      hits.push({ kind: 'policy', machine: p.scope === 'machine', account: numOrNull(p.account), browser: /^edge$/i.test(text(p.browser)) ? 'Edge' : 'Chrome', address: server || pac || mode });
    }
  }
  return { detail: true, hits, saved: '' };
}

// Where a startup item or a scheduled task runs from. Scam recovery counts all
// of a user's own folders and the top of a drive (src/main/scam/judge.js); the
// same places are graded here. First match wins.
//   warning: temp, public, recycle, drive-root, downloads, desktop
//   note:    documents, appdata, programdata, profile (anywhere else in a
//            user's own folders: Scam recovery counts all of \\Users\\)
function placeOfPath(path) {
  const p = String(path == null ? '' : path).trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\').toLowerCase();
  if (!p) return '';
  if (/\\temp\\/.test(p) || /^%(temp|tmp)%/.test(p)) return 'temp';
  if (/\\users\\public\\/.test(p) || /^%public%/.test(p)) return 'public';
  if (/\\\$recycle\.bin\\/.test(p)) return 'recycle';
  if (/^[a-z]:\\[^\\]+$/.test(p)) return 'drive-root';
  const own = /^(?:[a-z]:\\users\\[^\\]+|%userprofile%)\\(?:onedrive[^\\]*\\)?(downloads|desktop|documents)\\/.exec(p);
  if (own) return own[1];
  if (/\\appdata\\/.test(p) || /^%(appdata|localappdata)%/.test(p)) return 'appdata';
  if (/^[a-z]:\\programdata\\/.test(p) || /^%(programdata|allusersprofile)%/.test(p)) return 'programdata';
  if (/^[a-z]:\\users\\[^\\]+\\/.test(p) || /^%userprofile%\\/.test(p)) return 'profile';
  return '';
}
// The same places anywhere in a whole command line: for an older scan that has
// no "exe", and for the arguments of the program that starts.
//   wide false (any program): a Temp or Public folder or the Recycle Bin (a
//     warning) and AppData or ProgramData (a note), as before. A backup tool
//     that is told to save to the Desktop is not "running from the Desktop".
//   wide true (the program is a host such as cmd, powershell, wscript, rundll32
//     or msiexec, so an argument names the file that really runs): every place.
function placeInCommand(command, wide) {
  const c = String(command == null ? '' : command).replace(/\//g, '\\').toLowerCase();
  if (!c) return '';
  if (/\\temp\\|%temp%|%tmp%/.test(c)) return 'temp';
  if (/\\users\\public\\|%public%/.test(c)) return 'public';
  if (/\\\$recycle\.bin\\/.test(c)) return 'recycle';
  if (wide) {
    if (/(?:^|[\s"',=])[a-z]:\\[^\\\s"',]+\.[a-z0-9]{1,4}(?=$|[\s"',])/.test(c)) return 'drive-root';
    const own = /(?:[a-z]:\\users\\[^\\]+|%userprofile%)\\(?:onedrive[^\\]*\\)?(downloads|desktop|documents)\\/.exec(c);
    if (own) return own[1];
  }
  if (/\\appdata\\|%appdata%|%localappdata%/.test(c)) return 'appdata';
  if (/[a-z]:\\programdata\\|%programdata%|%allusersprofile%/.test(c)) return 'programdata';
  if (wide && /[a-z]:\\users\\[^\\]+\\|%userprofile%\\/.test(c)) return 'profile';
  return '';
}
// Programs that run whatever file their arguments name.
const HOST_PROGRAM = /(?:^|\\)(?:cmd|powershell|pwsh|wscript|cscript|mshta|rundll32|regsvr32|msiexec|conhost|forfiles|java|javaw|python|pythonw|node)(?:\.exe)?$/i;
const RISKY_PLACES = ['temp', 'public', 'recycle', 'drive-root', 'downloads', 'desktop'];
const NOTE_PLACES = ['documents', 'appdata', 'programdata', 'profile'];
const PLACE_WORDS = {
  temp: 'a Temp folder', public: 'the Public folder', recycle: 'the Recycle Bin', 'drive-root': 'the top of a drive',
  downloads: 'a Downloads folder', desktop: 'a Desktop folder', documents: 'a Documents folder', appdata: 'AppData', programdata: 'ProgramData',
  profile: 'a user’s own folder',
};
// The first program named on a command line (for a scan with no "exe").
function firstProgram(command) {
  const c = String(command == null ? '' : command).trim();
  const quoted = /^"([^"]+)"/.exec(c);
  if (quoted) return quoted[1];
  const ext = /^(.*?\.(?:exe|com|bat|cmd|scr|vbs|js|ps1|lnk))(?=\s|$)/i.exec(c);
  // No file type to go by: only a command with no spaces is taken as a path
  // (an unquoted "C:\Program Files\..." must not be cut at its first space).
  return ext ? ext[1] : /\s/.test(c) ? '' : c;
}
// { place, grade }: grade is 'warning', 'note' or ''. The program's own place
// and anything its arguments point at are both looked at; the worse one counts.
function startPlace(exe, command) {
  const program = String(exe || firstProgram(command) || '').trim().replace(/^"+|"+$/g, '');
  const a = placeOfPath(program);
  const b = placeInCommand(command, HOST_PROGRAM.test(program));
  const gradeOf = (pl) => (RISKY_PLACES.includes(pl) ? 'warning' : NOTE_PLACES.includes(pl) ? 'note' : '');
  const rank = { warning: 2, note: 1, '': 0 };
  const place = rank[gradeOf(b)] > rank[gradeOf(a)] ? b : a;
  return { place, grade: gradeOf(place) };
}

// A Defender exclusion that covers somewhere malware lives or a kind of file
// that runs: a whole drive, or a program at the top of one; the whole Windows or
// Program Files folder; a user's folders, ProgramData, a Temp folder, the
// Recycle Bin; a program file type; a network address. An ordinary folder at the
// top of a drive (D:\Games) is a common choice and only gets the calm note.
// (Scam recovery raises every exclusion; these are the ones the scanner warns
// about.)
const RISKY_EXTENSIONS = ['exe', 'dll', 'bat', 'cmd', 'ps1', 'vbs', 'js', 'scr', 'msi', 'com'];
function exclusionIsRisky(kind, value) {
  const v = String(value == null ? '' : value).trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\').toLowerCase();
  if (!v) return false;
  if (kind === 'ip') return true;
  if (kind === 'extension') return RISKY_EXTENSIONS.includes(v.replace(/^\*?\./, ''));
  if (/^(?:[a-z]:|%systemdrive%)\\?\*?$/.test(v)) return true;
  const top = /^(?:[a-z]:|%systemdrive%)\\[^\\]*\.([a-z0-9]+)$/.exec(v);
  if (top && RISKY_EXTENSIONS.includes(top[1])) return true;
  if (/^(?:[a-z]:\\(?:windows|program files(?: \(x86\))?)|%(?:windir|systemroot|programfiles|programfiles\(x86\)|programw6432)%)(?:\\system32)?\\?\*?$/.test(v)) return true;
  if (/\\(users|programdata|temp|\$recycle\.bin)(\\|$)/.test(v)) return true;
  return /%(temp|tmp|appdata|localappdata|userprofile|public|programdata|allusersprofile|homepath)%/.test(v);
}
// { read, hidden, risky: [{kind,value}], others: [{kind,value}], tamperOff }
function exclusionState(data) {
  const d = isObj(data) ? data : {};
  const dex = isObj(d.defenderExclusions) ? d.defenderExclusions : null;
  const rs = readState(d);
  if (!dex) return { read: false, hidden: false, risky: [], others: [], tamperOff: null };
  let hidden = dex.hidden === true || dex.hidePolicy === true;
  const risky = [];
  const others = [];
  const take = (kind, list) => {
    for (const x of arr(list)) {
      const value = String(x == null ? '' : x).trim();
      if (!value) continue;
      // Windows prints a placeholder that starts "N/A" in place of a hidden list.
      if (/^n\/a/i.test(value)) { hidden = true; continue; }
      (exclusionIsRisky(kind, value) ? risky : others).push({ kind, value });
    }
  };
  take('path', dex.paths);
  take('process', dex.processes);
  take('extension', dex.extensions);
  take('ip', dex.ipAddresses);
  const read = rs.v2 ? dex.paths != null && !rs.reason('defenderExclusions') : true;
  return { read, hidden, risky, others, tamperOff: dex.tamperOff === true ? true : dex.tamperOff === false ? false : null };
}

// BitLocker on the Windows drive.
//   on, suspended (encrypted, protection switched off), none (not encrypted),
//   off (protection off, encryption state not read), changing, unknown
function bitlockerState(data) {
  const d = isObj(data) ? data : {};
  const bl = isObj(d.bitlocker) ? d.bitlocker : null;
  if (!bl) return { state: 'unknown', read: false };
  const prot = String(bl.protection == null ? '' : bl.protection).trim().toLowerCase();
  const status = String(bl.status == null ? '' : bl.status).trim().toLowerCase();
  if (prot === 'on' || prot === '1') return { state: 'on', read: true };
  if (prot === 'off' || prot === '0') {
    if (status === 'fullyencrypted') return { state: 'suspended', read: true };
    if (status === 'fullydecrypted') return { state: 'none', read: true };
    if (/inprogress|paused/.test(status)) return { state: 'changing', read: true };
    return { state: 'off', read: true };
  }
  return { state: 'unknown', read: true };
}

// ---------------------------------------------------------------------------
// Windows support dates.
// ---------------------------------------------------------------------------
// Windows 10 (Microsoft, "Windows 10 Extended Security Updates", en-gb page, and
// "Lifecycle FAQ - Extended Security Updates"; both read 21 December 2026):
// support ended on 14 October 2025. Extended Security Updates are for version
// 22H2 (build 19045) only. The consumer programme ends on 12 October 2027; the
// third and last year for organisations ends on 10 October 2028. Whether a PC is
// enrolled is not collected, so nothing here ever says that it is or is not.
// The consumer programme covers the Home, Professional, Pro Education and
// Workstations editions only; Enterprise and Education can only get updates
// through the programme an organisation buys.
// Versions before 22H2 each stopped earlier. The Home and Pro dates come from
// Scam recovery's table; for other editions no date is given.
const WIN10_END = '2025-10-14';
const WIN10_ESU_BUILD = 19045;
const WIN10_ESU_END = '2027-10-12';
const WIN10_ESU_ORG_END = '2028-10-10';
// Scam recovery's table lists the edition names that follow the Home and Pro
// dates; the same list is used here so the two tabs choose the same column.
const HOME_PRO_EDITIONS = new Set(arr(SUPPORT_TABLE.homeProEditions).map((e) => String(e).toLowerCase()));
// Enterprise, Education, IoT Enterprise and Enterprise multi-session (ServerRdsh)
// follow the longer column (Microsoft, "Windows 11 release information", read
// 21 December 2026). EditionID names: Microsoft's Intune "operatingSystemSKU"
// table, read 21 December 2026.
const LONG_EDITION = /^(enterprise|education|iotenterprise|serverrdsh)/i;
// Long-term servicing editions: EnterpriseS, EnterpriseSN, EnterpriseSEval (the
// Intune table above); IoTEnterpriseS is taken to follow the same pattern.
// Matched to the end of the name, so another edition that only starts the same way
// ("EnterpriseSubscription") is not taken for one of them.
const LTSC_EDITION = /^(iot)?enterprises(n|k|eval|neval)?$/i;

// What is known about this Windows' security updates.
//   kind:   'unknown' (build not read), 'server', 'ltsc', 'old' (before Windows 10), 'win10', 'win11'
//   status: 'supported', 'ended', 'esu-only' (Windows 10 22H2: updates only if
//           enrolled in Extended Security Updates), 'unknown'
//   end:    last day of free security updates (YYYY-MM-DD) or ''
//   esuUntil: '2027-10-12' while status is 'esu-only' on an edition the consumer
//           programme covers, else ''
//   esu:    while status is 'esu-only': 'consumer' or 'org' (only an
//           organisation can buy the updates for this edition), else ''
//   why:    for status 'unknown' on Windows 11: 'build' (not in the table, so it
//           may be newer than this version of TM Toolset knows) or 'edition'
function windowsSupport(system, now) {
  const sys = isObj(system) ? system : {};
  const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const build = numOrNull(sys.buildNumber) || 0;
  const caption = text(sys.caption);
  const editionId = text(sys.editionId).trim();
  const past = (ymd) => t > Date.parse(ymd + 'T23:59:59Z');
  const out = (o) => Object.assign({ kind: 'unknown', status: 'unknown', build, version: '', end: '', esuUntil: '', esu: '', edition: '', why: '' }, o);
  if (build <= 0) return out({});
  if (/server/i.test(caption) || (/^server/i.test(editionId) && !/^serverrdsh/i.test(editionId))) return out({ kind: 'server' });
  if (/LTS[CB]/i.test(caption) || LTSC_EDITION.test(editionId)) return out({ kind: 'ltsc' });
  if (build < 10240) return out({ kind: 'old', status: 'ended' });
  if (build < 22000) {
    // Older scans have no EditionID: go by the name, as below.
    const consumer = editionId ? HOME_PRO_EDITIONS.has(editionId.toLowerCase()) : !(/enterprise|education/i.test(caption) && !/pro\s+education/i.test(caption));
    const ed = consumer ? 'homepro' : 'long';
    if (build === WIN10_ESU_BUILD) {
      // (Before 14 October 2025 only a PC with a wrong clock, or a test, gets here.)
      const status = !past(WIN10_END) ? 'supported' : past(consumer ? WIN10_ESU_END : WIN10_ESU_ORG_END) ? 'ended' : 'esu-only';
      const only = status === 'esu-only';
      return out({ kind: 'win10', version: '22H2', edition: ed, end: WIN10_END, status, esuUntil: only && consumer ? WIN10_ESU_END : '', esu: only ? (consumer ? 'consumer' : 'org') : '' });
    }
    const old = arr(SUPPORT_TABLE.versions).find((v) => isObj(v) && v.windows === 10 && v.build === build);
    return out({ kind: 'win10', version: old ? String(old.version) : '', edition: ed, end: old && consumer ? String(old.endOfUpdates) : '', status: 'ended' });
  }
  const rel = win11Release(build);
  if (!rel) return out({ kind: 'win11', why: 'build' });
  let edition;
  if (editionId) edition = HOME_PRO_EDITIONS.has(editionId.toLowerCase()) ? 'homepro' : LONG_EDITION.test(editionId) ? 'long' : '';
  // Older scans have no EditionID: go by the name, as before ("Pro Education" follows Pro).
  else edition = /enterprise|education/i.test(caption) && !/pro\s+education/i.test(caption) ? 'long' : 'homepro';
  // "IoT Enterprise edition is not supported on Windows 11, version 26H1" (build
  // 28000; Microsoft, "Windows 11 release information", read 22 December 2026), so
  // no date is claimed for it.
  if (!edition || (rel.build === 28000 && (/^iotenterprise/i.test(editionId) || (!editionId && /\biot\b/i.test(caption))))) return out({ kind: 'win11', version: rel.name, why: 'edition' });
  const end = edition === 'long' ? rel.endLong : rel.end;
  return out({ kind: 'win11', version: rel.name, edition, end, status: past(end) ? 'ended' : 'supported' });
}

// `now` (milliseconds) is only passed by tests; the app always uses the real clock.
function evaluate(d, now) {
  d = d || {};
  now = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const findings = [];
  const add = (severity, category, title, summary, opts = {}) => {
    const f = {
      severity,
      category,
      title,
      summary,
      detail: opts.detail || '',
      recommendation: opts.recommendation || '',
      explain: opts.explain || '',
      actions: Array.isArray(opts.actions) ? opts.actions : [],
      links: Array.isArray(opts.links) ? opts.links : [],
    };
    // external: about a USB or other external drive, not this PC (always info).
    // notRead: a "could not check" finding (always info).
    if (opts.external === true) f.external = true;
    if (opts.notRead === true) f.notRead = true;
    findings.push(f);
    return f;
  };

  const sys = isObj(d.system) ? d.system : {};
  const rs = readState(d);

  // ---------- Drives: which are part of this PC ----------
  // Collector 2.0 marks each disk and volume external (USB, SD, MMC, FireWire) or
  // not. A finding about an external drive is a note only: it is named as an
  // external drive, weighs nothing in the score and is left out of the Syncro
  // note, the customer report and the Security check. "Not known" counts as part
  // of this PC, as before.
  const vols = arr(d.volumes).filter(isObj);
  const disks = arr(d.physicalDisks).filter(isObj);
  const volOf = (letter) => vols.find((v) => String(v.drive || '').toUpperCase() === String(letter || '').toUpperCase().slice(0, 2)) || null;
  const diskOf = (n) => { const k = numOrNull(n); return k == null ? null : disks.find((p) => numOrNull(p.number) === k) || null; };
  // The Windows drive: the collector's own mark when it sent one, else C:.
  const sysKnown = vols.some((v) => typeof v.isSystem === 'boolean');
  const isSysVol = (v) => (sysKnown ? v.isSystem === true : String(v.drive || '').toUpperCase() === 'C:');
  const isExtVol = (v) => !!v && v.external === true && !isSysVol(v);
  const isExtLetter = (letter) => isExtVol(volOf(letter));
  const isExtDisk = (p) => !!p && p.external === true && p.isSystem !== true;
  const lettersOn = (p) => { const k = numOrNull(p && p.number); return k == null ? [] : vols.filter((v) => numOrNull(v.diskNumber) === k && v.drive).map((v) => String(v.drive)); };
  // "Samsung SSD 870 (C:, D:)": the model, and the drive letters when known.
  const diskName = (p) => {
    const k = numOrNull(p && p.number);
    const name = String((p && p.friendlyName) || '').trim() || (k != null ? 'Disk ' + k : 'a drive');
    const letters = lettersOn(p);
    return letters.length ? `${name} (${letters.join(', ')})` : name;
  };
  const EXT_NOTE = 'This is an external or USB drive, not part of this PC.';
  const addExternal = (category, title, summary, opts) => add('info', category, 'External drive ' + title, `${summary} ${EXT_NOTE}`, Object.assign({}, opts, { external: true }));
  // An internal drive shows a fault in this scan (the dirty-volume advice asks).
  let driveFaults = false;
  // An account is named by its number, never by its name: finding details go into
  // the saved report. The accounts line on the Issue Scan tab lists the names in
  // this order, on screen only.
  const accountName = (i) => (i != null && i >= 0 ? `user account ${i + 1}` : 'one user account');

  // ---------- System / OS lifecycle ----------
  // Works out once whether this Windows release still gets security updates; the
  // "updates look stalled" rule further down reuses the answer.
  const support = windowsSupport(sys, now);
  const build = support.build;
  const caption = sys.caption || 'Windows';
  const osLine = `${caption}${sys.displayVersion ? ' ' + sys.displayVersion : ''} (build ${build})`;
  const LIFECYCLE_LINK = { label: 'Windows support dates (Microsoft)', url: 'https://learn.microsoft.com/lifecycle/products/' };
  const WIN11_LINK = { label: 'Windows 11 & requirements', url: 'https://www.microsoft.com/windows/windows-11' };
  let outOfSupport = false;
  let lifecycleFinding = null;
  if (support.kind === 'unknown' || support.kind === 'server') {
    // Build not read, or Windows Server: it has its own support dates, and the
    // Home/Pro rules below would give a wrong answer for it.
  } else if (support.kind === 'ltsc') {
    add('info', 'System', 'Long-term servicing edition of Windows', `${osLine}. LTSC and LTSB editions keep their own, longer support dates, so the usual Windows 10 and Windows 11 end dates do not apply.`, {
      recommendation: 'Check Microsoft’s support dates for this exact edition before advising an upgrade.',
      links: [LIFECYCLE_LINK],
    });
  } else if (support.kind === 'old') {
    const old = build >= 9600 ? 'Windows 8.1' : build >= 9200 ? 'Windows 8' : build >= 7600 ? 'Windows 7' : 'This version of Windows';
    outOfSupport = true;
    lifecycleFinding = add('warning', 'System', `${old} — past end of support`, `${caption} (build ${build}). Microsoft stopped security updates for it years ago, and current browsers and antivirus programs no longer support it either.`, {
      recommendation: 'It cannot be upgraded in place to Windows 11. Plan a replacement PC, or a clean install of a supported Windows if the hardware is good enough.',
      explain: 'Without security updates, newly discovered vulnerabilities on this PC stay unpatched. Tell the customer, so that what to do next is their informed decision.',
      links: [WIN11_LINK],
    });
  } else if (support.kind === 'win10' && support.status === 'supported') {
    // Only with the PC's clock set before 14 October 2025.
    add('ok', 'System', 'Windows 10', `${osLine} — security updates until ${ukDate(support.end)}.`);
  } else if (support.kind === 'win10') {
    // Windows 10. Free updates ended on 14 October 2025 for every version. Only
    // version 22H2 can still get them, through Extended Security Updates, and
    // this scan does not read whether the PC is enrolled: it never says it is,
    // or that it is not.
    const ready = win11Readiness(d, now);
    outOfSupport = true;
    let summary;
    let recommendation = ready.advice;
    let explain = 'Without security updates, newly discovered vulnerabilities on this PC stay unpatched. The choices are to upgrade to Windows 11 if the hardware qualifies (free), or to replace the PC. Tell the customer, so that it is their informed decision.';
    if (support.status === 'esu-only') {
      summary = `${caption} (build ${build}). Windows 10 stopped getting free security updates on ${ukDate(WIN10_END)}. This PC still gets them until ${ukDate(WIN10_ESU_END)} only if it is enrolled in Extended Security Updates, and this scan cannot tell whether it is.`;
      recommendation = `Look in Settings, Update & Security, Windows Update: it says there whether this PC is enrolled in Extended Security Updates. ${ready.advice}`;
      if (support.esu === 'org') {
        summary = `${caption} (build ${build}). Windows 10 stopped getting free security updates on ${ukDate(WIN10_END)}. This edition only still gets them if an organisation has bought Extended Security Updates for it, which can run until ${ukDate(WIN10_ESU_ORG_END)}, and this scan cannot tell whether it has.`;
        recommendation = `Ask whoever manages this PC whether Extended Security Updates have been bought for it. ${ready.advice}`;
      }
      explain = `Microsoft ended support for Windows 10 on ${ukDate(WIN10_END)}. A PC on version 22H2 can be enrolled in Extended Security Updates and then still gets a security update every month: until ${ukDate(WIN10_ESU_END)} for home users, and until ${ukDate(WIN10_ESU_ORG_END)} for organisations that buy them through volume licensing. A PC that is not enrolled gets none, so newly discovered vulnerabilities stay unpatched. The lasting answer is Windows 11 if the hardware qualifies (a free upgrade), or a replacement PC. Tell the customer, so that it is their informed decision.`;
    } else if (build === WIN10_ESU_BUILD && support.edition === 'long') {
      summary = `${caption} (build ${build}). Windows 10 stopped getting free security updates on ${ukDate(WIN10_END)}, and the Extended Security Updates an organisation could buy ended on ${ukDate(WIN10_ESU_ORG_END)}. This PC no longer receives security patches.`;
    } else if (build === WIN10_ESU_BUILD) {
      const orgs = now > Date.parse(WIN10_ESU_ORG_END + 'T23:59:59Z') ? '' : `, unless an organisation pays for Extended Security Updates through volume licensing (until ${ukDate(WIN10_ESU_ORG_END)})`;
      summary = `${caption} (build ${build}). Windows 10 stopped getting free security updates on ${ukDate(WIN10_END)}, and Extended Security Updates for home users ended on ${ukDate(WIN10_ESU_END)}. This PC no longer receives security patches${orgs}.`;
    } else {
      summary = support.end
        ? `${caption} (build ${build}). This older version of Windows 10${support.version ? ` (${support.version})` : ''} stopped getting security updates on ${ukDate(support.end)}, and Microsoft ended support for Windows 10 on ${ukDate(WIN10_END)} for every version. This PC no longer receives security patches.`
        : `${caption} (build ${build}). Microsoft ended support for Windows 10 on ${ukDate(WIN10_END)}, and this older version of Windows 10 stopped getting security updates before then. This PC no longer receives security patches.`;
    }
    lifecycleFinding = add('warning', 'System', 'Windows 10 — past end of support', summary, {
      recommendation,
      explain,
      detail: ready.detail,
      actions: [{ label: 'Check for updates', token: 'windows-update' }],
      links: [WIN11_LINK],
    });
  } else if (support.status === 'unknown') {
    // Windows 11, but not a build (or an edition) in the table. No date is
    // claimed and it is not called out of support.
    if (support.why === 'edition') {
      add('info', 'System', 'Windows 11: support dates not known for this edition', `${osLine}. This version of TM Toolset holds the support dates for the Home, Pro, Enterprise and Education editions only, so it cannot say when security updates end for this edition.`, {
        recommendation: 'Check Microsoft’s support dates for this exact edition.',
        links: [LIFECYCLE_LINK],
        notRead: true,
      });
    } else {
      add('info', 'System', 'Windows 11: support dates not known for this build', `${osLine}. This build is not in the list this version of TM Toolset knows, so it may be newer than the app. No support date is claimed for it.`, {
        recommendation: 'Check its support dates on Microsoft’s website, and update TM Toolset if a newer version is available.',
        links: [LIFECYCLE_LINK],
        notRead: true,
      });
    }
  } else if (support.status === 'ended') {
    outOfSupport = true;
    lifecycleFinding = add('warning', 'System', `Windows 11 ${support.version} — past end of support`, `${osLine}. Microsoft stopped security updates for this release of Windows 11 on ${ukDate(support.end)}.`, {
      recommendation: 'Install the current Windows 11 feature update from Windows Update (it is free). If Windows Update does not offer it, check that the PC still meets the Windows 11 requirements.',
      explain:
        'Each yearly release of Windows 11 only gets security updates for about two years (three for Enterprise and Education). After that the PC gets no more fixes until it moves to a newer release, which is a normal, free update.',
      actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
      links: [LIFECYCLE_LINK],
    });
  } else {
    add('ok', 'System', 'Windows 11', `${osLine} — a supported release (security updates until ${ukDate(support.end)}).`);
  }

  if (sys.isAdmin === false) {
    add('info', 'System', 'Scan ran without administrator rights', 'Some checks (BitLocker, TPM, Secure Boot, parts of the event log) may be incomplete.', {
      recommendation: 'Re-run the scanner as administrator for a full picture.',
    });
  }

  if (sys.tpmPresent === false) {
    add('info', 'Hardware', 'No TPM detected', 'No Trusted Platform Module was found. TPM 2.0 is required for Windows 11 and for BitLocker without a password.', {
      recommendation: 'Check whether a firmware TPM (Intel PTT / AMD fTPM) can be enabled in BIOS.',
    });
  }

  // ---------- Pending reboot ----------
  if (d.pendingReboot === true) {
    add('warning', 'Maintenance', 'Reboot pending', 'Windows is waiting on a restart to finish applying updates or file changes. This can cause odd behaviour and failed installs until it is done.', {
      recommendation: 'Restart the PC.',
    });
  }

  // ---------- Storage: free space ----------
  // Only the Windows drive can be "critical": Windows itself is not affected when
  // a data drive fills up. (isSysVol: the collector's mark, or C: on older scans.)
  for (const v of vols) {
    const pct = num(v.freePct);
    const freeGB = num(v.freeGB);
    const sizeGB = num(v.sizeGB);
    const label = `${v.drive}${v.label ? ' (' + v.label + ')' : ''}`;
    const isSystem = isSysVol(v);
    const ext = isExtVol(v);
    if (sizeGB <= 0) {
      // Windows gives no size for a volume it cannot open, e.g. a locked BitLocker drive.
      if (ext) {
        addExternal('Storage', `${label} could not be read`, 'Windows reported no size for this drive, so its free space could not be checked. It is usually locked by BitLocker, or unreadable.', {
          recommendation: 'Unlock the drive (or check it in Disk Management) if it needs checking, then scan again.',
        });
      } else {
        add('info', 'Storage', `Could not read ${label}`, 'Windows reported no size for this drive, so its free space could not be checked. It is usually locked by BitLocker, or unreadable.', {
          recommendation: 'Unlock the drive (or check it in Disk Management), then scan again.',
        });
      }
      continue;
    }
    // Recovery and maker-tools partitions, and other small volumes, are full by design.
    if (!isSystem && (sizeGB < 32 || /(^|[^a-z])(recovery|hp_tools|winre|restore|esp|oem)([^a-z]|$)/i.test(String(v.label || '')))) continue;
    if (ext) {
      if (pct < 7) {
        addExternal('Storage', `${label} is nearly full`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%).`, {
          recommendation: 'Nothing to do for this PC. Saving or backing up to this drive will start to fail when it fills.',
        });
      }
      continue;
    }
    if (isSystem && (pct < 7 || freeGB < 10)) {
      add('critical', 'Storage', `Very low disk space on ${label}`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%). Windows can become unstable below ~10% free.`, {
        recommendation: 'Free space now: Disk Cleanup, uninstall unused apps, empty the Recycle Bin, and move large files off this drive.',
        explain:
          'Windows needs headroom for updates, temp files and virtual memory. When the system drive fills up, updates fail, apps crash and everything slows down. Biggest quick wins are usually the Downloads folder, old Windows Update files (Disk Cleanup → "Clean up system files"), and large media files that can move to another drive or external storage.',
        actions: [
          { label: 'Disk Cleanup', token: 'disk-cleanup' },
          { label: 'Storage settings', token: 'storage-settings' },
          { label: 'Uninstall programs', token: 'programs' },
        ],
      });
    } else if (isSystem && pct < 15) {
      add('warning', 'Storage', `Low disk space on ${label}`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%).`, {
        recommendation: 'Clear space soon to keep performance and updates healthy.',
      });
    } else if (!isSystem && pct < 7) {
      add('warning', 'Storage', `${label} is nearly full`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%).`, {
        recommendation: 'Move or delete files on this drive if more room is needed. A full data drive does not make Windows unstable, but saving or backing up to it will start to fail.',
        actions: [{ label: 'Storage settings', token: 'storage-settings' }],
      });
    }
  }

  // ---------- Storage: TRIM on SSDs ----------
  // lastRun is the "Last run" date from Defragment and Optimize Drives (collect.ps1).
  // Windows' weekly maintenance normally TRIMs every SSD, so a month without a run
  // means maintenance isn't getting the chance (PC never idle, task off, TRIM off).
  const opt = d.optimise;
  if (opt && typeof opt === 'object') {
    // External SSDs are left out of the advice for this PC (they get a note below).
    const allSsds = arr(opt.volumes).filter((v) => v && v.media === 'SSD' && v.drive);
    const ssds = allSsds.filter((v) => !isExtLetter(v.drive));
    const extSsds = allSsds.filter((v) => isExtLetter(v.drive));
    const optActions = [{ label: 'Open Optimize Drives', token: 'optimize-drives' }];
    const trimExplain =
      'TRIM tells an SSD which blocks Windows no longer uses, so the drive can clear them in the background. Without it, writes slowly get slower and the drive wears a little faster. Windows normally does this by itself once a week during automatic maintenance; TM Toolset → Drive Health can run it now.';
    if (ssds.length && opt.trimOn === false) {
      add('warning', 'Storage', 'TRIM is turned off', 'Windows is set not to send TRIM to drives (DisableDeleteNotify = 1), so SSDs are never told which space is free.', {
        recommendation: 'Turn TRIM back on: TM Toolset → Drive Health → "Turn TRIM back on", or as administrator run: fsutil behavior set DisableDeleteNotify 0',
        explain: trimExplain,
      });
    }
    if (ssds.length && opt.taskEnabled === false) {
      add('warning', 'Maintenance', 'Weekly drive optimisation is turned off', 'The Windows "ScheduledDefrag" task is disabled, so SSDs are not trimmed automatically.', {
        recommendation: 'Turn the task back on: TM Toolset → Drive Health, or Optimize Drives → Change settings → "Run on a schedule".',
        explain: trimExplain,
        actions: optActions,
      });
    }
    for (const v of ssds) {
      // With TRIM off, the optimiser's date says nothing about TRIM: the warning above covers it.
      if (opt.trimOn === false) break;
      const t = v.lastRun ? Date.parse(v.lastRun) : NaN;
      const days = Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : null;
      if (days == null) {
        add('info', 'Storage', `No record of TRIM on ${v.drive}`, `Defragment and Optimize Drives has no "Last run" date for this SSD, so Windows may never have optimised it.`, {
          recommendation: 'Run Optimise now (TRIM) in TM Toolset → Drive Health, then check the weekly task is on.',
          explain: trimExplain,
          actions: optActions,
        });
      } else if (days > 30) {
        add('warning', 'Storage', `${v.drive} not trimmed for ${days} days`, `Windows last optimised this SSD ${days} days ago. Weekly maintenance should do it every 7 days.`, {
          recommendation: 'Run Optimise now (TRIM) in TM Toolset → Drive Health. If it keeps happening, check the weekly task is on and the PC is left on and idle sometimes so maintenance can run.',
          explain: trimExplain,
          actions: optActions,
        });
      } else {
        add('ok', 'Storage', `${v.drive} TRIM up to date`, `Windows last optimised this SSD ${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'}.`);
      }
    }
    for (const v of extSsds) {
      if (opt.trimOn === false) break;
      const t = v.lastRun ? Date.parse(v.lastRun) : NaN;
      const days = Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : null;
      // The "Last run" record is this PC's own: it says nothing about how the drive
      // was looked after on another PC.
      if (days == null) {
        addExternal('Storage', `${v.drive} has no record of TRIM on this PC`, 'Defragment and Optimize Drives on this PC has no "Last run" date for this SSD. That record belongs to this PC, so it says nothing about the drive\'s own history.', {
          recommendation: 'Nothing to do for this PC.',
        });
      } else if (days > 30) {
        addExternal('Storage', `${v.drive} not trimmed by this PC for ${days} days`, `This PC last optimised the SSD ${days} days ago.`, {
          recommendation: 'Nothing to do for this PC.',
        });
      }
    }
  }

  // ---------- Storage: SMART / physical health ----------
  // One grade for one drive: Drive Health's own sums over everything this scan
  // read about it (Windows' health word, wear and its SMART counts), so two
  // findings about the same drive never name two grades. Windows' word is only
  // passed on when it is one Drive Health acts on.
  const smartRows = arr(d.smart).filter(isObj);
  const gradeOf = (p, s) => driveVerdict.gradeFacts({
    health: p && /^(healthy|warning|unhealthy)$/i.test(String(p.healthStatus || '')) ? String(p.healthStatus) : '',
    wearPct: p && !isHdd(p) ? num(p.wearPct, 0) : 0,
    reallocated: s ? num(s.reallocatedSectors, 0) : 0,
    pending: s ? num(s.pendingSectors, 0) : 0,
    offlineUncorrectable: s ? num(s.offlineUncorrectable, 0) : 0,
    reportedUncorrectable: s ? num(s.reportedUncorrectable, 0) : 0,
  });
  const badSectors = (s) => num(s.reallocatedSectors, 0) > 0 || num(s.pendingSectors, 0) > 0 || num(s.offlineUncorrectable, 0) > 0 || num(s.reportedUncorrectable, 0) > 0;
  for (const p of disks) {
    const health = String(p.healthStatus || '').toLowerCase();
    const ext = isExtDisk(p);
    const name = diskName(p);
    const smartOfDisk = smartRows.find((s) => diskOf(s.diskNumber) === p) || null;
    // NOTE: only an explicit "Unhealthy"/"Warning" is a fault. Windows reports
    // "Unknown" (or a blank) when it simply can't read the drive's status —
    // routine for USB-bridged, virtual and some RAID disks — so that must NOT
    // raise a critical alert; fall through to the wear/temperature checks.
    if (health === 'unhealthy' || health === 'warning') {
      // Drive Health caps any drive Windows does not call Healthy at 40%, which
      // is Failing, and Boot repair warns on the same reading. The scanner says
      // the same thing: it asks drive-verdict.js for the grade.
      const g = gradeOf(p, smartOfDisk);
      const said = `Windows reports this ${p.mediaType || 'disk'} (${name}) as "${p.healthStatus}" (${p.operational || 'unknown'}). Drive Health grades a drive Windows reports this way as ${g.label}.`;
      if (ext) {
        addExternal('Storage', `${name}: Windows reports it as "${p.healthStatus}"`, said, {
          recommendation: 'If the data on it matters, copy it off before using the drive any further.',
          detail: diskDetail(p),
        });
      } else {
        driveFaults = true;
        add(g.label === 'Failing' ? 'critical' : 'warning', 'Storage', `Drive health: ${name}`, said, {
          recommendation: 'Back up this drive now and plan a replacement — this is an early-failure warning.',
          detail: diskDetail(p),
        });
      }
    }
    if (health !== 'unhealthy') {
      const wear = isHdd(p) ? -1 : num(p.wearPct, -1); // a hard disk has no wear
      // No grade here: this scan has only Windows' counter, and Drive Health also reads
      // the drive itself, so its grade can be worse than this figure alone.
      const wearText = (tail) => `Windows' own counter says ${wear}% of its rated life is used.${tail || ''} Drive Health reads the drive itself, so check it there too.`;
      if (wear >= WEAR_FAILING) {
        if (ext) {
          addExternal('Storage', `${name}: SSD heavily worn`, wearText(), { detail: diskDetail(p) });
        } else {
          driveFaults = true;
          add('warning', 'Storage', `SSD heavily worn: ${name}`, wearText(), {
            recommendation: 'Plan a replacement; back up important data.',
            detail: diskDetail(p),
          });
        }
      } else if (wear >= WEAR_CAUTION) {
        if (ext) addExternal('Storage', `${name}: SSD wear`, wearText(), { detail: diskDetail(p) });
        else add('info', 'Storage', `SSD wear: ${name}`, wearText(' Keep an eye on it.'), { detail: diskDetail(p) });
      }
      const temp = num(p.temperatureC, 0);
      if (temp >= 70) {
        if (ext) {
          addExternal('Storage', `${name} is running hot`, `Reported temperature is ${temp} °C.`, {});
        } else {
          add('warning', 'Storage', `Drive running hot: ${name}`, `Reported temperature is ${temp} °C.`, {
            recommendation: 'Check airflow/heatsink; sustained high temps shorten drive life.',
          });
        }
      }
    }
  }

  // ---------- Storage: mechanical system drive (SSD upgrade opportunity) ----------
  for (const p of disks) {
    if (!p.isSystem) continue;
    // Only flag when Windows clearly reports a mechanical drive. "Unspecified"
    // is left alone — both old SSDs and some SATA disks report it, and a wrong
    // "upgrade your drive" call on a machine that already has an SSD is worse
    // than a miss.
    if (/^hdd$/i.test(String(p.mediaType || ''))) {
      add('warning', 'Storage', 'System drive is a mechanical hard disk', `Windows boots from a spinning hard drive (${p.friendlyName}${p.sizeGB ? ', ' + p.sizeGB + ' GB' : ''}). This is usually the single biggest cause of a slow, laggy PC.`, {
        recommendation: 'Recommend an SSD upgrade (clone the drive over) — the most cost-effective speed boost there is.',
        explain:
          'A mechanical hard drive has moving parts and is dozens of times slower than a solid-state drive for the small, scattered reads Windows does constantly. On an HDD, boot, logins, app launches and updates all crawl no matter how fast the CPU or how much RAM is fitted. Cloning the system onto an SSD typically turns a 2–3 minute boot into 15–20 seconds and makes the whole machine feel new — the best-value upgrade you can offer.',
        detail: diskDetail(p),
      });
    }
  }

  // ---------- SMART failure attributes ----------
  for (const s of smartRows) {
    const realloc = num(s.reallocatedSectors, 0);
    const pending = num(s.pendingSectors, 0);
    const offUnc = num(s.offlineUncorrectable, 0);
    const repUnc = num(s.reportedUncorrectable, 0);
    const uncorr = offUnc + repUnc;
    const poh = num(s.powerOnHours, 0);
    // Which drive: the disk the collector matched (model and drive letters), else
    // the name in the SMART instance path. The Syncro note sends only the title,
    // summary and recommendation, so the drive is named there.
    const disk = diskOf(s.diskNumber);
    const ext = (s.external === true || isExtDisk(disk)) && !(disk && disk.isSystem === true);
    const name = disk ? diskName(disk) : smartDriveName(s.instance) || 'a drive';
    if (pending > 0 || uncorr > 0) {
      // The grade Drive Health gives the same readings (never Healthy with a
      // pending or uncorrectable sector).
      const g = gradeOf(disk, s);
      const sectors = `${pending} pending and ${uncorr} uncorrectable sector(s) reported by ${name}.`;
      const grade = `Drive Health grades these readings as ${g.label} (${g.pct}% health).`;
      const explain = 'Pending sectors are ones the drive could not read and is waiting to remap; uncorrectable sectors are already lost. Any non-zero count is a real early-failure sign — do not wait for it to grow.';
      if (ext) {
        addExternal('Storage', `${name}: bad sectors (SMART)`, `${sectors} ${grade}`, {
          recommendation: 'If the data on it matters, copy it off now, before using the drive any further.',
          explain,
          detail: smartDetail(s),
        });
      } else {
        driveFaults = true;
        add(g.label === 'Failing' ? 'critical' : 'warning', 'Storage', `Bad sectors detected (SMART): ${name}`, `${sectors} These are failing or already-lost sectors. ${grade}`, {
          recommendation: g.label === 'Failing'
            ? 'Back up now and replace the drive — pending/uncorrectable sectors mean data is already at risk.'
            : 'Back up this drive now, before any other work on it, and plan a replacement: bad sectors usually spread. TM Toolset → Drive Health shows the full SMART readings and can run a Surface read test.',
          explain,
          detail: smartDetail(s),
        });
      }
    } else if (realloc > 0) {
      // Graded by Drive Health's sums too: a count it calls Caution or Failing is
      // never "worth watching" here. `own` is what the sectors alone come to.
      const g = gradeOf(disk, s);
      const own = driveVerdict.gradeFacts({ reallocated: realloc });
      const few = g.label !== 'Failing' && own.label === 'Healthy';
      const many = `${realloc} sector${realloc === 1 ? '' : 's'}`;
      const said = `Drive Health grades these readings as ${g.label} (${g.pct}% health).`;
      const been = `${realloc === 1 ? 'has' : 'have'} been remapped after read/write errors`;
      if (ext) {
        addExternal('Storage', `${name}: ${few ? 'a few ' : ''}reallocated sectors (SMART)`, `${many} ${been}. ${said}`, {
          recommendation: few ? '' : 'If the data on it matters, copy it off before using the drive any further.',
          detail: smartDetail(s),
        });
      } else if (few) {
        add('info', 'Storage', 'A few reallocated sectors (SMART)', `${many} on ${name} ${been}. ${said} Worth watching: a rising count means replace the drive.`, { detail: smartDetail(s) });
      } else {
        driveFaults = true;
        add(g.label === 'Failing' ? 'critical' : 'warning', 'Storage', 'Reallocated sectors (SMART)', `${many} on ${name} ${been}. ${said}`, {
          recommendation: g.label === 'Failing'
            ? 'Back up this drive now and replace it.'
            : 'Back up this drive and plan a replacement: a drive that has started remapping sectors usually carries on.',
          detail: smartDetail(s),
        });
      }
    }
    if (poh >= 43800 && !ext) {
      add('info', 'Storage', 'High drive age', `${name}: about ${Math.round(poh / 8760)} years of power-on time (${poh} hours).`, { detail: smartDetail(s) });
    }
  }

  // ---------- Security ----------
  const sec = d.security || {};
  const avs = arr(sec.avProducts).filter((a) => a && a.name);
  // Multiple *active* real-time AV engines conflict. productState middle nibble 0x1000 = enabled.
  const activeAvs = avs.filter((a) => (num(a.state) & 0x1000) !== 0);
  const isDefender = (a) => /windows defender|microsoft defender/i.test(String(a.name));
  const staleAvs = avs.filter((a) => !isDefender(a) && (num(a.state) & 0x1000) === 0);
  if (activeAvs.length > 1) {
    add('warning', 'Security', 'Multiple active antivirus products', `${activeAvs.map((a) => a.name).join(' + ')} appear to be running real-time protection at once. Two live AV engines fight each other and cause slowdowns and quarantine loops.`, {
      recommendation: 'Keep one real-time AV; fully uninstall the others (leftover trials like Norton/McAfee are common).',
      explain:
        'Two live antivirus engines scanning the same files at the same moment collide — causing slowdowns, files locked in quarantine loops, and sometimes each one disabling the other, leaving the PC less protected than with just one. Decide which to keep, then remove the other with the vendor\'s official removal tool — ordinary Add/Remove Programs often leaves drivers and services behind.',
      actions: [{ label: 'Uninstall programs', token: 'programs' }],
      detail: avs.map((a) => `${a.name} — state 0x${num(a.state).toString(16)} (${(num(a.state) & 0x1000) ? 'active' : 'off'})`).join('\n'),
    });
  } else if (staleAvs.length) {
    // Microsoft Defender is always registered, and reads as "off" whenever another
    // product is in charge. That is normal, so only third-party products count here.
    add('info', 'Security', 'Leftover antivirus registration', `${staleAvs.map((a) => a.name).join(', ')} ${staleAvs.length === 1 ? 'is' : 'are'} registered with Windows Security but not running. Stale registrations (uninstalled or expired trials) can still cause confusing exclusion/behaviour issues.`, {
      recommendation: 'Remove any antivirus the customer no longer uses with the vendor’s official removal tool.',
      detail: avs.map((a) => `${a.name} — state 0x${num(a.state).toString(16)} (${(num(a.state) & 0x1000) ? 'active' : 'off'})`).join('\n'),
    });
  }

  // One answer for the findings list, the Security check card and the customer
  // report (antivirusState): a Defender that did not answer is never read as "on".
  const av = antivirusState(d);
  if (av.state === 'off' && av.why === 'off') {
    add('critical', 'Security', 'No real-time antivirus protection', 'Microsoft Defender real-time protection is off and no other active AV was detected.', {
      recommendation: 'Turn Defender real-time protection back on, or confirm a working third-party AV is installed.',
      explain: 'Nothing is actively watching this machine for malware right now. Sometimes malware itself disables protection, so if it will not turn back on, treat the PC as suspect and run an offline scan.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  } else if (av.state === 'off') {
    add('critical', 'Security', 'No real-time antivirus protection', 'Microsoft Defender did not answer and no other antivirus is running, so nothing is known to be protecting this PC.', {
      recommendation: 'Open Windows Security and check Virus & threat protection. If Defender will not start or will not answer, treat the PC as suspect and run an offline scan.',
      explain: 'A healthy Defender answers when it is asked for its status. When it does not, it may be damaged, switched off by policy, or disabled by malware. No other antivirus is registered as running in its place.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  } else if (av.state === 'unknown' && av.why === 'off-unread') {
    add('warning', 'Security', 'Defender is off, and other antivirus could not be checked', 'Microsoft Defender real-time protection is off. That is normal when another antivirus is running, but this scan could not read the list of installed antivirus products, so it cannot say whether the PC is protected.', {
      recommendation: 'Open Windows Security, Virus & threat protection, and see which antivirus is in charge. If there is none, switch Defender’s real-time protection back on.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  } else if (av.state === 'unknown') {
    add('info', 'Security', 'Antivirus could not be checked', 'Microsoft Defender did not answer, and the list of installed antivirus products could not be read, so this scan cannot say whether the PC is protected.', {
      recommendation: 'Check Windows Security, Virus & threat protection, by hand.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
      notRead: true,
    });
  } else if (sec.defenderRTP === true) {
    add('ok', 'Security', 'Real-time protection active', 'Microsoft Defender real-time protection is enabled.');
  }

  // Only when Defender is the antivirus in use: with another product in charge its
  // definitions stop updating (or read as a huge number), and that is not a fault.
  const sigAge = num(sec.defenderSigAgeDays, -1);
  const defenderInUse = sec.defenderAV !== false && sec.defenderRTP !== false && !activeAvs.some((a) => !isDefender(a));
  if (sigAge > SIG_MAX_DAYS && sigAge <= 3650 && defenderInUse) {
    add('warning', 'Security', 'Antivirus definitions out of date', `Defender signatures are ${sigAge} days old.`, { recommendation: 'Update definitions (Windows Security → Virus & threat protection → Check for updates).' });
  }

  // Firewall and User Account Control: the same tests Scam recovery makes on the
  // same settings (judge-settings.js), so the two tabs cannot disagree.
  const fw = firewallState(d);
  if (fw.off.length) {
    add('warning', 'Security', 'Windows Firewall partly disabled', `Disabled profile(s): ${fw.off.join(', ')}.`, {
      recommendation: 'Re-enable the firewall for all network profiles unless a managed firewall is in use.',
      actions: [{ label: 'Firewall settings', token: 'firewall' }],
    });
  }
  if (fw.open.length) {
    // On, but the default for incoming connections is "allow": it blocks nothing.
    add(fw.otherAv ? 'info' : 'warning', 'Security', 'Windows Firewall lets every incoming connection in',
      `The firewall is on, but for ${fw.open.join(', ')} networks it is set to allow every incoming connection, so it stops nothing coming in.${fw.otherAv ? ' Another security product is running and may have its own firewall, so this may be on purpose.' : ''}`, {
        recommendation: fw.otherAv
          ? 'Check that the other security product’s firewall is on. If it has none, set Windows Firewall back to blocking incoming connections.'
          : 'Set Windows Firewall back to blocking incoming connections that no rule allows (its default).',
        actions: [{ label: 'Firewall settings', token: 'firewall' }],
      });
  }

  const uac = uacState(d);
  if (uac.state === 'off') {
    add('warning', 'Security', 'User Account Control disabled', 'UAC is turned off, which removes an important barrier against silent privilege escalation by malware.', { recommendation: 'Re-enable UAC (default level or higher).' });
  } else if (uac.state === 'never-asks') {
    add('warning', 'Security', 'User Account Control never asks administrators', 'User Account Control is on, but it is set to approve every change an administrator account makes without asking (the "Never notify" end of the slider). That removes the same barrier as switching it off.', {
      recommendation: 'Put the slider back to its default in "Change User Account Control settings".',
    });
  } else if (uac.state === 'no-dim') {
    add('info', 'Security', 'User Account Control asks without dimming the screen', 'The "Do you want to allow this app" prompt is shown on the normal desktop, not the secure one (the third notch on the Windows slider). It still asks, but a remote-control tool or another program can answer it.', {
      recommendation: 'Put the slider back to its default in "Change User Account Control settings", unless the customer chose this.',
    });
  }

  if (sec.activation != null && num(sec.activation, 1) !== 1) {
    add('warning', 'System', 'Windows not activated', 'Windows reports it is not fully licensed/activated.', { recommendation: 'Check the licence / digital entitlement for this machine.' });
  }

  // BitLocker on the Windows drive. "Could not be read" is never "not encrypted".
  const bitlocker = bitlockerState(d);
  const SAVE_KEY = 'Save the recovery key now, while Windows still starts: TM Toolset → BIOS → BitLocker pre-work guard.';
  if (bitlocker.state === 'on') {
    add('info', 'Security', 'BitLocker is on: save the recovery key now', 'The Windows drive is encrypted with BitLocker. If Windows ever fails to start, a boot repair or a BIOS change can ask for the 48-digit recovery key, and without it the data cannot be reached.', { recommendation: SAVE_KEY });
  } else if (bitlocker.state === 'suspended') {
    add('info', 'Security', 'System drive encrypted, but protection is switched off', 'The Windows drive is fully encrypted, but BitLocker protection is off (suspended), so the drive opens without its key and the data is not protected.', {
      recommendation: `Switch protection back on once the work that needed it off is finished. ${SAVE_KEY}`,
    });
  } else if (bitlocker.state === 'none') {
    add('info', 'Security', 'System drive not encrypted', 'BitLocker is off and the Windows drive is not encrypted.', { recommendation: 'Consider enabling BitLocker on portable machines holding customer data.' });
  } else if (bitlocker.state === 'off') {
    add('info', 'Security', 'BitLocker protection is off', 'BitLocker protection on the Windows drive is off. Whether the drive itself is encrypted could not be read.', { recommendation: 'Consider enabling BitLocker on portable machines holding customer data.' });
  } else if (bitlocker.state === 'changing') {
    add('info', 'Security', 'BitLocker is part-way through encrypting or decrypting', 'Windows reports that the Windows drive is still being encrypted or decrypted, so protection is not on yet.', { recommendation: 'Let it finish, then scan again.' });
  } else if (bitlocker.read || rs.reason('bitlocker')) {
    add('info', 'Security', 'BitLocker could not be read', 'Windows did not say whether the Windows drive is protected by BitLocker. This does not mean the drive is unencrypted.', {
      recommendation: 'Check it in TM Toolset → BIOS → BitLocker pre-work guard before any work that could lock the drive.',
      notRead: true,
    });
  }

  // ---------- Network tamper indicators ----------
  const net = d.network || {};
  // Hosts file: only genuinely suspicious entries deserve a Security warning. The
  // old rule flagged ANY non-localhost line, so benign ad-block lists and dev
  // entries ("it always says something's not normal") tripped a false alarm.
  // Now: parse each entry, drop localhost self-maps, and split into
  //  (a) suspicious — a sensitive domain (Windows Update / activation / an AV /
  //      a bank) being tampered with, OR a redirect to a real (non-dead) IP:
  //      the actual malware / cracked-software signature; and
  //  (b) benign blocking — a domain pointed at a dead/loopback address, which is
  //      normal for ad-blockers and development and only warrants a calm note.
  const SENSITIVE = /(^|\.)(microsoft\.com|microsoftonline\.com|windowsupdate\.com|update\.microsoft\.com|msftncsi\.com|msftconnecttest\.com|office\.com|office365\.com|live\.com|windows\.com|apple\.com|mzstatic\.com|icloud\.com|google\.com|mozilla\.org|adobe\.com|activation|licensing)(\.|$)|\b(mcafee|norton|symantec|avast|avg|malwarebytes|emsisoft|bitdefender|kaspersky|eset|sophos|avira|trendmicro|windefend|defender|avcdn)\b|\b(paypal|hsbc|barclays|natwest|lloyds|santander|halifax|monzo|starling|revolut|nationwide|tsb|chase)\b/i;
  const isDeadTarget = (ip) => /^(0\.0\.0\.0|127\.0\.0\.1|::1|::|0:0:0:0:0:0:0:0|255\.255\.255\.255)$/i.test(ip);
  const hostEntries = arr(net.hostsEntries)
    .map((l) => String(l == null ? '' : l).trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => { const p = l.split(/\s+/); return { line: l, ip: p[0] || '', host: (p[1] || '').toLowerCase() }; })
    .filter((e) => e.ip && e.host && !(e.host === 'localhost' && /^(127\.0\.0\.1|::1)$/i.test(e.ip)));
  const suspicious = hostEntries.filter((e) => SENSITIVE.test(e.host) || !isDeadTarget(e.ip));
  const blocking = hostEntries.filter((e) => !(SENSITIVE.test(e.host) || !isDeadTarget(e.ip)));
  if (suspicious.length) {
    add('warning', 'Security', 'Suspicious hosts-file entries', `${suspicious.length} hosts-file entr${suspicious.length === 1 ? 'y' : 'ies'} either redirect a site to a specific server or tamper with a sensitive domain (Windows Update, an antivirus, or a bank). Malware and cracked software do exactly this.`, {
      recommendation: 'Review these entries and remove anything you do not recognise.',
      explain:
        'The hosts file maps website names to IP addresses before normal DNS is consulted. Blocking ad/tracker domains here is normal (ad-blockers, development). What is NOT normal — and what this flags — is a well-known domain (microsoft.com, Windows Update, an antivirus vendor, your bank) being redirected to a specific server, or its updates being blocked. That is a classic malware / pirated-software trick to send you to fake sites or stop security updates.',
      actions: [{ label: 'Open hosts file', token: 'hosts-file' }],
      detail: suspicious.map((e) => e.line).slice(0, 20).join('\n'),
    });
  } else if (blocking.length) {
    add('info', 'Security', 'Custom hosts-file entries (look normal)', `${blocking.length} custom hosts entr${blocking.length === 1 ? 'y' : 'ies'} found, all blocking domains by pointing them at a dead address — normal for ad-blockers or development. Nothing to worry about unless you did not set them up.`, {
      recommendation: 'No action needed unless these are unexpected.',
      detail: blocking.map((e) => e.line).slice(0, 20).join('\n'),
    });
  }
  // A proxy only counts when it is switched on (proxyState): a saved address with
  // the switch off is not a proxy in use.
  const proxy = proxyState(d);
  if (proxy.hits.length) {
    const what = (h) => (h.kind === 'manual' ? 'a manual proxy' : h.kind === 'script' ? 'a set-up script' : h.browser === 'Edge' ? 'an Edge policy' : `a ${h.browser} policy`);
    const parts = Array.from(new Set(proxy.hits.map((h) => `${what(h)} for ${h.machine ? 'the whole PC' : 'one user account'}`)));
    add('warning', 'Security', 'A proxy is switched on', `Web traffic is set to go through a proxy: ${parts.join('; ')}. Legitimate on managed networks, but anywhere else it is a known way to watch or redirect what the PC sends.`, {
      recommendation: 'Confirm with the customer that this proxy is expected. If it is not, switch it off in Settings, Network & internet, Proxy, and look for what set it.',
      detail: proxy.hits.map((h) => `${what(h)} (${h.machine ? 'whole PC' : accountName(h.account)}): ${h.address}`).join('\n'),
    });
  } else if (!proxy.detail && proxy.saved) {
    add('info', 'Security', 'A proxy address is saved', 'A proxy address is saved on this PC; this scan could not tell whether it is switched on.', {
      recommendation: 'Look in Settings, Network & internet, Proxy. If a proxy is switched on there, confirm it is expected.',
      detail: `Proxy: ${proxy.saved}`,
      notRead: true,
    });
  }

  // ---------- Stability: crashes & errors ----------
  const ev = d.events || {};
  const kp = num(ev.kernelPower41);
  if (kp >= 3) {
    add('warning', 'Stability', 'Repeated unexpected shutdowns', `${kp} unexpected power-loss/hard-reset events (Kernel-Power 41) in the last 14 days.`, { recommendation: 'Check PSU, battery, overheating and loose power connections.' });
  } else if (kp >= 1) {
    add('info', 'Stability', 'Unexpected shutdown detected', `${kp} Kernel-Power 41 event(s) in the last 14 days.`);
  }

  // Critical only for blue screens logged in the last 14 days. Dump files on
  // their own can be years old, so they are just a note.
  const bugs = arr(ev.bugchecks);
  const dumps = num(d.minidumps);
  if (bugs.length) {
    const n = bugs.length;
    add('critical', 'Stability', 'Blue-screen crashes (BSOD)', `${n} blue-screen crash${n === 1 ? '' : 'es'} recorded in the last 14 days. ${n === 1 ? 'A blue screen points' : 'Repeated blue screens point'} to a driver, memory or storage fault.`, {
      recommendation: 'Check the crash pattern, note the bugcheck code, and test RAM; suspect recently changed drivers/hardware.',
      explain:
        'Reliability Monitor shows the timeline — line up the first crash with a recent driver update, Windows update or new hardware. Event Viewer gives the bugcheck (STOP) code, which usually names the culprit. If crashes are random, run Windows Memory Diagnostic to rule out bad RAM. The dump files are in C:\\Windows\\Minidump.',
      actions: [
        { label: 'Reliability Monitor', token: 'reliability' },
        { label: 'Event Viewer', token: 'event-viewer' },
      ],
      detail: bugs.map((b) => `${b.time} — ${b.msg}`).join('\n'),
    });
  } else if (dumps > 0) {
    add('info', 'Stability', `${dumps} old crash dump file${dumps === 1 ? '' : 's'} on disk`, 'No blue screens were logged in the last 14 days, but Windows still holds dump files from earlier crashes. They can be months or years old.', {
      recommendation: 'Open Crash Analysis in TM Toolset to see when each crash happened and what caused it.',
      actions: [{ label: 'Reliability Monitor', token: 'reliability' }],
    });
  }

  const diskErrRaw = ev.diskErrors;
  const diskErrTotal = diskErrRaw && typeof diskErrRaw === 'object' ? num(diskErrRaw.total) : num(diskErrRaw);
  {
    // Errors on an external drive are a note; the rest count against this PC.
    const byDiskAll = arr(diskErrRaw && diskErrRaw.byDisk).filter(isObj);
    const extErr = byDiskAll.filter((x) => isExtDisk(diskOf(x.harddisk)));
    const byDisk = byDiskAll.filter((x) => !isExtDisk(diskOf(x.harddisk)));
    const extCount = extErr.reduce((n, x) => n + num(x.count), 0);
    const intTotal = byDiskAll.length && !byDisk.length ? 0 : Math.max(0, diskErrTotal - extCount);
    if (intTotal >= 1) {
      driveFaults = true;
      const named = byDisk
        .filter((x) => x.harddisk !== 'unknown')
        .map((x) => `Disk ${x.harddisk} — ${x.model}${x.serial ? ' (S/N ' + x.serial + ')' : ''}`);
      const where = named.length ? named.join('; ') : 'an attached drive (disk number not recorded in the events)';
      add('critical', 'Storage', 'Disk I/O errors in the event log', `${intTotal} disk-controller error event(s) in the last 14 days on: ${where}. Often a failing drive or a bad cable/port.`, {
        recommendation: 'Check the identified drive(s) below — the Drive Health tab (SMART and a Surface read test) will show whether it is a failing drive or just a bad cable/port.',
        explain: '"Disk" controller errors mean Windows retried or failed an I/O to a specific physical disk. The disk number below (Disk 0, 1, 2…) matches Disk Management / the physical drive, so you can tell which drive it was.',
        detail: byDisk.map((x) => `Disk ${x.harddisk}: ${x.count}× — ${x.model}${x.serial ? ' (S/N ' + x.serial + ')' : ''}`).join('\n'),
      });
    }
    if (extErr.length) {
      addExternal('Storage', `${extErr.map((x) => diskName(diskOf(x.harddisk))).join(', ')}: disk errors in the event log`, `${extCount} disk-controller error event(s) in the last 14 days. Often a failing drive, or a bad cable, port or enclosure.`, {
        recommendation: 'If the data on it matters, copy it off, then test the drive in TM Toolset → Drive Health.',
        detail: extErr.map((x) => `Disk ${x.harddisk}: ${x.count}× — ${x.model}`).join('\n'),
      });
    }
  }

  const appErrs = arr(ev.appErrors);
  const noisy = appErrs.filter((a) => num(a.count) >= 5);
  if (noisy.length) {
    add('info', 'Stability', 'Frequently crashing applications', noisy.map((a) => `${a.app} (${a.count}×)`).join(', '), { recommendation: 'Repair/reinstall or update the worst offenders.' });
  }

  // ---------- Hardware: problem devices & battery ----------
  const probs = arr(d.problemDevices);
  if (probs.length) {
    add('warning', 'Hardware', `${probs.length} device(s) with driver problems`, 'Devices are reporting errors in Device Manager (missing or faulty drivers).', {
      recommendation: 'Install the correct driver for each flagged device.',
      explain: 'Open Device Manager and look for the devices below (yellow triangle). Right-click → Update driver, or download the proper driver from the PC/part maker\'s support page. A "Code 28" means no driver is installed at all.',
      actions: [{ label: 'Open Device Manager', token: 'device-manager' }],
      detail: probs.map((p) => `${p.name} — error ${p.errorCode}${p.class ? ' [' + p.class + ']' : ''}`).join('\n'),
    });
  }

  const bat = d.battery;
  if (bat && bat.wearPct != null) {
    const w = num(bat.wearPct);
    if (w >= 40) {
      add('warning', 'Hardware', 'Battery heavily worn', `Battery holds about ${100 - w}% of its original design capacity (${w}% wear).`, { recommendation: 'Offer a battery replacement.' });
    } else if (w >= 25) {
      add('info', 'Hardware', 'Battery wear', `Battery is at roughly ${100 - w}% of design capacity (${w}% wear).`);
    }
  }

  // ---------- Performance / maintenance ----------
  // Every account's entries are listed, but one person only meets the
  // machine-wide ones plus their own, so the count is for the busiest account.
  const startupAll = arr(d.startup);
  const perAcct = {};
  for (const s of startupAll) if (s && s.account != null) perAcct[s.account] = (perAcct[s.account] || 0) + 1;
  const startupN = startupAll.filter((s) => s && s.account == null).length + Math.max(0, ...Object.values(perAcct));
  if (startupN >= 12) {
    add('warning', 'Performance', `${startupN} startup programs`, 'A high number of auto-start programs slows boot and steals memory.', {
      recommendation: 'Disable non-essential startup items, then restart to feel the difference.',
      explain:
        'Usually safe to disable: software updaters and "helpers" (Adobe, Java, iTunes, Spotify, Steam, printer/vendor updaters), chat and cloud apps you do not need the moment you log in, and pre-installed bloatware. Keep enabled: antivirus/security, touchpad / audio / graphics utilities, and any backup or sync tool you rely on. Disabling only stops it launching at startup — you can still open it manually any time.',
      actions: [
        { label: 'Open Startup settings', token: 'startup-apps' },
        { label: 'Open Task Manager', token: 'task-manager' },
      ],
      detail: startupAll.slice(0, 25).map((s) => `${s.name}  —  ${s.command}`).join('\n'),
    });
  } else if (startupN >= 7) {
    add('info', 'Performance', `${startupN} startup programs`, 'Worth a quick trim if boot feels slow.', { detail: startupAll.map((s) => `${s.name}  —  ${s.command}`).join('\n') });
  }

  const mem = d.memory || {};
  if (num(mem.usedPct) >= 90) {
    add('warning', 'Performance', 'Memory almost full', `RAM is ${mem.usedPct}% used (${mem.freeMB} MB free of ${mem.totalMB} MB).`, { recommendation: 'Close heavy apps, or consider a RAM upgrade for this workload.' });
  }

  // ---------- Performance: low total RAM for the OS ----------
  const ramGB = num(sys.ramGB);
  if (ramGB > 0 && ramGB <= 4) {
    add('warning', 'Performance', `Only ${ramGB} GB of RAM`, `${ramGB} GB is below what modern Windows needs to run comfortably — the PC will lean heavily on the (far slower) page file and feel sluggish with a browser and a couple of apps open.`, {
      recommendation: 'Recommend a RAM upgrade — 8 GB minimum, 16 GB for comfortable everyday use.',
      explain:
        'Windows 10/11 plus a modern browser can use several gigabytes on their own. With 4 GB or less, the machine constantly shuffles memory to and from disk (paging), which hammers the drive and makes everything stutter. A RAM upgrade is usually inexpensive and one of the most noticeable improvements you can make, especially alongside an SSD.',
    });
  } else if (ramGB > 4 && ramGB <= 8) {
    add('info', 'Performance', `${ramGB} GB of RAM`, `${ramGB} GB is workable but tight for heavy multitasking or lots of browser tabs.`, {
      recommendation: 'Consider 16 GB if the customer runs many apps/tabs at once.',
    });
  }

  // ---------- Performance: active power plan ----------
  const pp = d.powerPlan || {};
  const PWR_SAVER_GUID = 'a1841308-3541-4fab-bc81-f71556f20b4a';
  const isSaver = (pp.guid && pp.guid.toLowerCase() === PWR_SAVER_GUID) || /power\s*saver/i.test(pp.name || '');
  if (isSaver) {
    if (pp.isLaptop) {
      add('info', 'Performance', 'Power plan set to Power Saver', `The active Windows power plan is "${pp.name || 'Power saver'}". On a laptop this is normal on battery, but it caps CPU speed and can make the machine feel sluggish if it is left on while plugged in.`, {
        recommendation: 'If the customer reports slowness, switch to Balanced (or High performance) while on mains power.',
        actions: [{ label: 'Power & sleep settings', token: 'power-settings' }],
      });
    } else {
      add('warning', 'Performance', 'Desktop running on Power Saver', `The active Windows power plan is "${pp.name || 'Power saver'}". On a desktop there is no reason to cap performance like this — it throttles the CPU and is a common hidden cause of a "slow" PC.`, {
        recommendation: 'Switch to the Balanced power plan (or High performance) and re-test.',
        explain:
          'The Power Saver plan deliberately holds the CPU at a low clock speed and aggressively parks cores to save energy — which makes sense on a laptop running on battery, but on a desktop it just makes everything slower for no benefit. Switching to Balanced usually restores full speed instantly, with no downside on a mains-powered machine.',
        actions: [{ label: 'Power & sleep settings', token: 'power-settings' }],
      });
    }
  }

  const junk = d.junk || {};
  const junkMB = num(junk.userTempMB) + num(junk.winTempMB) + num(junk.wuCacheMB) + num(junk.prefetchMB) + num(junk.minidumpMB);
  if (junkMB >= 1024) {
    add('info', 'Maintenance', `~${(junkMB / 1024).toFixed(1)} GB of reclaimable junk`, 'Temp files, Windows Update cache, prefetch and crash dumps are using noticeable space.', {
      recommendation: 'Clear temp + update cache (Disk Cleanup / Storage Sense).',
      actions: [{ label: 'Disk Cleanup', token: 'disk-cleanup' }],
      detail: `User temp: ${junk.userTempMB} MB\nWindows temp: ${junk.winTempMB} MB\nUpdate cache: ${junk.wuCacheMB} MB\nPrefetch: ${junk.prefetchMB} MB\nCrash dumps: ${junk.minidumpMB} MB`,
    });
  }

  const lastHotfix = d.lastHotfix ? new Date(d.lastHotfix) : null;
  if (lastHotfix && !Number.isNaN(lastHotfix.getTime())) {
    // Whole days, counted as the Security check card counts them.
    const days = Math.floor((now - lastHotfix.getTime()) / 86400000);
    if (outOfSupport && lifecycleFinding) {
      // Say how old the last update is on the end-of-support finding.
      if (days >= 0) lifecycleFinding.detail = [lifecycleFinding.detail, `Last update installed ${days} day${days === 1 ? '' : 's'} ago.`].filter(Boolean).join('\n');
    }
    if (days >= UPDATE_STALLED_DAYS && support.status === 'esu-only') {
      // Windows 10 22H2: Microsoft still publishes a security update every month
      // for PCs enrolled in Extended Security Updates (until 12 October 2027), so
      // an old last update still means something here.
      add('warning', 'Maintenance', 'Windows updates look stalled', `The last update was installed ${days} days ago. Windows 10 22H2 still gets a security update every month until ${ukDate(support.esu === 'org' ? WIN10_ESU_ORG_END : WIN10_ESU_END)} when it is enrolled in Extended Security Updates, so either this PC is not enrolled or its updates are not arriving.`, {
        recommendation: support.esu === 'org' ? 'Ask whoever manages this PC whether Extended Security Updates have been bought for it. If they have, run Windows Update; if it keeps failing, reset the update components.' : 'Look in Settings, Update & Security, Windows Update: it says there whether the PC is enrolled. If it is, run Windows Update; if it keeps failing, reset the update components.',
        actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
      });
    } else if (outOfSupport && lifecycleFinding) {
      // Nothing is stalled: Microsoft has stopped publishing updates for this release.
    } else if (days >= UPDATE_STALLED_DAYS) {
      add('warning', 'Maintenance', 'Windows updates look stalled', `The last update was installed ${days} days ago.`, {
        recommendation: 'Run Windows Update; if it keeps failing, reset the update components.',
        actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
      });
    } else if (days > UPDATE_MAX_DAYS) {
      // The Security check card fails "Updates installed recently" from here on.
      add('info', 'Maintenance', 'No recent Windows updates', `The last update was installed ${days} days ago. Windows normally gets a security update every month.`, {
        recommendation: 'Run Windows Update until it says the PC is up to date.',
        actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
      });
    }
  }

  // Delayed-start and trigger-start services are listed as "Auto" by Windows but
  // are normally stopped, so the usual ones are left out (as are per-user services).
  const QUIET_SERVICES = /^(gupdate|gupdatem|edgeupdate|edgeupdatem|googleupdater.*|sppsvc|mapsbroker|remoteregistry|wbiosrvc|trustedinstaller|tiledatamodelsvc|cdpsvc|bits|dosvc|dbupdate|dbupdatem|clr_optimization_.*)$/i;
  const stopped = arr(d.stoppedAutoServices).filter((s) => s && !QUIET_SERVICES.test(String(s.name || '')) && !/_[0-9a-f]{4,}$/i.test(String(s.name || '')));
  if (stopped.length >= 1) {
    const names = stopped.slice(0, 15).map((s) => `${s.display || s.name}`);
    add('info', 'Maintenance', `${stopped.length} automatic service(s) not running`, 'Services set to start automatically are currently stopped. Usually harmless, occasionally a symptom.', {
      actions: [{ label: 'Open Services', token: 'services' }],
      detail: names.join('\n'),
    });
  }

  // ---------- Drive failure prediction & dirty bit ----------
  const fpAll = arr(d.failurePredict).filter(isObj);
  const fpDisk = (x) => diskOf(x.diskNumber);
  const fpExt = (x) => (x.external === true || isExtDisk(fpDisk(x))) && !(fpDisk(x) && fpDisk(x).isSystem === true);
  const fpName = (x) => (fpDisk(x) ? diskName(fpDisk(x)) : smartDriveName(x.instance) || 'A drive');
  const fp = fpAll.filter((x) => !fpExt(x));
  if (fp.length) {
    driveFaults = true;
    add('critical', 'Storage', 'Drive predicts imminent failure (SMART)', `${Array.from(new Set(fp.map(fpName))).join(', ')}: the disk controller has set its SMART failure-prediction flag. This is the strongest early warning of drive death there is.`, {
      recommendation: 'Back up immediately and replace the drive before it fails.',
      detail: fp.map((x) => x.instance).join('\n'),
    });
  }
  for (const x of fpAll.filter(fpExt)) {
    addExternal('Storage', `${fpName(x)}: predicts failure (SMART)`, 'The drive has set its SMART failure-prediction flag: the strongest early warning that it is about to fail.', {
      recommendation: 'If the data on it matters, copy it off now.',
      detail: String(x.instance || ''),
    });
  }
  const dirtyAll = arr(d.dirtyVolumes).map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  const dirty = dirtyAll.filter((l) => !isExtLetter(l));
  const dirtyExt = dirtyAll.filter((l) => isExtLetter(l));
  if (dirty.length) {
    // Windows checks a drive marked this way by itself when the PC next restarts,
    // and tries to fix what it finds (Microsoft, "fsutil dirty", read 22 December
    // 2026). A repair writes to the drive, so the data comes off first when the
    // drive is suspect, and before any restart.
    const isSysLetter = (l) => { const v = volOf(l); return v ? isSysVol(v) : !sysKnown && l.toUpperCase().slice(0, 2) === 'C:'; };
    const sysDirty = dirty.filter(isSysLetter);
    const otherDirty = dirty.filter((l) => !isSysLetter(l));
    const steps = [`Back up the files on ${dirty.length === 1 ? 'it' : 'them'} first.`];
    steps.push(driveFaults
      ? 'This scan also shows drive faults, so copy the data off before you restart the PC or run any chkdsk: Windows may run the check by itself at the next restart, and a repair writes to the drive.'
      : 'Windows may run the check by itself at the next restart.');
    if (sysDirty.length) steps.push(`For the Windows drive (${sysDirty.join(', ')}), use TM Toolset → Repairs → Check Disk (scan), or the File-system check on this tab, to see whether there are real errors. A repair of that drive (chkdsk /f) runs at the next restart.`);
    if (otherDirty.length) steps.push(`For ${otherDirty.join(', ')}, run chkdsk /f once the data is safe.`);
    add('warning', 'Storage', `Volume marked "dirty": ${dirty.join(', ')}`, 'Windows has flagged the volume as needing a disk check, usually after an unclean shutdown or file-system errors.', {
      recommendation: steps.join(' '),
    });
  }
  if (dirtyExt.length) {
    addExternal('Storage', `${dirtyExt.join(', ')} marked "dirty"`, 'Windows has flagged the volume as needing a disk check, usually after it was unplugged while in use, or after file-system errors.', {
      recommendation: 'Back up the files on it before any disk check. If it is a customer’s drive, copy the data off first: a repair writes to the drive.',
    });
  }

  // ---------- WHEA hardware errors ----------
  const whea = num(d.wheaErrors);
  if (whea >= 1) {
    // Corrected errors (often harmless PCIe ones) are counted too, so only a lot of them is critical.
    add(whea >= 20 ? 'critical' : 'warning', 'Hardware', 'Hardware errors logged (WHEA)', `${whea} Windows Hardware Error Architecture event(s) in the last 60 days — these come from the CPU, memory or PCIe bus, not software.`, {
      recommendation: 'Test RAM (MemTest), check temperatures, and update firmware/BIOS. Recurring WHEA errors usually mean failing hardware.',
    });
  }

  // ---------- Windows Update failures ----------
  const wuErr = num(d.wuErrors);
  if (wuErr >= 3) {
    add('warning', 'Maintenance', 'Windows Update is failing', `${wuErr} Windows Update errors logged in the last 60 days.`, {
      recommendation: 'Run the Windows Update troubleshooter, or reset the update components (SoftwareDistribution + catroot2).',
      actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
    });
  }

  // ---------- Malware indicators: policies / default values / associations ----------
  // Set means any value but 0, for the whole PC or for an account (policyState).
  const pol = policyState(d);
  const POLICY_EXPLAIN = 'Things like a disabled Task Manager or Registry Editor are classic malware self-defence — it stops you from seeing or removing it. On a company-managed PC these may be set deliberately by IT; on a home machine, assume infection.';
  if (pol.detail && pol.set.length) {
    const lines = Array.from(new Set(pol.set.map((p) => `${p.label} (${p.machine ? 'whole PC' : 'one user account'})`)));
    add('warning', 'Security', 'Restrictive policies set on this PC', `These restrictions are commonly set by malware to lock you out of cleanup tools: ${lines.join('; ')}.`, {
      recommendation: 'If this is not a managed/enterprise policy, treat it as a malware indicator and clear these policy values.',
      explain: POLICY_EXPLAIN,
      detail: pol.set.map((p) => `${p.label}: ${p.machine ? 'whole PC' : accountName(p.account)}`).join('\n'),
    });
  } else if (!pol.detail && pol.labels.length) {
    add('warning', 'Security', 'Restrictive policies set on this account', `These restrictions are commonly set by malware to lock you out of cleanup tools: ${pol.labels.join(', ')}.`, {
      recommendation: 'If this is not a managed/enterprise policy, treat it as a malware indicator and clear these policy values.',
      explain: POLICY_EXPLAIN,
      detail: pol.labels.join('\n'),
    });
  }
  // The collector flags the plain cases itself. Newer collectors also send the raw
  // values (defaultsRaw), compared here with the Windows defaults so that a second
  // program appended after the genuine one is caught too.
  const defs = arr(d.defaults).map((x) => String(x));
  const assoc = arr(d.assocHijack).map((x) => String(x));
  const raw = d.defaultsRaw && typeof d.defaultsRaw === 'object' ? d.defaultsRaw : null;
  if (raw) {
    if (userinitAltered(raw.userinit, raw.systemRoot) && !defs.some((l) => /^Userinit\s*=/i.test(l))) defs.push(`Userinit = ${String(raw.userinit).trim()}`);
    const bootLines = bootExecuteLines(raw.bootExecute);
    if (bootLines.some((l) => !/^autocheck\s+autochk(\s|$)/i.test(l)) && !defs.some((l) => /^BootExecute\s*=/i.test(l))) defs.push(`BootExecute = ${bootLines.join(' | ')}`);
    const exeCmd = String(raw.exefile == null ? '' : raw.exefile).trim();
    if (exeCmd && exeCmd !== '"%1" %*' && !assoc.some((l) => /^exefile open command/i.test(l))) assoc.push(`exefile open command = ${exeCmd}`);
  }
  const startupDefs = defs.filter((l) => !/^BootExecute\s*=/i.test(l));
  const bootDefs = defs.filter((l) => /^BootExecute\s*=/i.test(l));
  if (startupDefs.length) {
    add('critical', 'Security', 'Core Windows startup values have been altered', 'Winlogon / boot values were changed from their defaults — a classic persistence trick for malware that loads itself at logon or boot.', {
      recommendation: 'Investigate for infection and restore these values to Windows defaults.',
      detail: startupDefs.join('\n'),
    });
  }
  if (bootDefs.length) {
    // A warning, not critical: a few genuine disk and defrag tools add an entry here.
    add('warning', 'Security', 'Extra program set to run before Windows starts', 'The BootExecute value holds something other than the normal Windows disk check. A few disk and defrag tools add an entry here; so does some malware.', {
      recommendation: 'If the entry is not a disk tool the customer installed, treat it as a sign of malware and restore the value to "autocheck autochk *".',
      detail: bootDefs.join('\n'),
    });
  }
  if (assoc.length) {
    add('critical', 'Security', 'Executable file association hijacked', 'The handler that runs .exe files has been redirected — malware does this so it launches whenever any program is opened.', {
      recommendation: 'Restore the .exe association to the Windows default (exefile) and run a full malware scan.',
      explain: 'Normally double-clicking any program runs it directly. When this association is hijacked, Windows runs the malware first every single time you open anything — which is why these infections are so persistent. This needs a proper malware clean-up, not just a settings tweak.',
      detail: assoc.join('\n'),
    });
  }

  // ---------- Printing ----------
  const pj = arr(d.printJobs);
  if (pj.length) {
    const total = pj.reduce((n, p) => n + num(p.stuck), 0);
    add('info', 'Hardware', `${total} stuck print job(s)`, `Jobs are stuck in the queue on: ${pj.map((p) => p.printer).join(', ')}.`, { recommendation: 'Clear the print queue (restart the Print Spooler service if it persists).' });
  }

  // ---------- Network ----------
  const nd = d.net || {};
  const internet = (nd.internet || '').toLowerCase();
  const apipa = arr(nd.apipa).filter(Boolean);
  // nd.ipv4 comes from the adapter that is up and has a default gateway. Windows
  // keeps a 169.254 address on unplugged and virtual adapters, so one of those only
  // matters when the adapter in use has no proper address either.
  const liveIps = arr(nd.ipv4).map((x) => String(x || '').trim()).filter(Boolean);
  const hasRealIp = liveIps.some((ip) => !/^169\.254\./.test(ip));
  if (apipa.length && !hasRealIp) {
    add('warning', 'Network', 'No IP from DHCP (APIPA address)', `The adapter has a self-assigned 169.254.x.x address — it is not getting an IP from the router.`, {
      recommendation: 'Check the cable/Wi-Fi, run ipconfig /renew, and confirm the router/DHCP is working.',
      explain: 'A 169.254 "APIPA" address is Windows giving up on DHCP. It is the classic "connected but no internet" cause.',
    });
  }
  // Windows' own status comes from the first network profile, which can be a virtual
  // adapter. If the PC has just resolved a public name, it is online.
  if (internet && internet !== 'internet' && nd.dnsResolves !== true) {
    add('warning', 'Network', 'No internet connectivity', `Windows reports this connection as "${nd.internet}".`, { recommendation: 'If it is local-only, the gateway or DNS is the likely culprit.' });
  }
  if (nd.dnsResolves === false) {
    add('warning', 'Network', 'DNS resolution is failing', 'The PC could not resolve a well-known domain — DNS is misconfigured, or malware/filtering is blocking it.', {
      recommendation: 'Flush DNS (ipconfig /flushdns), check the DNS servers, and consider a Winsock/TCP-IP reset if it persists.',
      detail: arr(nd.dns).length ? 'Configured DNS: ' + arr(nd.dns).join(', ') : '',
    });
  }
  const gp = nd.gatewayPing;
  if (gp && gp.ok === false) {
    add('warning', 'Network', 'Cannot reach the gateway', 'Pinging the default gateway failed — likely a local link or router problem.', { recommendation: 'Check the cable/Wi-Fi and the router.' });
  } else if (gp && gp.ok && num(gp.avgMs) >= 10) {
    add('info', 'Network', 'High latency to the router', `~${gp.avgMs} ms to the gateway — high for a local link; possible Wi-Fi interference or a failing connection.`);
  }
  if (nd.smb1 === true) {
    add('warning', 'Security', 'SMBv1 is enabled', 'The obsolete SMBv1 protocol is on — a well-known security risk (the WannaCry vector).', { recommendation: 'Disable SMB1 unless a genuine legacy device needs it.' });
  }

  // ---------- Defender exclusions + tamper protection ----------
  // The places and file types Scam recovery treats as a problem are a warning
  // here too (exclusionState); a hidden list is said, not passed over.
  const ex = exclusionState(d);
  const exLine = (e) => `${e.kind === 'ip' ? 'Network address' : e.kind === 'extension' ? 'File type' : e.kind === 'process' ? 'Program' : 'Folder or file'}: ${e.value}`;
  if (ex.hidden) {
    add('warning', 'Security', 'Defender’s list of what it ignores is hidden', 'A policy hides Microsoft Defender’s list of exclusions, even from an administrator, so this scan could not see everything Defender is set to ignore. The exclusions still apply.', {
      recommendation: 'On a PC that is not managed by a company, remove the policy value HideExclusionsFromLocalAdmins, then scan again and review the list.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  }
  if (ex.risky.length) {
    add('warning', 'Security', 'Antivirus exclusions in suspicious locations', `${ex.risky.length} Defender exclusion(s) cover a place or a kind of file that malware uses: a user folder, Temp, ProgramData, a whole drive, the Windows or Program Files folder, a program at the top of a drive, a program file type or a network address. Malware commonly adds these to whitelist itself.`, {
      recommendation: 'Review each exclusion and remove any you did not set.',
      explain: 'Legit software occasionally adds an exclusion, but one that covers a user folder, Temp, a whole drive or every .exe file is a classic way malware tells antivirus to ignore it.',
      detail: ex.risky.map(exLine).concat(ex.others.length ? ['', 'Other exclusions:'].concat(ex.others.map(exLine)) : []).join('\n'),
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  } else if (ex.others.length) {
    add('info', 'Security', `${ex.others.length} antivirus exclusion(s) configured`, 'Worth a glance to confirm they are all intentional.', { detail: ex.others.map((e) => e.value).join('\n') });
  }
  // Tamper Protection guards Defender, so it only matters while Defender is the
  // antivirus in charge (the same test as the Security check card).
  if (ex.tamperOff === true && av.defenderOn && !av.others.length) {
    add('warning', 'Security', 'Defender Tamper Protection is off', 'Tamper Protection stops malware (or users) from disabling Defender — it is off here.', {
      recommendation: 'Turn Tamper Protection back on in Windows Security.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  }

  // ---------- Suspicious persistence ----------
  // Where each startup item and scheduled task runs from (startPlace). A warning
  // for a Temp or Public folder, the Recycle Bin, the top of a drive, and a
  // user's Downloads or Desktop: the places Scam recovery also counts. AppData,
  // ProgramData and Documents are where per-user apps (Teams, Discord, Spotify,
  // OneDrive) and many updaters live, so those are listed once as a note. Files
  // in the Startup folders are not path-tested (that folder is itself under
  // AppData or ProgramData, so every one of them would match); they are named in
  // the same note.
  // Anything that runs from a risky place warns, wherever the task is filed: a
  // task tucked under \Microsoft\Windows\ is a known hiding place. Only Defender's
  // own tasks are left out of the note, and only when the program itself (not an
  // argument) is in Defender's folder.
  const DEFENDER_EXE = /^\s*"?(?:[a-z]:\\ProgramData|%ProgramData%|%ALLUSERSPROFILE%)\\Microsoft\\Windows Defender\\/i;
  const placeList = (list) => Array.from(new Set(list.map((x) => PLACE_WORDS[x.place]))).join(', ');
  const tempOrPublic = (list) => list.every((x) => x.place === 'temp' || x.place === 'public');
  // Collector 2.0 lists every task outside Windows and Program Files (tasks);
  // older scans only the ones it had already picked out (suspiciousTasks).
  const tasks = (d.tasks != null ? arr(d.tasks) : arr(d.suspiciousTasks)).filter(isObj).map((t) => Object.assign({ t }, startPlace(t.exe, t.run)));
  const riskyTasks = tasks.filter((x) => x.grade === 'warning');
  const userTasks = tasks.filter((x) => x.grade === 'note' && !DEFENDER_EXE.test(String(x.t.run || x.t.exe || ''))).map((x) => x.t);
  if (riskyTasks.length) {
    const plain = tempOrPublic(riskyTasks);
    add('warning', 'Security',
      plain ? `${riskyTasks.length} scheduled task(s) running from a temporary or public folder` : `${riskyTasks.length} scheduled task(s) running from an unusual folder`,
      plain ? 'Scheduled tasks that launch from a Temp or Public folder are a common malware persistence trick.' : `These tasks start a program from: ${placeList(riskyTasks)}. Installed programs do not normally run from there; malware often does.`, {
        recommendation: 'Review these in Task Scheduler and delete anything you do not recognise.',
        actions: [{ label: 'Open Task Scheduler', token: 'task-scheduler' }],
        detail: riskyTasks.slice(0, 15).map((x) => `${x.t.path || ''}${x.t.name}  →  ${x.t.run}`).join('\n'),
      });
  }
  if (d.tasksTruncated === true) {
    add('info', 'Security', 'Not every scheduled task was checked', 'This PC has more scheduled tasks outside the Windows and Program Files folders than the scan lists, so only the first 200 were checked.', {
      recommendation: 'Look through Task Scheduler by hand for anything you do not recognise.',
      actions: [{ label: 'Open Task Scheduler', token: 'task-scheduler' }],
      notRead: true,
    });
  }
  const pathStartup = arr(d.startup).filter((s) => isObj(s) && s.source !== 'StartupFolder').map((s) => Object.assign({ s }, startPlace(s.exe, s.command)));
  const riskyStartup = pathStartup.filter((x) => x.grade === 'warning');
  const userStartup = pathStartup.filter((x) => x.grade === 'note').map((x) => x.s);
  if (riskyStartup.length) {
    const plain = tempOrPublic(riskyStartup);
    add('warning', 'Security',
      plain ? `${riskyStartup.length} startup item(s) running from a temporary or public folder` : `${riskyStartup.length} startup item(s) running from an unusual folder`,
      plain ? 'Auto-start entries that point at a Temp or Public folder are a common malware persistence location.' : `These entries start a program from: ${placeList(riskyStartup)}. Installed programs do not normally run from there; malware often does.`, {
        recommendation: 'Review these startup entries and remove anything unexpected.',
        actions: [{ label: 'Open Startup settings', token: 'startup-apps' }],
        detail: riskyStartup.slice(0, 15).map((x) => `${x.s.name}  →  ${x.s.command}`).join('\n'),
      });
  }
  const folderStartup = arr(d.startup).filter((s) => isObj(s) && s.source === 'StartupFolder' && !/^desktop\.ini$/i.test(String(s.name || '')));
  const userItems = userTasks.length + userStartup.length + folderStartup.length;
  if (userItems) {
    const docs = tasks.concat(pathStartup).some((x) => x.grade === 'note' && (x.place === 'documents' || x.place === 'profile'));
    add('info', 'Security', `${userItems} item${userItems === 1 ? ' starts' : 's start'} from a user folder`, `These start by themselves from ${docs ? 'AppData, ProgramData or a user’s own folders' : 'AppData or ProgramData'}. That is normal for apps such as Teams, Discord, Spotify and OneDrive, and for many updaters. Malware uses the same folders, so look down the list for anything you do not recognise.`, {
      recommendation: 'No action needed unless something on the list is unexpected.',
      actions: [
        { label: 'Open Startup settings', token: 'startup-apps' },
        { label: 'Open Task Scheduler', token: 'task-scheduler' },
      ],
      detail: userStartup
        .slice(0, 15)
        .map((s) => `Startup: ${s.name}  →  ${s.command}`)
        .concat(folderStartup.slice(0, 15).map((s) => `Startup folder: ${s.name}`))
        .concat(userTasks.slice(0, 15).map((t) => `Task: ${t.path || ''}${t.name}  →  ${t.run}`))
        .join('\n'),
    });
  }

  // ---------- Browser extensions ----------
  const be = d.browserExt || {};
  const beParts = [];
  if (num(be.chrome)) beParts.push(`Chrome: ${num(be.chrome)}`);
  if (num(be.edge)) beParts.push(`Edge: ${num(be.edge)}`);
  if (num(be.firefox)) beParts.push(`Firefox: ${num(be.firefox)}`);
  const beTotal = num(be.chrome) + num(be.edge) + num(be.firefox);
  if (beTotal > 0) {
    add(beTotal >= 15 ? 'warning' : 'info', 'Security', `${beTotal} browser extension(s) installed`, `${beParts.join(' · ')}. Extensions are the main route for adware and PUPs.`, {
      recommendation: beTotal >= 15 ? 'Review and remove unknown extensions — a high count often means bundled adware.' : 'Worth a quick review for anything the customer did not install.',
    });
  }

  // ---------- Windows image health ----------
  const ih = (d.imageHealth || '').toLowerCase();
  if (ih === 'repairable') {
    add('warning', 'System', 'Windows system files are corrupt (repairable)', 'DISM reports the component store is corrupt but repairable.', {
      recommendation: 'Run DISM /Online /Cleanup-Image /RestoreHealth, then sfc /scannow.',
      explain: 'This typically causes update failures and odd glitches. RestoreHealth pulls fresh files from Windows Update; follow with SFC to repair protected system files.',
    });
  } else if (ih === 'notrepairable') {
    add('critical', 'System', 'Windows system files are corrupt (not repairable online)', 'DISM reports component-store corruption it cannot repair online.', { recommendation: 'An in-place repair/upgrade (or clean reinstall) is likely needed.' });
  }

  // ---------- Time sync ----------
  // On a PC that is not on a domain the Windows Time service starts on demand and is
  // normally stopped, so a stopped service is not reported. What matters is where
  // the time comes from.
  // Collector 2.0 reads the Windows Time setting itself (type "NoSync": never
  // syncs); older scans carried the words w32tm printed (source).
  const ts = isObj(d.timeSync) ? d.timeSync : {};
  if (String(ts.type || '').toLowerCase() === 'nosync') {
    add('info', 'Maintenance', 'Clock not syncing to the internet', 'Windows is set never to sync its clock with a time server, so the clock can drift and break updates/secure sites.', { recommendation: 'Point w32time at an NTP server and resync (w32tm /resync).' });
  } else if (ts.source && /local cmos|free-running/i.test(String(ts.source))) {
    add('info', 'Maintenance', 'Clock not syncing to the internet', 'The time source is the local hardware clock, not an internet time server — it can drift and break updates/secure sites.', { recommendation: 'Point w32time at an NTP server and resync (w32tm /resync).' });
  }

  // ---------- What could not be checked ----------
  // One note names every check the scan could not make, with why. A check that
  // was not read is never counted as fine: each core one takes 5 off the score,
  // and the summary line says the scan is incomplete.
  const notCheckedFull = notCheckedOf(d);
  const notChecked = notCheckedFull.map((x) => ({ check: x.check, label: x.label, reason: x.reason }));
  const coreMissing = notCheckedFull.filter((x) => x.core).length;
  const incomplete = coreMissing > 0;
  if (notChecked.length) {
    const n = notChecked.length;
    add('info', 'Maintenance', `${incomplete ? 'Scan incomplete: ' : ''}${n} check${n === 1 ? '' : 's'} could not be run`,
      `This scan could not read: ${notChecked.map((x) => `${x.label} (${REASON_WORDS[x.reason] || REASON_WORDS.failed})`).join('; ')}. Nothing is known about ${n === 1 ? 'it' : 'them'}, so ${n === 1 ? 'it is' : 'they are'} not counted as fine.`, {
        recommendation: sys.isAdmin === false ? 'Run TM Toolset as administrator and scan again.' : 'Scan again. If the same checks cannot be run again, check those items by hand.',
        notRead: true,
      });
  }

  // ---------- Score & counts ----------
  const counts = { critical: 0, warning: 0, info: 0, ok: 0 };
  let penalty = 0;
  for (const f of findings) {
    counts[f.severity] = (counts[f.severity] || 0) + 1;
    penalty += SEVERITY_WEIGHT[f.severity] || 0;
  }
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty), 100 - 5 * coreMissing));

  // Order: worst first.
  const order = { critical: 0, warning: 1, info: 2, ok: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const summary = buildSummary(sys, counts, incomplete ? notChecked.length : 0);

  return { findings, counts, score, summary, incomplete, notChecked };
}

// The drive's name from its WMI instance path, e.g.
// "SCSI\Disk&Ven_WDC&Prod_WD10EZEX-08WN4A0\4&1a2b&0&000000_0" -> "WDC WD10EZEX-08WN4A0".
function smartDriveName(instance) {
  const s = String(instance || '');
  const tidy = (x) => String(x || '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  let m = /Prod_([^\\]+)/i.exec(s);
  if (m) {
    const ven = /Ven_([^&\\]+)/i.exec(s);
    return tidy((ven ? ven[1] + ' ' : '') + m[1]);
  }
  m = /\\Disk([^\\]+)/i.exec(s);
  return m ? tidy(m[1]) : '';
}

function smartDetail(s) {
  const bits = [];
  const drive = smartDriveName(s.instance);
  if (drive) bits.push(`Drive: ${drive}`);
  if (s.reallocatedSectors != null) bits.push(`Reallocated sectors (5): ${s.reallocatedSectors}`);
  if (s.pendingSectors != null) bits.push(`Pending sectors (197): ${s.pendingSectors}`);
  if (s.offlineUncorrectable != null) bits.push(`Uncorrectable (198): ${s.offlineUncorrectable}`);
  if (s.reportedUncorrectable != null) bits.push(`Reported uncorrectable (187): ${s.reportedUncorrectable}`);
  if (s.reallocationEvents != null) bits.push(`Reallocation events (196): ${s.reallocationEvents}`);
  if (s.powerOnHours != null) bits.push(`Power-on hours: ${s.powerOnHours}`);
  // Many drives pack the lowest and highest temperatures into the same raw value;
  // the current one is the low byte. Anything outside 1-100 is not a temperature.
  const t = num(s.temperatureC, -1) >= 0 ? num(s.temperatureC, -1) % 256 : -1;
  if (t >= 1 && t <= 100) bits.push(`Temperature: ${t} °C`);
  return bits.join('\n');
}

// ---- Windows 11 releases and upgrade requirements ----
// Last day of security updates for each Windows 11 release: Home/Pro, then
// Enterprise/Education (which run a year longer). Every date here was read on
// 21 December 2026 from Microsoft's "Windows 11 release information" page (the
// Home and Pro column, and the Enterprise, Education and IoT Enterprise column)
// and its "Windows 11 Enterprise and Education" lifecycle page.
// 26H1 (build 28000) is for new devices only; its number is higher than 26H2's
// (26300) although it came out first, which is why a build is only ever matched
// exactly. test/scanner/facts-windows-support.test.js fails if a Home and Pro
// date here differs from Scam recovery's table or Boot drive's.
const WIN11_RELEASES = [
  { build: 22000, name: '21H2', end: '2023-10-10', endLong: '2024-10-08' },
  { build: 22621, name: '22H2', end: '2024-10-08', endLong: '2025-10-14' },
  { build: 22631, name: '23H2', end: '2025-11-11', endLong: '2026-11-10' },
  { build: 26100, name: '24H2', end: '2026-10-13', endLong: '2027-10-12' },
  { build: 26200, name: '25H2', end: '2027-10-12', endLong: '2028-10-10' },
  { build: 26300, name: '26H2', end: '2028-10-10', endLong: '2029-10-09' },
  { build: 28000, name: '26H1', end: '2028-03-14', endLong: '2029-03-13' },
];

// The release with exactly this build number, or null. A build that is not in
// the table is never given the dates of the nearest release: it may be newer
// than this version of the app knows.
function win11Release(build) {
  const b = numOrNull(build);
  return WIN11_RELEASES.find((r) => r.build === b) || null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// '2026-10-13' -> '13 October 2026'
function ukDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(iso);
}

// Is the processor one Windows 11 supports? true / false, or null when it cannot be
// settled. The rules live in win11.js (one set, taken from Microsoft’s published lists).
function win11Cpu(name) {
  const c = win11.classifyCpu(name);
  return c.state === 'pass' ? true : c.state === 'fail' ? false : null;
}

// Words the Windows 11 advice for the out-of-support finding from win11.assess().
// data is the whole scan (system, volumes, physicalDisks).
// `now` (milliseconds) is only passed by tests and by evaluate().
function win11Readiness(data, now) {
  const r = win11.assess(data, { esuUntil: windowsSupport(isObj(data) ? data.system : null, now).esuUntil });
  const line = (x) => x.label + (x.found ? ': ' + x.found : '') + (x.state !== 'pass' && x.fix ? '. ' + x.fix : '');
  const ok = r.rows.filter((x) => x.state === 'pass').map(line);
  const fails = r.rows.filter((x) => x.state === 'fail').map(line);
  const unknown = r.rows.filter((x) => x.state === 'unsure').map(line);
  let advice;
  if (r.verdict === 'no') {
    advice = 'This PC does not meet the Windows 11 requirements. ' + r.summary + ' The details list each requirement and what was found.';
  } else if (r.verdict === 'unsure') {
    advice = 'No Windows 11 blockers were found, but some requirements could not be checked (see the details). ' + r.summary + ' Run Microsoft’s PC Health Check to confirm before planning the upgrade.';
  } else if (r.verdict === 'firmware') {
    advice = 'This PC can run Windows 11 once a BIOS setting is changed. ' + r.summary + ' Then run Microsoft’s PC Health Check to confirm, back up, and plan the free in-place upgrade.';
  } else {
    advice = 'This PC passes the Windows 11 checks this scan can make (64-bit, processor, memory, storage, TPM 2.0 and Secure Boot), so plan the free in-place upgrade. Back up first, and run Microsoft’s PC Health Check to confirm.';
  }
  const detail = ['Windows 11 requirements:']
    .concat(ok.map((x) => '  OK: ' + x))
    .concat(fails.map((x) => '  Not met: ' + x))
    .concat(unknown.map((x) => '  Not checked: ' + x))
    .join('\n');
  return { verdict: r.verdict, ok, fails, unknown, advice, detail };
}

// Winlogon "Userinit" should hold only Windows' own userinit.exe. True when it
// holds anything else, including a second program added after the genuine one.
function userinitAltered(value, systemRoot) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return false;
  const parts = v.split(',').map((p) => p.trim().replace(/^"|"$/g, '').toLowerCase()).filter(Boolean);
  if (parts.length !== 1) return true;
  const root = String(systemRoot || 'C:\\Windows').toLowerCase().replace(/\\+$/, '');
  const genuine = [root + '\\system32\\userinit.exe', 'c:\\windows\\system32\\userinit.exe', '%systemroot%\\system32\\userinit.exe', '%windir%\\system32\\userinit.exe', 'userinit.exe', 'userinit'];
  return !genuine.includes(parts[0]);
}

// BootExecute is a list of lines; the collector may send an array or one string.
function bootExecuteLines(value) {
  return arr(value)
    .map((x) => String(x == null ? '' : x))
    .join('\n')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

const isHdd = (p) => /hdd/i.test(p.mediaType || '');
function diskDetail(p) {
  const bits = [];
  if (p.mediaType) bits.push(`Type: ${p.mediaType}`);
  if (p.busType) bits.push(`Bus: ${p.busType}`);
  if (p.sizeGB) bits.push(`Size: ${p.sizeGB} GB`);
  if (!isHdd(p) && (p.wearPct > 0 || (p.wearPct === 0 && /nvme/i.test(p.busType || '')))) bits.push(`Wear (Windows' counter): ${p.wearPct}%`);
  if (p.temperatureC != null) bits.push(`Temp: ${p.temperatureC} °C`);
  if (p.powerOnHours != null) bits.push(`Power-on hours: ${p.powerOnHours}`);
  return bits.join('\n');
}

// notRun: how many checks could not be run when the scan is incomplete, else 0.
function buildSummary(sys, counts, notRun) {
  const parts = [];
  if (sys.model) parts.push(sys.model.trim());
  if (sys.caption) parts.push(sys.caption.trim() + (sys.displayVersion ? ' ' + sys.displayVersion : ''));
  if (sys.cpu) parts.push(sys.cpu.trim());
  if (sys.ramGB) parts.push(`${sys.ramGB} GB RAM`);
  if (sys.uptimeHours != null) parts.push(`up ${sys.uptimeHours}h`);
  let line = parts.join('  ·  ');
  // An incomplete scan never says that no issues were found.
  const gap = notRun > 0 ? `scan incomplete: ${notRun} check${notRun === 1 ? '' : 's'} could not be run` : '';
  if (counts.critical) line += `  —  ${counts.critical} critical issue${counts.critical === 1 ? ' needs' : 's need'} attention${gap ? '; ' + gap : ''}`;
  else if (counts.warning) line += `  —  ${counts.warning} thing${counts.warning === 1 ? '' : 's'} to look at${gap ? '; ' + gap : ''}`;
  else if (gap) line += `  —  ${gap}`;
  else line += '  —  no major issues found by this scan';
  return line;
}

module.exports = {
  WEAR_CAUTION, WEAR_FAILING, UPDATE_MAX_DAYS, UPDATE_STALLED_DAYS, SIG_MAX_DAYS, evaluate, win11Cpu, win11Readiness, win11Release, smartDriveName, userinitAltered,
  // Shared judgements (the Security check card and the customer report use the same ones).
  windowsSupport, antivirusState, uacState, firewallState, policyState, proxyState, exclusionState, exclusionIsRisky, bitlockerState,
  startPlace, notCheckedOf, ukDate,
  WIN11_RELEASES, WIN10_END, WIN10_ESU_BUILD, WIN10_ESU_END, WIN10_ESU_ORG_END, CORE_CHECKS, CHECK_LABELS,
};
