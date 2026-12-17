'use strict';

// Start-up drivers check (Drivers tab > Scan & Fix). Runs startup.ps1 on this
// PC, which only reads, and turns its answer into the card's sentences. Advice
// only: nothing is switched off and nothing is changed.
//
// Main never trusts the script's text: every field is rebuilt from fixed lists,
// names are checked against a pattern, the advice is worked out again here from
// the facts, and the page gets plain sentences it shows with textContent.
// Driver, device and product names go to the page only: never to the log and
// never to the ticket note (counts only). ps-runner's error text is never used,
// because its "Could not read data ... near:" part quotes the script's output.

const path = require('path');

const TIMEOUT_MS = 240000;
const MAX_ITEMS = 40;
const FILE_OK = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const STATES = ['fails', 'blocked', 'missing', 'unread'];
const REASONS = { fails: ['unsigned', 'changed', 'untrusted'], blocked: ['policy', 'revoked', 'unsigned'], missing: [''], unread: [''] };
const USED = ['device', 'filter', 'none', 'unknown'];
const SAFE = ['none', 'minimal', 'network', 'unknown'];
const ENFORCE = ['not-detected', 'off', 'testsign', 'unknown'];
const LIMITED = ['sign', 'events', 'devices'];

// Device class -> the word in "Belongs to: {device} ({word})" and in the
// reinstall advice. The sample draws a graphics card as "(display)" in the
// first and "the graphics driver" in the second, so the two can differ.
const CLASS_WORDS = {
  display: ['display', 'graphics'], media: ['sound', 'sound'], net: ['network', 'network'], bluetooth: ['Bluetooth', 'Bluetooth'],
  usb: ['USB', 'USB'], image: ['camera', 'camera'], camera: ['camera', 'camera'], keyboard: ['keyboard', 'keyboard'],
  mouse: ['mouse or touchpad', 'mouse or touchpad'], hidclass: ['input', 'input'], biometric: ['fingerprint or face sign-in', 'fingerprint or face sign-in'],
  printer: ['printer', 'printer'], scsiadapter: ['storage', 'storage'], hdc: ['storage', 'storage'], system: ['system', 'system'],
};

const MESSAGES = {
  busy: 'The start-up drivers check is already running.',
  'not-admin': 'TM Toolset is not running as administrator, so it can\'t check drivers. Close it and start it again, choosing Yes when Windows asks.',
  'catalog-unavailable': 'Windows\' signature records could not be read on this start (this can happen in Safe Mode), so the check can\'t say which drivers fail. Start Windows normally, or with driver signature enforcement disabled, then check again.',
  'no-drivers': 'No start-up drivers were found, which is not normal. Nothing was changed.',
  timeout: 'The start-up drivers check took too long and was stopped. Nothing was changed. Try again.',
  'script-error': 'The start-up drivers check stopped unexpectedly. Nothing was changed. Try again.',
};
const REFUSALS = ['not-admin', 'catalog-unavailable', 'no-drivers', 'timeout', 'script-error'];

const TEXT = {
  intro: 'Drivers that load when Windows starts. This checks which ones fail Windows\' signature check or were blocked. It only reads.',
  running: 'Checking the start-up drivers…',
  foot: 'Advice only. This version does not switch any driver off.',
  lead: 'A driver that fails here is a lead. It does not prove Windows refused to load it.',
  closing: 'Nothing was changed on the PC.',
};

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clampInt = (v, lo, hi) => { const n = Number(v); if (!Number.isFinite(n)) return lo; return Math.min(hi, Math.max(lo, Math.round(n))); };
const isoOrEmpty = (v) => (ISO_UTC.test(String(v == null ? '' : v)) && !Number.isNaN(Date.parse(String(v))) ? String(v) : '');
// Printable ASCII, accents taken off letters first; control and direction
// marks and anything else outside ASCII dropped; at most max characters.
const plain = (v, max) => {
  let t = String(v == null ? '' : v);
  try { t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch { /* keep */ }
  t = t.replace(/[\x00-\x1F\x7F]/g, ' ').replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > max) t = t.slice(0, max).trim();
  return t;
};
const plural = (n, one, many) => (n === 1 ? one : many);

// "9 Dec" or "9 Dec 2025" (this PC's local time), from an ISO UTC time.
function dayText(iso, now) {
  if (!isoOrEmpty(iso)) return '';
  const d = new Date(iso); const n = new Date(typeof now === 'number' ? now : Date.now());
  return d.getDate() + ' ' + MON[d.getMonth()] + (d.getFullYear() !== n.getFullYear() ? ' ' + d.getFullYear() : '');
}

// Progress ids from the script -> words (never the script's own text).
function progressText(step) {
  const s = String(step || '').trim();
  if (s === 'list') return 'Listing the start-up drivers';
  if (s === 'events') return 'Reading the blocked-driver log';
  if (s === 'devices') return 'Working out what each driver belongs to';
  const m = /^sign (\d{1,4}) (\d{1,4})$/.exec(s);
  if (m) return 'Checking signatures (' + Number(m[1]) + ' of ' + Number(m[2]) + ')';
  return '';
}

// The advice rules (plan 3.4), worked out again from the cleaned facts.
function adviceFor(it, safeMode) {
  if (safeMode !== 'none') return 'none';
  if (!['fails', 'blocked', 'missing'].includes(it.state)) return 'none';
  if (it.windows) return 'windows';
  if ((it.state === 'fails' || it.state === 'blocked') && it.used === 'device' && it.present) return 'reinstall';
  if (['filter', 'none', 'unknown'].includes(it.used) && it.belongsTo) return 'program';
  return 'none';
}

// One item from the script, rebuilt from the whitelists.
function cleanItem(raw, safeMode) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const file = typeof x.file === 'string' && FILE_OK.test(x.file) && !x.file.includes('..') ? x.file : '';
  let state = STATES.includes(String(x.state)) ? String(x.state) : 'unread';
  let reason = String(x.reason == null ? '' : x.reason);
  if (!REASONS[state].includes(reason)) { state = 'unread'; reason = ''; }
  let when = state === 'blocked' ? isoOrEmpty(x.when) : '';
  const unread = state === 'unread';
  const used = unread ? 'unknown' : (USED.includes(String(x.used)) ? String(x.used) : 'unknown');
  const cls = !unread && used === 'device' && Object.prototype.hasOwnProperty.call(CLASS_WORDS, String(x.cls)) ? String(x.cls) : '';
  const it = {
    file, state, reason, when,
    belongsTo: unread ? '' : plain(x.belongsTo, 60),
    cls, used,
    present: !unread && x.present === true,
    windows: !unread && x.windows === true,
  };
  it.advice = adviceFor(it, safeMode);
  return it;
}

function joinList(parts) {
  if (parts.length <= 1) return parts.join('');
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

// The sentences for one item (plan 5.3).
function itemText(it, now) {
  const meta = [];
  if (it.used === 'device' && it.belongsTo && it.cls) meta.push('Belongs to: ' + it.belongsTo + ' (' + CLASS_WORDS[it.cls][0] + ').');
  else if (it.belongsTo) meta.push('Belongs to: ' + it.belongsTo + '.');
  else if (it.state !== 'unread') meta.push('Belongs to: not known.');
  if (it.used === 'none') meta.push('Not the main driver for any device.');
  else if (it.used === 'filter') meta.push('Sits between Windows and a device (a filter driver).');
  if (it.state === 'fails') {
    meta.push('Fails Windows\' signature check.');
    meta.push({ unsigned: 'It has no signature.', changed: 'The file has changed since it was signed.', untrusted: 'Its signature is not trusted on this PC.' }[it.reason]);
  } else if (it.state === 'blocked') {
    const day = dayText(it.when, now);
    meta.push(day ? 'Windows blocked it on ' + day + '.' : 'Windows blocked it in the last 14 days.');
  } else if (it.state === 'missing') meta.push('The driver file is missing.');
  else meta.push('Could not be checked.');
  let advice = '';
  if (it.advice === 'reinstall') advice = it.cls ? 'Advice: reinstall the ' + CLASS_WORDS[it.cls][1] + ' driver from the maker.' : 'Advice: reinstall this device\'s driver from the maker.';
  else if (it.advice === 'program') advice = 'Advice: update or uninstall the program it belongs to. Don\'t remove the driver by hand.';
  else if (it.advice === 'windows') advice = 'Advice: this file is part of Windows. Run a Windows file repair (SFC and DISM).';
  const tag = { fails: 'Fails signature check', blocked: 'Blocked by Windows', missing: 'File missing', unread: 'Not checked' }[it.state];
  const kind = { fails: 'bad', blocked: 'fix', missing: 'bad', unread: 'plain' }[it.state];
  return { file: it.file || '(unnamed driver)', named: !!it.file, state: it.state, kind, tag, meta: meta.join(' '), advice };
}

// The script's answer -> what the page gets. Everything is rebuilt.
function publicStartup(raw, opts) {
  const now = opts && typeof opts.now === 'number' ? opts.now : Date.now();
  const r = raw && typeof raw === 'object' ? raw : {};
  const sess = r.session && typeof r.session === 'object' ? r.session : {};
  const safeMode = SAFE.includes(String(sess.safeMode)) ? String(sess.safeMode) : 'unknown';
  const enforcement = ENFORCE.includes(String(sess.enforcement)) ? String(sess.enforcement) : 'unknown';
  const limited = [...new Set((Array.isArray(r.limited) ? r.limited : []).map(String).filter((l) => LIMITED.includes(l)))];
  const total = clampInt(r.checked, 0, 999);
  let failing = clampInt(r.failing, 0, 999), blocked = clampInt(r.blocked, 0, 999), missing = clampInt(r.missing, 0, 999), unread = clampInt(r.unread, 0, 999);
  let passed = clampInt(r.passed, 0, 999);
  // Counts that do not add up are not shown as if they did: the ones that are
  // not accounted for are "not checked".
  if (failing + blocked + missing + unread + passed !== total) {
    const known = failing + blocked + missing + passed;
    if (known > total) { failing = 0; blocked = 0; missing = 0; passed = 0; unread = total; } else unread = total - known;
  }
  const items = (Array.isArray(r.items) ? r.items : []).slice(0, MAX_ITEMS).map((x) => cleanItem(x, safeMode));
  const needLook = failing + blocked + missing + unread;
  const checked = total - unread;
  const diskHint = r.diskHint === true || items.some((it) => it.reason === 'changed');
  // The blocked-driver log was not read in full: "none were blocked" cannot be said.
  const logRead = !limited.includes('events') && r.eventsUnread !== true;

  const tags = [];
  if (failing) tags.push({ text: failing === 1 ? '1 fails the signature check' : failing + ' fail the signature check', kind: 'bad' });
  if (blocked) tags.push({ text: blocked + ' blocked', kind: 'fix' });
  if (missing) tags.push({ text: missing + ' missing', kind: 'bad' });
  if (unread) tags.push({ text: unread + ' not checked', kind: 'plain' });
  tags.push({ text: checked + ' checked', kind: 'plain' });

  let note;
  if (needLook) {
    note = 'Drivers that load when Windows starts. ' + (needLook === 1 ? 'This 1 needs a look.' : 'These ' + needLook + ' need a look.') + ' The other ' + passed + ' passed.';
    if (needLook > items.length && items.length) note += ' The first ' + items.length + ' are listed.';
  } else if (!logRead) note = total === 1
    ? 'Drivers that load when Windows starts. The 1 driver found passed Windows\' signature check.'
    : 'Drivers that load when Windows starts. All ' + total + ' passed Windows\' signature check.';
  else note = total === 1
    ? 'Drivers that load when Windows starts. The 1 driver found passed Windows\' signature check and was not blocked.'
    : 'Drivers that load when Windows starts. All ' + total + ' passed Windows\' signature check and none were blocked.';

  const banners = [];
  if (safeMode === 'minimal' || safeMode === 'network') banners.push('Windows was started in Safe Mode, so this check can\'t tell which drivers Windows would block on a normal start. Findings are shown without advice.');
  else if (safeMode === 'unknown') banners.push('This check could not tell whether Windows was started in Safe Mode, so findings are shown without advice.');
  if (enforcement === 'off') banners.push('Driver signature enforcement is switched off for this start, so Windows is loading drivers it would normally refuse. A driver that fails here is the one to look at.');
  else if (enforcement === 'testsign') banners.push('Windows is in test-signing mode, which lets test-signed drivers load. That is unusual on a customer\'s PC.');
  if (diskHint) banners.push('A driver file that has changed can also mean a failing disk. Check the drive\'s health on the Drives tab first.');
  if (r.eventsUnread === true && !limited.includes('events')) banners.push('Could not read the blocked-driver log, so a driver Windows blocked may not be listed.');
  if (limited.length) banners.push('Part of the check took too long and was skipped: ' + joinList(limited.map((l) => ({ sign: 'signatures', events: 'the blocked-driver log', devices: 'what each driver belongs to' }[l]))) + '.');

  // The ticket note: counts and findings only, never a name.
  const parts = [];
  parts.push(failing === 1 ? '1 fails Windows\' signature check' : failing + ' fail Windows\' signature check');
  if (logRead || blocked) parts.push(blocked === 1 ? '1 was blocked by Windows in the last 14 days' : blocked + ' were blocked by Windows in the last 14 days');
  parts.push(missing === 1 ? '1 has a missing file' : missing + ' have a missing file');
  let summary = 'Checked the ' + total + ' ' + plural(total, 'driver that loads', 'drivers that load') + ' when Windows starts on this PC. ' + parts.join(', ') + '.';
  if (unread) summary += ' ' + unread + ' could not be checked.';
  if (!logRead) summary += ' The blocked-driver log could not be read in full.';
  summary += ' The other ' + passed + ' passed.';
  const how = [];
  if (safeMode === 'minimal' || safeMode === 'network') how.push('in Safe Mode');
  if (enforcement === 'off') how.push('with driver signature enforcement off');
  let session = how.length ? 'Windows was started ' + how.join(', ') + ' for this check.' : '';
  if (enforcement === 'testsign') session = (session ? session + ' ' : '') + 'Windows was in test-signing mode.';

  return {
    session: { safeMode, enforcement },
    counts: { total, checked, failing, blocked, missing, unread, passed, needLook },
    tags, note,
    rows: items.map((it) => itemText(it, now)),
    banners, lead: TEXT.lead, foot: TEXT.foot,
    noteLines: { summary, session, closing: TEXT.closing },
    _log: 'checked=' + total + ' failing=' + failing + ' blocked=' + blocked + ' missing=' + missing + ' unread=' + unread
      + ' safe=' + safeMode + ' enforce=' + enforcement + ' limited=' + limited.length + ' log=' + (logRead ? 'read' : 'unread') + ' ms=' + clampInt(r.ms, 0, 9999999),
  };
}

// What went wrong, as a code, from ps-runner's error (never its text).
function failureCode(err) {
  const m = String((err && err.message) || '');
  if (/^Timed out after/.test(m)) return 'timeout';
  if (/^Could not read data/.test(m) || /^No data returned/.test(m)) return 'bad-output';
  return 'script-error';
}

function register(ipcMain, deps) {
  const d = deps || {};
  const log = typeof d.tmLog === 'function' ? d.tmLog : () => {};
  const scriptPath = d.scriptPath || path.join(__dirname, 'startup.ps1');
  let running = false;
  ipcMain.handle('drivers:startupCheck', async () => {
    if (running) return { ok: false, error: MESSAGES.busy };
    running = true;
    try {
      let raw;
      try {
        raw = await d.runPowerShellScript({
          scriptPath, timeoutMs: TIMEOUT_MS,
          onProgress: (s) => { const w = progressText(s); if (w && typeof d.progress === 'function') { try { d.progress('STARTUP|' + w); } catch { /* ignore */ } } },
        });
      } catch (err) {
        const code = failureCode(err);
        log('drivers', 'startup-check', 'failed', 'code ' + code);
        return { ok: false, error: code === 'timeout' ? MESSAGES.timeout : MESSAGES['script-error'] };
      }
      if (!raw || typeof raw !== 'object') { log('drivers', 'startup-check', 'failed', 'code bad-output'); return { ok: false, error: MESSAGES['script-error'] }; }
      if (raw.ok !== true) {
        const code = REFUSALS.includes(String(raw.code)) ? String(raw.code) : 'script-error';
        log('drivers', 'startup-check', 'failed', 'code ' + code);
        return { ok: false, error: MESSAGES[code] };
      }
      const pub = publicStartup(raw, { now: typeof d.now === 'function' ? d.now() : Date.now() });
      if (pub.counts.total < 1) { log('drivers', 'startup-check', 'failed', 'code no-drivers'); return { ok: false, error: MESSAGES['no-drivers'] }; }
      const line = pub._log; delete pub._log;
      log('drivers', 'startup-check', 'ok', line);
      return { ok: true, data: pub };
    } finally { running = false; }
  });
  return { isRunning: () => running };
}

module.exports = { register, publicStartup, progressText, failureCode, adviceFor, cleanItem, dayText, MESSAGES, TEXT, CLASS_WORDS, TIMEOUT_MS };
