'use strict';
// Security check sheet for one PC, laid out under the five Cyber Essentials headings.
// Pure: reads what the Issue Scanner already collected (collect.ps1) and returns rows.
//
// It is a check of this PC's settings, not a certificate, and the wording says so.
// A row is "pass" or "fail" only when the collected value settles it; anything that
// could not be read is "unchecked". The output never includes file paths, command
// lines, account names or exclusion lists (those can hold Windows user names).

const GROUPS = [
  { id: 'firewall', title: 'Firewall' },
  { id: 'config', title: 'Secure settings' },
  { id: 'updates', title: 'Security updates' },
  { id: 'malware', title: 'Malware protection' },
  { id: 'access', title: 'User access' },
  { id: 'extra', title: 'Also worth having' },
];

// The judgements are the Issue Scanner's own (rules.js), so this card, the
// findings list and the customer report cannot disagree about the same facts.
const rules = require('./rules');

const DISCLAIMER = 'This is a check of the settings on this one PC. It is not a Cyber Essentials certificate.';
// The limits are the findings list's own (rules.js), so the two cannot differ.
const { UPDATE_MAX_DAYS, SIG_MAX_DAYS } = rules;
const DAY = 86400000;

const num = (v) => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n; };
const str = (v) => (typeof v === 'string' ? v : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const clean = (s, max) => str(s).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 60);

function ukDate(ms) {
  if (!Number.isFinite(ms)) return '';
  try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); } catch (_) { return ''; }
}
const daysWord = (n) => (n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);

function evaluate(data, opts) {
  const d = obj(data);
  const o = obj(opts);
  const now = o.now != null && Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const sys = obj(d.system);
  const sec = obj(d.security);
  const net = obj(d.net);
  const rows = [];
  const add = (group, key, label, state, found, fix) => rows.push({ group, key, label, state, found: found || '', fix: state === 'pass' ? '' : (fix || '') });

  // ---- Firewall ----
  // Off for a network type fails. On, but letting every incoming connection in,
  // fails too (it blocks nothing), unless another security product is running.
  // A scan that did not read the incoming rule cannot pass the row.
  const fw = rules.firewallState(d);
  const fwNames = (list) => list.map((x) => clean(x, 12)).filter((x) => /^(Domain|Private|Public)$/i.test(x));
  if (!fw.read) add('firewall', 'firewall', 'Windows Firewall', 'unchecked', 'Could not be read', 'Check Windows Security, Firewall and network protection.');
  else if (fw.off.length) add('firewall', 'firewall', 'Windows Firewall', 'fail', `Off for: ${fwNames(fw.off).length ? fwNames(fw.off).join(', ') : 'at least one network type'}`, 'Switch it back on in Windows Security, unless another firewall product has taken over.');
  else if (fw.open.length && !fw.otherAv) add('firewall', 'firewall', 'Windows Firewall', 'fail', `On, but it lets every incoming connection in for: ${fwNames(fw.open).join(', ') || 'at least one network type'}`, 'Set Windows Firewall back to blocking incoming connections that no rule allows (its default).');
  else if (fw.open.length) add('firewall', 'firewall', 'Windows Firewall', 'pass', `On. It lets every incoming connection in for: ${fwNames(fw.open).join(', ') || 'at least one network type'}. Another security product is running and may have its own firewall`);
  else if (!fw.detail) add('firewall', 'firewall', 'Windows Firewall', 'unchecked', 'On; whether incoming connections are blocked could not be read', 'Scan again with this version of TM Toolset, or check Windows Security, Firewall and network protection.');
  else if (fw.unsure) add('firewall', 'firewall', 'Windows Firewall', 'unchecked', 'Could not be read for every network type', 'Check Windows Security, Firewall and network protection.');
  else add('firewall', 'firewall', 'Windows Firewall', 'pass', 'On for every network type');

  // ---- Secure settings ----
  // "On" is not enough: set to never ask an administrator, it stops nothing.
  const uac = rules.uacState(d).state;
  const UAC_FIX = 'Put User Account Control back to its default level (search for "UAC" in the Start menu).';
  if (uac === 'on') add('config', 'uac', 'User Account Control', 'pass', 'On');
  else if (uac === 'no-dim') add('config', 'uac', 'User Account Control', 'pass', 'On. It asks without dimming the screen');
  else if (uac === 'off') add('config', 'uac', 'User Account Control', 'fail', 'Switched off', 'Switch User Account Control back on (search for "UAC" in the Start menu).');
  else if (uac === 'never-asks') add('config', 'uac', 'User Account Control', 'fail', 'On, but administrators are never asked before changes are made', UAC_FIX);
  else if (uac === 'on-unknown') add('config', 'uac', 'User Account Control', 'unchecked', 'On; how often it asks could not be read', 'Scan again with this version of TM Toolset, or check the slider (search for "UAC" in the Start menu).');
  else add('config', 'uac', 'User Account Control', 'unchecked', 'Could not be read');

  if (net.smb1 === false) add('config', 'smb1', 'Old file sharing (SMB 1)', 'pass', 'Off');
  else if (net.smb1 === true) add('config', 'smb1', 'Old file sharing (SMB 1)', 'fail', 'Still switched on', 'Switch SMB 1 off unless a very old NAS or printer needs it.');
  else add('config', 'smb1', 'Old file sharing (SMB 1)', 'unchecked', 'Could not be read');

  // ---- Security updates ----
  // rules.windowsSupport holds the dates. A build or an edition it does not know
  // is "not checked", never the dates of the nearest release. Windows 10 22H2
  // only gets updates when it is enrolled in Extended Security Updates, which a
  // scan cannot see, so that row cannot pass or fail.
  const sup = rules.windowsSupport(sys, now);
  const day = (ymd) => ukDate(Date.parse(ymd + 'T00:00:00Z'));
  const osName = clean(sys.caption, 40).replace(/^Microsoft\s+/i, '') || 'Windows';
  // An explicit date from the caller still wins (older callers passed one).
  const supportEnd = o.supportEnd ? Date.parse(o.supportEnd) : NaN;
  if (Number.isFinite(supportEnd)) {
    if (supportEnd > now) add('updates', 'supported', 'Windows still supported', 'pass', `${osName}${sys.displayVersion ? ' ' + clean(sys.displayVersion, 8) : ''}, supported until ${ukDate(supportEnd)}`);
    else add('updates', 'supported', 'Windows still supported', 'fail', `Support for this version ended on ${ukDate(supportEnd)}`, 'Install the latest Windows feature update, or upgrade or replace the PC.');
  } else if (sup.kind === 'server' || sup.kind === 'ltsc') {
    // Server and long-term servicing editions keep their own, longer dates.
    add('updates', 'supported', 'Windows still supported', 'unchecked', `${osName}. This edition has its own support dates`, 'Check Microsoft\'s support dates for this exact edition.');
  } else if (sup.kind === 'old') {
    add('updates', 'supported', 'Windows still supported', 'fail', `${osName}. Support ended years ago`, 'Replace the PC, or do a clean install of a supported Windows if the hardware is good enough.');
  } else if (sup.kind === 'win10' && sup.status === 'esu-only' && sup.esu === 'org') {
    // Enterprise and Education: only an organisation can buy the updates.
    add('updates', 'supported', 'Windows still supported', 'unchecked',
      `${osName}. Free security updates ended on ${day(sup.end)}. This edition only still gets them if an organisation has bought Extended Security Updates for it (until ${day(rules.WIN10_ESU_ORG_END)} at the latest), which this check cannot see`,
      'Ask whoever manages this PC whether Extended Security Updates have been bought for it. Upgrade to Windows 11 if the PC is eligible, or plan a replacement.');
  } else if (sup.kind === 'win10' && sup.status === 'esu-only') {
    add('updates', 'supported', 'Windows still supported', 'unchecked',
      `${osName}. Free security updates ended on ${day(sup.end)}. It still gets them until ${day(sup.esuUntil)} only if it is enrolled in Extended Security Updates, which this check cannot see`,
      'Look in Settings, Update & Security, Windows Update to see whether this PC is enrolled. Upgrade to Windows 11 if the PC is eligible, or plan a replacement.');
  } else if (sup.kind === 'win10') {
    add('updates', 'supported', 'Windows still supported', 'fail',
      sup.build === rules.WIN10_ESU_BUILD
        ? `${osName}. Support ended on ${day(sup.end)}, and Extended Security Updates ${sup.edition === 'long' ? 'for organisations' : 'for home users'} ended on ${day(sup.edition === 'long' ? rules.WIN10_ESU_ORG_END : rules.WIN10_ESU_END)}`
        : sup.end
          ? `${osName}. This version stopped getting security updates on ${day(sup.end)}`
          : `${osName}. This version stopped getting security updates before ${day(rules.WIN10_END)}`,
      'Upgrade to Windows 11 if the PC is eligible, or replace it.');
  } else if ((sup.kind === 'win11' || sup.kind === 'win10') && sup.status === 'supported') {
    add('updates', 'supported', 'Windows still supported', 'pass', `${osName}${sys.displayVersion ? ' ' + clean(sys.displayVersion, 8) : ''}, supported until ${day(sup.end)}`);
  } else if (sup.kind === 'win11' && sup.status === 'ended') {
    add('updates', 'supported', 'Windows still supported', 'fail', `Support for this version ended on ${day(sup.end)}`, 'Install the latest Windows feature update, or upgrade or replace the PC.');
  } else if (sup.kind === 'win11' && sup.why === 'edition') {
    add('updates', 'supported', 'Windows still supported', 'unchecked', 'Support dates not known for this edition of Windows 11', 'Check Microsoft\'s support dates for this exact edition.');
  } else if (sup.kind === 'win11') {
    add('updates', 'supported', 'Windows still supported', 'unchecked', 'Support dates not known for this build of Windows 11', clean(o.unknownFix, 200) || 'This Windows release may be newer than this version of TM Toolset knows. Check its support dates on Microsoft\'s website.');
  } else add('updates', 'supported', 'Windows still supported', 'unchecked', 'The Windows version could not be read', 'Check Settings, System, About, then Microsoft\'s support dates.');

  const hot = d.lastHotfix ? Date.parse(d.lastHotfix) : NaN;
  if (Number.isFinite(hot) && hot <= now + DAY) {
    const age = Math.max(0, Math.floor((now - hot) / DAY));
    if (age <= UPDATE_MAX_DAYS) add('updates', 'recent', 'Updates installed recently', 'pass', `Last update installed ${daysWord(age)}`);
    else add('updates', 'recent', 'Updates installed recently', 'fail', `Last update installed ${age} days ago`, 'Run Windows Update until it says the PC is up to date.');
  } else add('updates', 'recent', 'Updates installed recently', 'unchecked', 'Could not be read', 'Check Settings, Windows Update, Update history.');

  if (d.pendingReboot === false) add('updates', 'reboot', 'No restart waiting', 'pass', 'Nothing waiting');
  else if (d.pendingReboot === true) add('updates', 'reboot', 'No restart waiting', 'fail', 'A restart is waiting, so updates are not finished', 'Restart the PC, then check Windows Update again.');
  else add('updates', 'reboot', 'No restart waiting', 'unchecked', 'Could not be read');

  // ---- Malware protection ----
  // rules.antivirusState: a Defender that did not answer is never read as "on".
  // With the list of products read and none running it is a fail; with nothing
  // read at all it is "not checked".
  const av = rules.antivirusState(d);
  const avName = clean(av.name, 40);
  if (av.state === 'on') add('malware', 'antivirus', 'Antivirus running', 'pass', `${avName || 'Antivirus'}, real-time protection on`);
  else if (av.state === 'off') add('malware', 'antivirus', 'Antivirus running', 'fail', av.why === 'no-answer' ? 'Microsoft Defender did not answer and no other antivirus is running' : 'No antivirus is protecting this PC in real time', 'Switch Microsoft Defender back on, or install and activate the antivirus the client pays for.');
  else if (av.why === 'off-unread') add('malware', 'antivirus', 'Antivirus running', 'unchecked', 'Microsoft Defender is off, and whether another antivirus is running could not be read', 'Check Windows Security, Virus and threat protection.');
  else add('malware', 'antivirus', 'Antivirus running', 'unchecked', 'Could not be read', 'Check Windows Security, Virus and threat protection.');

  if (av.others.length) {
    if (av.othersStale) add('malware', 'definitions', 'Antivirus up to date', 'fail', `${avName} reports it is out of date`, 'Open the antivirus and update it.');
    else add('malware', 'definitions', 'Antivirus up to date', 'pass', `${avName} reports it is up to date`);
  } else if (av.defenderOn) {
    const age = num(sec.defenderSigAgeDays);
    if (age === null || age < 0 || age > 3650) add('malware', 'definitions', 'Antivirus up to date', 'unchecked', 'Could not be read');
    else if (age <= SIG_MAX_DAYS) add('malware', 'definitions', 'Antivirus up to date', 'pass', `Updated ${daysWord(Math.floor(age))}`);
    else add('malware', 'definitions', 'Antivirus up to date', 'fail', `Last updated ${Math.floor(age)} days ago`, 'Open Windows Security and check for protection updates.');
    const dex = obj(d.defenderExclusions);
    if (dex.tamperOff === false) add('malware', 'tamper', 'Tamper Protection', 'pass', 'On');
    else if (dex.tamperOff === true) add('malware', 'tamper', 'Tamper Protection', 'fail', 'Switched off', 'Switch it on in Windows Security, Virus and threat protection settings.');
    else add('malware', 'tamper', 'Tamper Protection', 'unchecked', 'Could not be read');
  }

  // ---- User access: cannot be seen from a scan of the PC ----
  add('access', 'access', 'User accounts, sign-in codes and the router', 'unchecked', 'Cannot be checked from this PC',
    'Check by hand: everyday accounts are not administrators, old accounts are removed, email and cloud sign-ins use a second step, and the router has its own password.');

  // ---- Extra ----
  // "Could not be read" is never "not encrypted" (rules.bitlockerState).
  const bl = rules.bitlockerState(d).state;
  const BL_FIX = 'Switch on BitLocker or Device encryption, and keep the recovery key somewhere safe first. Most important on laptops.';
  if (bl === 'on') add('extra', 'encryption', 'Drive encryption', 'pass', 'BitLocker is on for the Windows drive');
  else if (bl === 'suspended') add('extra', 'encryption', 'Drive encryption', 'fail', 'The Windows drive is encrypted, but protection is switched off', 'Switch BitLocker protection back on (resume it), and keep the recovery key somewhere safe.');
  else if (bl === 'none') add('extra', 'encryption', 'Drive encryption', 'fail', 'The Windows drive is not encrypted', BL_FIX);
  else if (bl === 'off') add('extra', 'encryption', 'Drive encryption', 'fail', 'BitLocker protection is off for the Windows drive', BL_FIX);
  else if (bl === 'changing') add('extra', 'encryption', 'Drive encryption', 'unchecked', 'BitLocker is still encrypting or decrypting the drive', 'Let it finish, then scan again.');
  else add('extra', 'encryption', 'Drive encryption', 'unchecked', 'Could not be read');

  const core = rows.filter((r) => r.group !== 'extra' && r.group !== 'access');
  const passed = core.filter((r) => r.state === 'pass').length;
  const failed = core.filter((r) => r.state === 'fail').length;
  const unchecked = core.filter((r) => r.state === 'unchecked').length;
  const title = `${passed} of ${core.length} checks passed`;
  const summary = failed
    ? `${failed} to put right${unchecked ? `, ${unchecked} could not be read` : ''}.`
    : unchecked ? `Nothing failed, but ${unchecked} could not be read.` : 'Every setting that can be read from this PC is in order.';
  return {
    title, summary, passed, failed, unchecked, total: core.length,
    device: clean(`${str(sys.manufacturer)} ${str(sys.model)}`, 60),
    checkedOn: ukDate(now),
    groups: GROUPS.map((g) => ({ id: g.id, title: g.title, rows: rows.filter((r) => r.group === g.id) })).filter((g) => g.rows.length),
    rows,
    disclaimer: DISCLAIMER,
  };
}

const WORD = { pass: 'Pass', fail: 'Fail', unchecked: 'Not checked' };

// Plain text for a ticket note or the body of a handout. Settings only.
function noteText(result) {
  const r = result && Array.isArray(result.groups) ? result : evaluate({});
  const lines = [`Security check${r.device ? ' for ' + r.device : ''}, ${r.checkedOn}: ${r.title}. ${r.summary}`, ''];
  for (const g of r.groups) {
    lines.push(g.title);
    for (const x of g.rows) lines.push(`- ${x.label}: ${WORD[x.state] || x.state}${x.found ? ' (' + x.found + ')' : ''}${x.fix ? '. ' + x.fix : ''}`);
    lines.push('');
  }
  lines.push(r.disclaimer);
  return lines.join('\n');
}

module.exports = { evaluate, noteText, GROUPS, DISCLAIMER, UPDATE_MAX_DAYS };
