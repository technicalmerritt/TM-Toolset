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

const DISCLAIMER = 'This is a check of the settings on this one PC. It is not a Cyber Essentials certificate.';
const UPDATE_MAX_DAYS = 40; // one monthly release plus the 14 days Cyber Essentials allows
const SIG_MAX_DAYS = 7;
const WIN10_END = Date.UTC(2025, 9, 14);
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
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const sys = obj(d.system);
  const sec = obj(d.security);
  const net = obj(d.net);
  const rows = [];
  const add = (group, key, label, state, found, fix) => rows.push({ group, key, label, state, found: found || '', fix: state === 'pass' ? '' : (fix || '') });

  // ---- Firewall ----
  // PowerShell sends a one-item list as a bare string.
  const fwOff = typeof sec.firewallDisabled === 'string' && sec.firewallDisabled.trim() ? [sec.firewallDisabled] : sec.firewallDisabled;
  if (Array.isArray(fwOff)) {
    const off = fwOff.map((x) => clean(x, 12)).filter((x) => /^(Domain|Private|Public)$/i.test(x));
    if (!fwOff.length) add('firewall', 'firewall', 'Windows Firewall', 'pass', 'On for every network type');
    else add('firewall', 'firewall', 'Windows Firewall', 'fail', `Off for: ${off.length ? off.join(', ') : 'at least one network type'}`, 'Switch it back on in Windows Security, unless another firewall product has taken over.');
  } else add('firewall', 'firewall', 'Windows Firewall', 'unchecked', 'Could not be read', 'Check Windows Security, Firewall and network protection.');

  // ---- Secure settings ----
  const uac = num(sec.uac);
  if (uac === 1) add('config', 'uac', 'User Account Control', 'pass', 'On');
  else if (uac === 0) add('config', 'uac', 'User Account Control', 'fail', 'Switched off', 'Switch User Account Control back on (search for "UAC" in the Start menu).');
  else add('config', 'uac', 'User Account Control', 'unchecked', 'Could not be read');

  if (net.smb1 === false) add('config', 'smb1', 'Old file sharing (SMB 1)', 'pass', 'Off');
  else if (net.smb1 === true) add('config', 'smb1', 'Old file sharing (SMB 1)', 'fail', 'Still switched on', 'Switch SMB 1 off unless a very old NAS or printer needs it.');
  else add('config', 'smb1', 'Old file sharing (SMB 1)', 'unchecked', 'Could not be read');

  // ---- Security updates ----
  const build = num(sys.buildNumber);
  const supportEnd = o.supportEnd ? Date.parse(o.supportEnd) : NaN;
  const osName = clean(sys.caption, 40).replace(/^Microsoft\s+/i, '') || 'Windows';
  if (Number.isFinite(supportEnd)) {
    if (supportEnd > now) add('updates', 'supported', 'Windows still supported', 'pass', `${osName}${sys.displayVersion ? ' ' + clean(sys.displayVersion, 8) : ''}, supported until ${ukDate(supportEnd)}`);
    else add('updates', 'supported', 'Windows still supported', 'fail', `Support for this version ended on ${ukDate(supportEnd)}`, 'Install the latest Windows feature update, or upgrade or replace the PC.');
  } else if (/server|LTS[CB]/i.test(str(sys.caption))) {
    // Server and long-term servicing editions keep their own, longer dates.
    add('updates', 'supported', 'Windows still supported', 'unchecked', `${osName}. This edition has its own support dates`, 'Check Microsoft\'s support dates for this exact edition.');
  } else if (build !== null && build > 0 && build < 10240) {
    add('updates', 'supported', 'Windows still supported', 'fail', `${osName}. Support ended years ago`, 'Replace the PC, or do a clean install of a supported Windows if the hardware is good enough.');
  } else if (build !== null && build > 0 && build < 22000) {
    add('updates', 'supported', 'Windows still supported', 'fail', `${osName}. Support ended on ${ukDate(WIN10_END)}`, 'Upgrade to Windows 11 if the PC is eligible, replace it, or confirm it is enrolled in Extended Security Updates.');
  } else add('updates', 'supported', 'Windows still supported', 'unchecked', 'Support dates not known yet', clean(o.unknownFix, 200) || 'Open the Boot drive tab once while online, then scan again.');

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
  // SecurityCenter2 productState: 0x1000 = real-time protection on, 0x10 = definitions out of date.
  const avs = (Array.isArray(sec.avProducts) ? sec.avProducts : (sec.avProducts ? [sec.avProducts] : []))
    .filter((a) => a && typeof a === 'object' && str(a.name));
  const active = avs.filter((a) => ((num(a.state) || 0) & 0x1000) !== 0);
  const isDefender = (a) => /defender/i.test(str(a.name));
  const third = active.filter((a) => !isDefender(a));
  const defenderOn = sec.defenderRTP === true || active.some(isDefender);
  let avName = '';
  if (third.length) avName = clean(third[0].name, 40);
  else if (defenderOn) avName = 'Microsoft Defender';

  if (avName) add('malware', 'antivirus', 'Antivirus running', 'pass', `${avName}, real-time protection on`);
  else if (sec.defenderRTP === false || (avs.length && !active.length)) add('malware', 'antivirus', 'Antivirus running', 'fail', 'No antivirus is protecting this PC in real time', 'Switch Microsoft Defender back on, or install and activate the antivirus the client pays for.');
  else add('malware', 'antivirus', 'Antivirus running', 'unchecked', 'Could not be read', 'Check Windows Security, Virus and threat protection.');

  if (third.length) {
    const stale = ((num(third[0].state) || 0) & 0x10) !== 0;
    if (stale) add('malware', 'definitions', 'Antivirus up to date', 'fail', `${avName} reports it is out of date`, 'Open the antivirus and update it.');
    else add('malware', 'definitions', 'Antivirus up to date', 'pass', `${avName} reports it is up to date`);
  } else if (defenderOn) {
    const age = num(sec.defenderSigAgeDays);
    if (age === null || age < 0 || age > 3650) add('malware', 'definitions', 'Antivirus up to date', 'unchecked', 'Could not be read');
    else if (age < SIG_MAX_DAYS) add('malware', 'definitions', 'Antivirus up to date', 'pass', `Updated ${daysWord(Math.floor(age))}`);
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
  const bl = obj(d.bitlocker);
  const prot = str(bl.protection);
  if (/^(on|1)$/i.test(prot)) add('extra', 'encryption', 'Drive encryption', 'pass', 'BitLocker is on for the Windows drive');
  else if (/^(off|0)$/i.test(prot)) add('extra', 'encryption', 'Drive encryption', 'fail', 'The Windows drive is not encrypted', 'Switch on BitLocker or Device encryption, and keep the recovery key somewhere safe first. Most important on laptops.');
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
