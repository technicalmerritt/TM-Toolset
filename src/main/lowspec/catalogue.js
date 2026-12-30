'use strict';
// Low-spec PC: the list of changes, and the words for every row.
//
// Pure: what lowspec.ps1 -Mode list read on this PC goes in; the rows the
// screen draws come out, plus a private map from each row's id to what
// lowspec.ps1 is asked to change. The page only ever sends ids back.
//
// WHERE a setting lives is not in this file: lowspec.ps1 holds the registry
// places. This file holds the ids, the words and the rules for offering a row.
//
// Rules (the owner-approved Notes):
//   - Only rows that are on now are offered. One already off is not listed
//     as a change.
//   - Ticked for you: low risk, nothing the customer relies on. Anything the
//     customer might rely on starts unticked ("Check first").
//   - Left switched on, never offered: security, sound, touchpad, hotkeys,
//     graphics and update helpers. Windows' own parts too.
//   - Edge and Chrome only when they were seen running with no window open.
//   - OneDrive only when Desktop, Documents and Pictures are not kept in it.
//   - Copilot, Teams and Phone Link only where installed and set to start.
//   - On Windows 10, "Widgets" is "News and interests".
//   - On a PC managed by a workplace, changes for all users are not offered.

const crypto = require('node:crypto');
const X = require('./text');

const SID = /^S-1-(5-21|12-1)(-[0-9]{1,10}){3,6}$/;
const PLACES = { mrun: 'machine', mrun32: 'machine', mfolder: 'machine', urun: 'user', ufolder: 'user' };
const APPS = ['copilot', 'teams', 'teams-old', 'phonelink'];
const FIXED = ['widgets', 'feeds', 'edge-bg', 'chrome-bg', 'effects'];
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Anything that protects the PC is never offered: the makers by name, and any
// entry that calls itself antivirus, security or a firewall.
const SECURITY = /(defender|securityhealth|security health|windows security|malwarebytes|bitdefender|kaspersky|\beset\b|sophos|norton|symantec|mcafee|avast|\bavg\b|webroot|trend ?micro|sentinel|crowdstrike|huntress|emsisoft|f-secure|panda|avira|\bg ?data\b|totalav|zonealarm|check ?point|comodo|\bk7|bullguard|vipre|wolf security|sure ?click|sure ?sense|anti-?virus|anti-?malware|anti-?spyware|security|firewall)/i;
const HARDWARE = /(realtek|rtk|waves|audio|sound|synaptics|\belan\b|alps|touchpad|smartaudio|nahimic|dolby|igfx|graphics|nvidia|radeon|\bamd\b|hotkey|bluetooth|fingerprint|thunderbolt|\bpen\b|wacom|display|keyboard|mouse|logitech|\blogi\b)/i;
const UPDATER = /(update|updater|autoupdate)/i;
const HIDE = /^(microsoftedgeautolaunch|desktop\.ini)/i;

// Programs TM Toolset knows. tick: ticked for you. Else it starts unticked.
const KNOWN = [
  { re: /spotify/i, name: 'Spotify', tick: true, loses: 'Nothing they will notice. Spotify opens when they click it.' },
  { re: /steam/i, name: 'Steam', tick: true, loses: 'Games update when Steam is opened, not before.' },
  { re: /epic ?games/i, name: 'Epic Games Launcher', tick: true, loses: 'Games update when the launcher is opened, not before.' },
  // "Origin" is matched on the program's own file name only: ORIGIN PC is a
  // computer maker, and its control centre is not the EA games launcher.
  { re: /(\bea ?app\b|eadesktop|electronic arts)/i, exe: /^(origin|eadesktop|ealauncher)\.exe$/i, name: 'EA app', tick: true, loses: 'Games update when the EA app is opened, not before.' },
  { re: /(ubisoft|uplay)/i, name: 'Ubisoft Connect', tick: true, loses: 'Games update when Ubisoft Connect is opened, not before.' },
  { re: /(gog ?galaxy)/i, name: 'GOG Galaxy', tick: true, loses: 'Games update when GOG Galaxy is opened, not before.' },
  { re: /battle\.net/i, name: 'Battle.net', tick: true, loses: 'Games update when Battle.net is opened, not before.' },
  { re: /itunes ?helper/i, name: 'iTunes helper', tick: true, loses: 'iTunes no longer opens by itself when a phone is plugged in.' },
  { re: /ccleaner/i, name: 'CCleaner', tick: true, loses: 'CCleaner no longer watches the PC in the background. It still works when opened.' },
  { re: /discord/i, name: 'Discord', tick: false, loses: 'Discord messages and calls will not come through until Discord is opened.', ask: 'Only if the customer does not rely on Discord for calls or messages. Ask first.' },
  { re: /skype/i, name: 'Skype', tick: false, loses: 'Skype calls and messages will not come through until Skype is opened.', ask: 'Only if the customer does not rely on Skype for calls or messages. Ask first.' },
  { re: /zoom/i, name: 'Zoom', tick: false, loses: 'Zoom does not start until they open it or click a meeting link.', ask: 'Only if the customer does not rely on Zoom being ready. Ask first.' },
  { re: /slack/i, name: 'Slack', tick: false, loses: 'Slack messages will not come through until Slack is opened.', ask: 'Only if the customer does not rely on Slack for messages. Ask first.' },
  { re: /whatsapp/i, name: 'WhatsApp', tick: false, loses: 'WhatsApp messages and calls will not come through on the PC until WhatsApp is opened.', ask: 'Only if the customer does not use WhatsApp on this PC. Ask first.' },
  { re: /(squirrel.*teams|teams)/i, name: 'Microsoft Teams', tick: false, loses: 'Incoming Teams calls and messages will not come through until Teams is opened.', ask: 'Only if the customer does not rely on Teams for calls or messages. Ask first.' },
  { re: /dropbox/i, name: 'Dropbox', tick: false, loses: 'Files stop syncing until Dropbox is opened.', ask: 'Only if the customer does not use Dropbox. Ask first.' },
  { re: /(google ?drive|googledrivefs)/i, name: 'Google Drive', tick: false, loses: 'Files stop syncing until Google Drive is opened.', ask: 'Only if the customer does not use Google Drive. Ask first.' },
  { re: /icloud/i, name: 'iCloud', tick: false, loses: 'Photos and files stop syncing until iCloud is opened.', ask: 'Only if the customer does not use iCloud on this PC. Ask first.' },
  { re: /(creative ?cloud|adobe)/i, name: 'Adobe Creative Cloud', tick: false, loses: 'Adobe files and fonts stop syncing until an Adobe app is opened.', ask: 'Only if the customer does not use Adobe apps for work. Ask first.' },
];

const APP_WORDS = {
  copilot: { name: 'Copilot', tick: true, loses: 'A moment\u2019s wait the first time they open Copilot.', ask: '' },
  teams: { name: 'Microsoft Teams', tick: false, loses: 'Incoming Teams calls and messages will not come through until Teams is opened.', ask: 'Only if the customer does not rely on Teams for calls or messages. Ask first.' },
  'teams-old': { name: 'Microsoft Teams (free)', tick: false, loses: 'Incoming Teams calls and messages will not come through until Teams is opened.', ask: 'Only if the customer does not rely on Teams for calls or messages. Ask first.' },
  phonelink: { name: 'Phone Link', tick: false, loses: 'Phone calls, texts and notifications on the PC, until they open Phone Link.', ask: 'Only if the customer does not use their phone through this PC. Ask first.' },
};

const LEFT_ALONE = Object.freeze([
  { tag: 'Left on', title: 'Page file', text: 'Memory plus the page file is all Windows has. Without it a small PC freezes or crashes when memory runs out.' },
  { tag: 'Left on', title: 'Windows Update', text: 'Security fixes matter more than what it uses. An unfinished update is a reason to wait, not to switch it off.' },
  { tag: 'Left on', title: 'Defender, firewall, SmartScreen, User Account Control, memory integrity', text: 'Protection is never traded for speed.' },
  { tag: 'Left alone', title: 'Long lists of Windows services', text: 'Most are not running until something needs them. Switching them off breaks printing, Bluetooth, the Store, sign-in or search. We expect the saving to be small; it has not been measured.' },
  { tag: 'Left on', title: 'Memory compression and SysMain (Windows\u2019 program pre-loader)', text: 'Compression is how a small PC copes. Without it Windows leans on the drive more.' },
  { tag: 'Left on', title: 'Windows Search', text: 'The Start menu and Outlook need it to find things.' },
]);
const LEFT_ALONE_LINE = 'Left alone, and why (6): the page file, Windows Update, Defender and the other protections, Windows services, memory compression, Windows Search.';

const scopeLabel = (scope) => (scope === 'machine' ? 'All users' : 'This user');

function stableId(place, name) {
  return 'su-' + crypto.createHash('sha256').update(place + '\u0000' + name, 'utf8').digest('hex').slice(0, 12);
}

// Is this start-up entry one to leave on, one TM Toolset knows, or unknown?
function classify(e) {
  const hay = [e.label, e.name, e.exe, e.company].join(' ');
  if (HIDE.test(e.name)) return { kind: 'hide' };
  if (SECURITY.test(hay)) return { kind: 'keep', why: 'security' };
  if (/onedrive/i.test(hay)) return { kind: 'onedrive' };
  // An update helper is never offered, whoever made it. (Judged by its name, not
  // its file: Discord and Teams start through a file called Update.exe.)
  if (UPDATER.test(e.label + ' ' + e.name)) return { kind: 'keep', why: 'update' };
  // Sound, touchpad, graphics and hotkey helpers come before the programs TM
  // Toolset knows: a helper is left on even if its name also holds a known word.
  if (HARDWARE.test(hay)) return { kind: 'keep', why: 'hardware' };
  for (const k of KNOWN) if (k.re.test(hay) || (k.exe && k.exe.test(e.exe || ''))) return { kind: 'known', known: k };
  if (UPDATER.test(hay)) return { kind: 'keep', why: 'update' };
  if (/microsoft/i.test(e.company)) return { kind: 'keep', why: 'windows' };
  return { kind: 'unknown' };
}

function cleanList(raw) {
  const r = X.isObj(raw) && raw.ok === true ? raw : null;
  if (!r) return null;
  const tri = (v) => (typeof v === 'boolean' ? v : null);
  const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : 0);
  const out = {
    sid: typeof r.sid === 'string' && SID.test(r.sid) ? r.sid : null,
    build: int(r.build, 999999),
    managed: { domain: null, entra: null, mdm: null },
    fixed: {}, apps: [], startup: [], browsers: {}, using: {},
    onedrive: { desktop: null, documents: null, pictures: null },
    restore: { on: null, freeGB: null },
    pendingRestart: tri(r.pendingRestart),
    people: Number.isInteger(r.people) && r.people >= 0 && r.people < 100 ? r.people : null,
    records: [],
    // What was READ of the undo folder (lowspec.ps1 Get-LsRecordStore). Anything
    // the script does not say stays 'unread': not known, never "not there".
    store: { folder: 'unread', unread: [], more: false },
  };
  if (X.isObj(r.managed)) for (const k of ['domain', 'entra', 'mdm']) out.managed[k] = tri(r.managed[k]);
  for (const f of Array.isArray(r.fixed) ? r.fixed : []) {
    if (X.isObj(f) && FIXED.includes(f.id)) out.fixed[f.id] = { state: ['on', 'off', 'mixed'].includes(f.state) ? f.state : 'unknown', other: f.other === true };
  }
  for (const a of (Array.isArray(r.apps) ? r.apps : []).slice(0, 32)) {
    if (X.isObj(a) && APPS.includes(a.app) && typeof a.task === 'string' && TASK.test(a.task) && Number.isInteger(a.state)) out.apps.push({ app: a.app, task: a.task, state: a.state });
  }
  for (const e of (Array.isArray(r.startup) ? r.startup : []).slice(0, 200)) {
    if (!X.isObj(e) || !PLACES[e.place] || typeof e.name !== 'string' || !e.name || e.name.length > 255 || /[\u0000-\u001f\\]/.test(e.name)) continue;
    out.startup.push({
      place: e.place, scope: PLACES[e.place], name: e.name,
      label: X.plain(e.label, 60) || X.plain(e.name.replace(/\.lnk$/i, ''), 60),
      exe: typeof e.exe === 'string' && /^[^\\/:*?"<>|\u0000-\u001f]{1,64}$/.test(e.exe) ? e.exe.toLowerCase() : '',
      company: X.plain(e.company, 60), on: e.on === true, known: e.known !== false,
      running: e.running === true, procs: int(e.procs, 10000), wsMB: int(e.wsMB, 1e7),
      // false: the script could not tell which program this starts, so it was not looked for.
      measured: e.measured !== false,
    });
  }
  for (const b of Array.isArray(r.browsers) ? r.browsers : []) {
    if (X.isObj(b) && typeof b.exe === 'string' && /^[a-z]{1,16}$/.test(b.exe)) out.browsers[b.exe] = { procs: int(b.procs, 10000), windows: int(b.windows, 10000), wsMB: int(b.wsMB, 1e7) };
  }
  for (const u of Array.isArray(r.using) ? r.using : []) {
    if (X.isObj(u) && typeof u.id === 'string' && /^[a-z0-9-]{1,40}$/.test(u.id)) out.using[u.id] = { procs: int(u.procs, 10000), mb: int(u.mb, 1e7) };
  }
  if (X.isObj(r.onedrive)) for (const k of ['desktop', 'documents', 'pictures']) out.onedrive[k] = tri(r.onedrive[k]);
  if (X.isObj(r.restore)) { out.restore.on = tri(r.restore.on); out.restore.freeGB = X.isNum(r.restore.freeGB) && r.restore.freeGB >= 0 ? r.restore.freeGB : null; }
  for (const rec of (Array.isArray(r.records) ? r.records : []).slice(0, 50)) {
    if (X.isObj(rec) && typeof rec.id === 'string' && /^ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/.test(rec.id) && Number.isInteger(rec.at) && ['open', 'back'].includes(rec.state)) {
      // done: how many of its rows the record notes as finished changes (an older script does not say: every row then).
      const rows = int(rec.rows, 64);
      out.records.push({ id: rec.id, at: rec.at * 1000, state: rec.state, rows, done: Number.isInteger(rec.done) && rec.done >= 0 && rec.done <= rows ? rec.done : rows });
    }
  }
  if (X.isObj(r.store) && Array.isArray(r.store.unread) && typeof r.store.more === 'boolean' && ['none', 'ok', 'unsafe', 'unread'].includes(r.store.folder)) {
    // More than fits here, or an entry that is not understood: the list is not whole, and is not treated as whole.
    let whole = r.store.unread.length <= 200;
    for (const u of r.store.unread.slice(0, 200)) {
      if (X.isObj(u) && typeof u.id === 'string' && /^ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/.test(u.id) && typeof u.why === 'string' && /^[a-z]{1,16}$/.test(u.why)) out.store.unread.push({ id: u.id, why: u.why });
      else whole = false;
    }
    // More records than the script hands over (50) is not a whole list either.
    if (!Array.isArray(r.records) || r.records.length !== out.records.length) whole = false;
    out.store.folder = r.store.folder;
    out.store.more = r.store.more === true || !whole;
  }
  return out;
}

function usingOf(procs, mb, measured) {
  if (measured === false) return { using: 'Not measured', usingSub: 'its program is not known' };
  if (!procs) return { using: 'Not running now', usingSub: '' };
  return { using: X.mbText(mb), usingSub: procs + ' ' + X.plural(procs, 'process', 'processes') };
}

// list: cleanList() of what the script read. ctx: { windows: 10|11|null, home, managed (bool),
//   seen: { edge: bool, chrome: bool } from the before reading, hasBefore: bool }
function buildCatalogue(list, ctx) {
  const c = ctx || {};
  const rows = [];
  const targets = new Map();
  const notOffered = [];
  const kept = [];
  let updaters = 0;
  const managed = c.managed === true || list.managed.domain === true || list.managed.entra === true || list.managed.mdm === true;
  const when = c.hasBefore ? 'in the before reading' : 'just now';
  const add = (row, target) => { rows.push(row); targets.set(row.id, target); };

  // ---- programs that start with Windows ----
  for (const e of list.startup) {
    if (!e.on) continue;
    const cls = classify(e);
    if (cls.kind === 'hide') continue;
    if (cls.kind === 'keep') { if (cls.why === 'update') updaters++; else if (!kept.includes(e.label)) kept.push(e.label); continue; }
    if (!e.known) continue;      // Windows holds something unexpected for it: left alone
    if (e.scope === 'machine' && managed) continue;
    if (e.scope === 'user' && !list.sid) continue;
    const id = stableId(e.place, e.name);
    if (targets.has(id)) continue;
    const base = Object.assign({ id, group: 'startup', scope: scopeLabel(e.scope), feelOnly: false }, usingOf(e.procs, e.wsMB, e.measured));
    if (cls.kind === 'onedrive') {
      const od = list.onedrive;
      if (od.desktop === false && od.documents === false && od.pictures === false) {
        add(Object.assign(base, {
          name: 'OneDrive', ticked: false,
          what: 'Offered because Desktop, Documents and Pictures on this PC are not kept in OneDrive.',
          loses: 'Files stop syncing until OneDrive is opened, and online-only files will not open until it is started.',
          check: 'Only if the customer does not use OneDrive. Ask first.',
        }), { kind: 'startup', id, place: e.place, name: e.name });
      } else if (od.desktop === null || od.documents === null || od.pictures === null) {
        notOffered.push('OneDrive: not offered. TM Toolset could not tell whether Desktop, Documents and Pictures are kept in OneDrive, so it is left on.');
      } else {
        notOffered.push('OneDrive: not offered. Desktop, Documents or Pictures on this PC are kept in OneDrive, so switching it off would stop the customer\u2019s files syncing.');
      }
      continue;
    }
    if (cls.kind === 'known') {
      add(Object.assign(base, {
        name: cls.known.name, ticked: cls.known.tick === true,
        what: 'Starts at sign-in and stays running in the background.',
        loses: cls.known.loses, check: cls.known.ask || '',
      }), { kind: 'startup', id, place: e.place, name: e.name });
      continue;
    }
    add(Object.assign(base, {
      name: e.label, ticked: false,
      what: 'Starts at sign-in. TM Toolset does not know this program' + (e.company ? ' (made by ' + e.company + ')' : '') + '.',
      loses: 'Whatever it does in the background, until it is opened.',
      check: 'Only if you know what it is and the customer does not rely on it. Ask first.',
    }), { kind: 'startup', id, place: e.place, name: e.name });
  }

  // ---- Windows apps with their own start-up switch ----
  const seenApp = new Set();
  for (const a of list.apps) {
    if (!list.sid || seenApp.has(a.app)) continue;
    const w = APP_WORDS[a.app];
    if (a.state === 4) { notOffered.push(w.name + ': not offered. Its start-up is set by an organisation.'); seenApp.add(a.app); continue; }
    if (a.state !== 2) continue;       // not set to start
    seenApp.add(a.app);
    const id = 'app-' + a.app;
    const u = list.using[id] || { procs: 0, mb: 0 };
    add(Object.assign({ id, group: 'startup', scope: 'This user', feelOnly: false, name: w.name, ticked: w.tick, what: 'A Windows app that starts itself at sign-in.', loses: w.loses, check: w.ask }, usingOf(u.procs, u.mb)),
      { kind: 'app', id, app: a.app, task: a.task });
  }

  // ---- Windows and browser extras ----
  const homeNote = c.home === true ? ' On a Home edition Windows may ignore this setting; the check after the restart shows whether it took.' : '';
  const fixedRow = (id, row) => {
    const st = list.fixed[id];
    if (!st || st.state === 'unknown') return;
    if (st.state === 'off') { notOffered.push(row.name + ': already switched off.'); return; }
    if (managed && id !== 'effects') return;
    if (id === 'effects' && !list.sid) return;
    const u = list.using[id] || { procs: 0, mb: 0 };
    add(Object.assign({ id, feelOnly: false, check: '' }, id === 'effects' ? { using: 'Feel only', usingSub: 'not in the figures' } : usingOf(u.procs, u.mb), row), { kind: 'fixed', id });
  };
  if (c.windows === 11) {
    fixedRow('widgets', { group: 'windows', name: 'Widgets', scope: 'All users', ticked: true, what: 'The news and weather panel. It keeps a hidden web page running.' + homeNote, loses: 'The Widgets button and panel on the taskbar.' });
  } else if (c.windows === 10) {
    fixedRow('feeds', { group: 'windows', name: 'News and interests', scope: 'All users', ticked: true, what: 'The weather button on the taskbar. It keeps a hidden web page running.' + homeNote, loses: 'The weather button and its news panel on the taskbar.' });
  }
  const browser = (id, exe, name, short, row) => {
    const b = list.browsers[exe] || { procs: 0, windows: 0, wsMB: 0 };
    const nowBg = b.procs > 0 && b.windows === 0;
    const seen = (c.seen && c.seen[exe === 'msedge' ? 'edge' : 'chrome'] === true) || nowBg;
    const st = list.fixed[id];
    if (st && st.state === 'off') { notOffered.push(name + ': already switched off.'); return; }
    if (managed) return;
    if (!seen) {
      // Chrome is only mentioned where it is installed (seen running at all).
      if (exe === 'msedge' || b.procs > 0) {
        notOffered.push(short + ': not offered. It was not running in the background ' + when + ', so there is nothing to gain, and no reason to make ' + short.replace(/^(Microsoft|Google) /, '') + ' say \u201cManaged by your organisation\u201d.');
      }
      return;
    }
    fixedRow(id, Object.assign({ group: 'windows', name, scope: 'All users', ticked: true }, row((c.seen && c.seen[exe === 'msedge' ? 'edge' : 'chrome'] === true) ? when : 'just now')));
  };
  browser('edge-bg', 'msedge', 'Microsoft Edge: staying on when closed', 'Microsoft Edge', (w) => ({
    what: 'Offered because Edge was running with no window open ' + w + '. Stops it loading at sign-in and running after its last window is closed.' + homeNote,
    loses: 'Edge opens more slowly the first time, and websites cannot notify them while it is closed. Edge will then say \u201cManaged by your organisation\u201d; the customer report explains that.',
  }));
  browser('chrome-bg', 'chrome', 'Google Chrome: staying on when closed', 'Google Chrome', (w) => ({
    what: 'Offered because Chrome was running with no window open ' + w + '. Stops it running after its last window is closed.' + homeNote,
    loses: 'Websites and Chrome apps cannot notify them while Chrome is closed. Chrome will then say \u201cManaged by your organisation\u201d; the customer report explains that.',
  }));

  // ---- look and feel ----
  fixedRow('effects', { group: 'feel', name: 'See-through windows and animations', scope: 'This user', ticked: true, feelOnly: true, what: 'Plain backgrounds, and windows open without sliding or fading. Smooth text and picture previews stay.', loses: 'A slightly plainer look.' });

  if (managed) notOffered.push('This PC is managed by a workplace (domain, Entra or device management), so changes for all users are not offered here.');
  if (!list.sid) notOffered.push('TM Toolset could not tell who is signed in at the screen, so changes for one person are not offered. Sign in as the customer and open TM Toolset again.');

  const ticked = rows.filter((r) => r.ticked).length;
  const ask = rows.length - ticked;
  let summary = '';
  if (!rows.length) summary = 'There is nothing here to switch off on this PC.';
  else {
    summary = ticked + ' of ' + rows.length + ' ' + (ticked === 1 ? 'is' : 'are') + ' ticked for you: low risk, nothing the customer relies on, and each can be put back.';
    if (ask > 0) summary += ' The other ' + ask + ' ' + (ask === 1 ? 'needs' : 'need') + ' the customer\u2019s say-so first.';
  }
  let leftOn = '';
  const names = kept.slice(0, 4);
  if (names.length || updaters) {
    const parts = names.slice();
    if (updaters) parts.push('the update helpers, which deliver security fixes');
    leftOn = 'Left switched on: ' + X.joinAnd(parts) + (kept.length > 4 ? ', and ' + (kept.length - 4) + ' more' : '') + '. The full list is in Startup Items.';
  }

  const srOff = list.restore.on === false;
  const srUnknown = list.restore.on !== false && list.restore.on !== true;
  const short = list.restore.freeGB !== null && list.restore.freeGB < 10;
  const ready = [];
  ready.push(managed ? { id: 'managed', state: 'info', text: 'Managed by a workplace: changes for all users are left out' } : (list.managed.domain === null && list.managed.entra === null && list.managed.mdm === null)
    ? { id: 'managed', state: 'unknown', text: 'Workplace management not checked' } : { id: 'managed', state: 'ok', text: 'Not managed by a workplace' });
  ready.push(list.pendingRestart === true ? { id: 'restart', state: 'bad', text: 'An update restart is waiting: restart first' }
    : list.pendingRestart === false ? { id: 'restart', state: 'ok', text: 'No update restart waiting' } : { id: 'restart', state: 'unknown', text: 'Update restart not checked' });
  ready.push(list.people === 1 ? { id: 'people', state: 'ok', text: 'One person signed in' }
    : list.people !== null && list.people > 1 ? { id: 'people', state: 'bad', text: 'A second person is signed in: sign them out first' } : { id: 'people', state: 'unknown', text: 'Who is signed in was not checked' });

  let blocked = '';
  if (list.pendingRestart === true) blocked = 'Windows needs a restart to finish an update. Restart this PC first, then choose the changes.';
  else if (list.people !== null && list.people > 1) blocked = 'A second person is signed in. Sign the other account out first, so the changes are made for the right person.';

  return {
    rows,
    targets,
    groups: [
      { id: 'startup', title: 'Programs that start with Windows', note: 'Usually the biggest win on a small PC', using: true },
      { id: 'windows', title: 'Windows and browser extras', note: 'They run even when nothing is open', using: true },
      { id: 'feel', title: 'Look and feel', note: 'Makes a small PC feel quicker', using: false },
    ].filter((g) => rows.some((r) => r.group === g.id)),
    summary,
    note: 'No row promises a saving. Using now is what each one holds at the moment. What is really gained shows in the after reading.',
    leftOn,
    notOffered,
    ready,
    blocked,
    leftAlone: { line: LEFT_ALONE_LINE, items: LEFT_ALONE.map((i) => Object.assign({}, i)) },
    restorePoint: {
      label: srOff ? 'Create a System Restore point first. System Restore is off: this switches it on' : 'Create a System Restore point first (recommended)',
      ticked: !((srOff || srUnknown) && short),
      // Where Windows will not say whether System Restore is on, ticking this
      // switches it on and it is never switched off again (that would delete
      // the customer's restore points). The note says so before it is pressed.
      note: srUnknown
        ? (short ? 'Left unticked: the Windows drive is short of space. If ticked, System Restore is switched on and left on.' : 'TM Toolset could not be sure whether System Restore is on: this switches it on, and it is left on afterwards.')
        : (srOff && short ? 'Left unticked: the Windows drive is short of space, and restore points use some.' : ''),
    },
    foot: 'An undo record is saved on this PC before anything is changed, so any TM Toolset stick can put everything back later. The changes take effect after a restart.',
    counts: { rows: rows.length, ticked },
  };
}

// ---- words for a row once it has been changed, refused or put back -----------------

// ref: { kind, id | place+name | app, scope }. label: a nicer name when one is known.
function rowName(ref, label) {
  if (ref.kind === 'fixed') {
    return { widgets: 'Widgets', feeds: 'News and interests', 'edge-bg': 'Microsoft Edge', 'chrome-bg': 'Google Chrome', effects: 'See-through windows and animations' }[ref.id] || 'A Windows setting';
  }
  if (ref.kind === 'app') return (APP_WORDS[ref.app] || { name: 'A Windows app' }).name;
  if (label) return X.plain(label, 60);
  const cls = classify({ label: '', name: ref.name || '', exe: '', company: '' });
  if (cls.kind === 'onedrive') return 'OneDrive';
  if (cls.kind === 'known') return cls.known.name;
  return X.plain(String(ref.name || '').replace(/\.lnk$/i, ''), 60) || 'A start-up program';
}

function doneText(ref) {
  if (ref.kind === 'startup') return 'No longer starts with Windows. From the next sign-in.';
  if (ref.kind === 'app') return 'No longer starts itself at sign-in. From the next sign-in.';
  if (ref.id === 'widgets' || ref.id === 'feeds') return 'Switched off for all users. After the restart.';
  if (ref.id === 'edge-bg') return 'No longer loads early or stays on. Next time Edge starts.';
  if (ref.id === 'chrome-bg') return 'No longer stays on when closed. Next time Chrome starts.';
  return 'Switched off for this user. From the next sign-in.';
}

// why: for a refused row, where "nothing changed" would not be true of it.
function logText(ref, name, result, why) {
  if (result === 'refused' && why === 'part') return name + ': Windows took part of this change and refused the rest. It is part-changed, and is in the undo record.';
  if (result === 'refused' && why === 'key') return name + ': Windows did not accept this. The setting is as it was; an empty registry key made for it could not be removed.';
  if (result === 'refused' && why === 'invalid') return name + ': this no longer matches this PC. Nothing changed.';
  if (result === 'refused') return name + ': Windows did not accept this. Nothing changed.';
  if (result === 'already') return name + ': already switched off. Nothing to do.';
  if (ref.kind === 'startup' || ref.kind === 'app') return name + ': start-up switched off. Read back: off';
  if (ref.id === 'effects') return name + ': switched off for this user. Read back: off';
  if (ref.id === 'edge-bg' || ref.id === 'chrome-bg') return name + ': staying on when closed switched off. Read back: off';
  return name + ': switched off for all users. Read back: off';
}

function byHand(ref, name) {
  if (ref.kind === 'startup' || ref.kind === 'app') return { text: 'To do it by hand: Settings, Apps, Startup, then switch off ' + name + '.', button: 'Open Startup settings', open: 'startup-apps' };
  if (ref.id === 'widgets') return { text: 'To do it by hand: Settings, Personalisation, Taskbar, then switch off Widgets.', button: '', open: '' };
  if (ref.id === 'feeds') return { text: 'To do it by hand: right-click the taskbar, News and interests, then Turn off.', button: '', open: '' };
  if (ref.id === 'edge-bg') return { text: 'To do it by hand: in Edge, open Settings, System and performance, then switch off Startup boost and \u201cContinue running background extensions and apps when Microsoft Edge is closed\u201d.', button: '', open: '' };
  if (ref.id === 'chrome-bg') return { text: 'To do it by hand: in Chrome, open Settings, System, then switch off \u201cContinue running background apps when Google Chrome is closed\u201d.', button: '', open: '' };
  return { text: 'To do it by hand: Settings, Accessibility, Visual effects, then switch off Transparency effects and Animation effects.', button: '', open: '' };
}

function refusedText(ref, name, why) {
  const hand = byHand(ref, name);
  if (why === 'managed') return { text: 'This PC is managed by a workplace, so a change for all users was refused. Nothing was changed. Ask whoever manages the PC.', button: '', open: '' };
  if (why === 'missing') return { text: 'It is no longer in Windows\u2019 start-up list, so there was nothing to switch off. Nothing was changed.', button: '', open: '' };
  // Already held in Windows in some way TM Toolset does not write and could not be sure of putting back exactly.
  if (why === 'unexpected') return { text: 'This is already set on this PC in an unusual way, which TM Toolset could not be sure of putting back exactly as it was, so it was left alone. Nothing was changed and nothing is recorded. ' + hand.text, button: hand.button, open: hand.open };
  if (why === 'part') return { text: 'Windows took part of this change, refused the rest, and would not take the first part back, so it is part-changed. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.', button: '', open: '' };
  // The setting is as it was (what was written went back), but an empty key TM Toolset made for it would not go.
  if (why === 'key') return { text: 'Windows did not accept this, so the setting is as it was. An empty registry key that TM Toolset made for it could not be removed; it holds nothing and changes nothing. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.', button: '', open: '' };
  if (why === 'invalid') return { text: 'This row no longer matches this PC, so nothing was changed. Press Refresh, then choose again.', button: '', open: '' };
  // The undo record could not be kept part way through: what had been changed was put straight back.
  if (why === 'lost-back') return { text: 'The undo record could not be kept on this PC, so this change was put straight back. Nothing is changed.', button: '', open: '' };
  if (why === 'lost') return { text: 'The undo record could not be kept on this PC, so this was not changed.', button: '', open: '' };
  if (why === 'lost-stuck') return { text: 'The undo record could not be kept on this PC, and Windows would not take this change back, so it is still switched off. ' + hand.text.replace('switch off', 'switch on'), button: hand.button, open: hand.open };
  return { text: 'Windows did not accept this, so nothing was changed and nothing is recorded. ' + hand.text, button: hand.button, open: hand.open };
}

function backText(ref, row) {
  if (ref.kind === 'startup' || ref.kind === 'app') return 'Starts with Windows again.';
  if (ref.id === 'widgets' || ref.id === 'feeds') return 'Back on for all users.';
  if (ref.id === 'edge-bg' || ref.id === 'chrome-bg') {
    const b = ref.id === 'edge-bg' ? 'Edge' : 'Chrome';
    return row && row.other === true
      ? 'Our setting is removed. ' + b + '\u2019s own setting applies again. ' + b + ' still says \u201cManaged by your organisation\u201d, because other settings of that kind are on this PC.'
      : 'Our setting is removed. ' + b + '\u2019s own setting applies again, and \u201cManaged by your organisation\u201d goes.';
  }
  return 'Back on for this user.';
}

// The separate Windows settings inside one row, in the order lowspec.ps1 holds them.
const PARTS = {
  'edge-bg': ['Startup boost', 'staying on when closed'],
  effects: ['see-through windows', 'window animations', 'taskbar animations'],
};

function leftText(ref, name, why, parts) {
  // One row, several Windows settings: each went its own way.
  const names = ref.kind === 'fixed' ? PARTS[ref.id] : null;
  if (names && Array.isArray(parts) && parts.length === names.length && (why === 'part' || why === 'windows')) {
    const of = (what) => names.filter((_, i) => parts[i] === what);
    const say = (l) => { const t = X.joinAnd(l); return t.charAt(0).toUpperCase() + t.slice(1); };
    const out = [];
    const back = of('back').concat(of('already'));
    if (back.length) out.push(say(back) + ': back as ' + (back.length === 1 ? 'it was' : 'they were') + '.');
    const changed = of('changed');
    if (changed.length) out.push(say(changed) + ': changed since we set ' + (changed.length === 1 ? 'it' : 'them') + ', by Windows or by someone else. That is not ours to undo, so ' + (changed.length === 1 ? 'it was' : 'they were') + ' left alone.');
    const failed = of('failed');
    if (failed.length) out.push(say(failed) + ': Windows did not accept the change back. \u201cPut everything back\u201d tries again.');
    if (out.length) return out.join(' ');
  }
  if (why === 'on-again') return 'Changed since we set it: someone has switched it back on in Task Manager. That is their choice, not ours to undo, so it was left alone.';
  if (why === 'signed-out') return 'This was changed for one person, and they are not signed in now. Sign in as that person, open TM Toolset and put it back again.';
  if (why === 'windows') return 'Windows did not accept the change back, so it was left as it is. ' + byHand(ref, name).text.replace('switch off', 'switch on');
  return 'Changed since we set it, by Windows or by someone else. That is not ours to undo, so it was left alone.';
}

function checkText(ref, name, row) {
  // After the restart: did it take?
  // A setting the Apply had started when it was stopped: only part of it was made. That is not Windows undoing it.
  if (row.done === false && row.part === true) return { state: 'bad', text: name + ': only part of this setting was made before the changes stopped. \u201cPut everything back\u201d undoes that part.' };
  if (row.set === false) return { state: 'bad', text: name + ': the setting did not stay. ' + (ref.kind === 'fixed' && ref.id !== 'effects' ? 'Windows may ignore it on this edition.' : 'Windows or the program switched it back.') };
  if (row.set === null) return { state: 'unknown', text: name + ': could not be checked' };
  if (ref.kind === 'startup' || ref.kind === 'app') {
    if (row.running === true) return { state: 'bad', text: name + ' is running, though its start-up is switched off' };
    // Not looked for (its program is not known): say only what was checked.
    if (row.running !== false) return { state: 'ok', text: name + ': start-up is still switched off' };
    return { state: 'ok', text: name + ' did not start' };
  }
  if (ref.id === 'widgets' || ref.id === 'feeds') return row.running === true ? { state: 'bad', text: name + ' is still running' } : { state: 'ok', text: name + ' is not running' };
  if (ref.id === 'edge-bg' || ref.id === 'chrome-bg') {
    const b = ref.id === 'edge-bg' ? 'Edge' : 'Chrome';
    return row.running === true ? { state: 'bad', text: b + ' is still running in the background' } : { state: 'ok', text: b + ' is not running in the background' };
  }
  return { state: 'ok', text: 'See-through windows and animations are off for this user' };
}

// Short words for the customer's report: "the news panel", "window effects".
function customerWord(ref) {
  if (ref.kind !== 'fixed') return '';
  return { widgets: 'the news panel', feeds: 'the news panel', 'edge-bg': 'Microsoft Edge running when it is closed', 'chrome-bg': 'Google Chrome running when it is closed', effects: 'window effects' }[ref.id] || '';
}

module.exports = {
  cleanList, buildCatalogue, classify, stableId, rowName, doneText, logText, byHand, refusedText, backText, leftText, checkText, customerWord,
  scopeLabel, LEFT_ALONE, FIXED, APPS, PLACES: Object.keys(PLACES),
};
