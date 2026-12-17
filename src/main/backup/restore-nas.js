'use strict';

// Restore files: copies folders from a file backup on the workshop NAS back
// onto this PC (restore-files.ps1 does the copying).
//
// SAFETY: the page only says WHICH backup (an id from main's last list),
// WHICH folders (labels from that backup's own manifest) and WHICH account on
// this PC each old account goes to (one from main's last list of accounts).
// Every path, on the NAS and on this PC, is built here from those, never taken
// from the page:
//   - the folder inside the backup is named the way the backup named it;
//   - the folder on this PC is C:\Users\<account>\ plus a fixed name: the same
//     folder (Desktop, Documents ...), or a separate "Restored ..." folder for
//     OneDrive, browser data and the Outlook store (.pst files only). Never
//     AppData, never a live browser profile, never the OneDrive folder.
// The script checks every path again, never deletes anything on this PC and
// never replaces a file that is newer on this PC.
//
// PRIVACY: account names and file names go to the page only. Callers log
// counts.

const path = require('node:path');
const { runPowerShellScript } = require('../ps-runner');
const backupNas = require('./backup-nas');
const { splitItem, nasRelFor, plainSeg } = require('./stored-nas');

const USERS = 'C:\\Users';
const MAIN = new Set(['Desktop', 'Documents', 'Pictures', 'Downloads', 'Videos', 'Music', 'Favorites', 'Links', 'Contacts', 'Saved Games']);
const BROWSER = { 'Chrome profile': 'Chrome', 'Edge profile': 'Edge', 'Firefox profiles': 'Firefox' };
const MAX_ITEMS = 200;

function script(name) { return path.join(__dirname, name); }
const join = (...a) => path.win32.join(...a);

// Where one manifest item goes on this PC, for account `to`. null when the
// item is not one Restore files knows how to put back.
//   { rel: folder inside the backup, dest, mode: 'plain'|'pst', kind }
function placeFor(label, to) {
  const p = splitItem(label);
  if (!p || !plainSeg(to)) return null;
  const rel = nasRelFor(label);
  if (!rel) return null;
  const home = join(USERS, to);
  // The shared Public folders only ever go back to Public.
  if (p.prof === 'Public') {
    if (to !== 'Public' || !(p.name === 'Documents' || p.name === 'Desktop')) return null;
    return { rel, dest: join(home, p.name), mode: 'plain', kind: 'main', shown: 'Public\\' + p.name };
  }
  if (to === 'Public') return null;
  if (MAIN.has(p.name)) return { rel, dest: join(home, p.name), mode: 'plain', kind: 'main', shown: to + '\\' + p.name };
  if (/^OneDrive/.test(p.name)) return { rel, dest: join(home, 'Desktop', 'Restored OneDrive files', p.name), mode: 'plain', kind: 'onedrive', shown: to + '\\Desktop\\Restored OneDrive files' };
  if (p.name === 'Outlook (local store)') return { rel, dest: join(home, 'Documents', 'Outlook Files'), mode: 'pst', kind: 'outlook', shown: to + '\\Documents\\Outlook Files' };
  if (p.name === 'Outlook Files') return { rel, dest: join(home, 'Documents', 'Outlook Files'), mode: 'plain', kind: 'outlookfiles', shown: to + '\\Documents\\Outlook Files' };
  if (Object.prototype.hasOwnProperty.call(BROWSER, p.name)) return { rel, dest: join(home, 'Desktop', 'Restored browser data', BROWSER[p.name]), mode: 'plain', kind: 'browser', shown: to + '\\Desktop\\Restored browser data\\' + BROWSER[p.name] };
  return null;
}

// deps: { stored (stored-nas instance), run?, target? }
function create(deps) {
  const d = deps || {};
  const run = d.run || runPowerShellScript;
  const target = d.target || backupNas.savedTarget;
  let accounts = null; // names from the last accounts list
  let busy = false;

  async function listAccounts() {
    const data = await run({ scriptPath: script('restore-files.ps1'), timeoutMs: 60000, scriptArgs: ['-Action', 'accounts'] });
    if (!data || data.ok !== true) throw new Error((data && data.error) || 'The accounts on this PC could not be read.');
    const list = (Array.isArray(data.accounts) ? data.accounts : []).filter((a) => a && plainSeg(String(a.name || ''))).map((a) => ({ name: String(a.name), signedIn: a.signedIn === true }));
    accounts = new Set(list.map((a) => a.name.toLowerCase()));
    return { accounts: list, freeBytes: Number.isFinite(Number(data.freeBytes)) ? Number(data.freeBytes) : null };
  }

  // Checks what the page asked for and builds the plan. Throws a plain
  // message for anything that is not allowed.
  function plan(args) {
    const a = args || {};
    const row = d.stored.get(a.id);
    if (!row) throw new Error('That backup is not in the list any more. Go back to step 1 and pick it again.');
    if (row.kind !== 'Files') throw new Error('Only a file backup can be restored here. An image is restored from Restore & Clone.');
    if (!row.hasManifest || !row.items.length) throw new Error('This backup has no manifest, so Restore files cannot tell what is in it. Copy the folders by hand from the NAS.');
    if (!accounts) throw new Error('The accounts on this PC have not been read yet. Go back to step 2.');
    const map = new Map();
    for (const m of Array.isArray(a.map) ? a.map.slice(0, 50) : []) {
      if (!m || typeof m.from !== 'string' || typeof m.to !== 'string') continue;
      const to = m.to;
      if (to !== 'Public' && !accounts.has(to.toLowerCase())) throw new Error('The account “' + to + '” is not on this PC any more. Go back to step 2 and choose again.');
      map.set(m.from, to);
    }
    const labels = Array.isArray(a.items) ? Array.from(new Set(a.items.filter((x) => typeof x === 'string'))).slice(0, MAX_ITEMS) : [];
    if (!labels.length) throw new Error('Tick at least one folder to restore.');
    const known = new Map(row.items.map((it) => [it.item, it]));
    const ticked = new Set(labels);
    const ticket = /^\d{1,12}$/.test(row.ticket) ? row.ticket : row.stamp;
    const pairs = [];
    for (const label of labels) {
      const it = known.get(label);
      if (!it) throw new Error('A folder you ticked is not in this backup. Go back to step 2.');
      const p = splitItem(label);
      const to = map.get(p.prof);
      if (!to) throw new Error('Choose where the files of ' + p.prof + ' go on this PC.');
      const place = placeFor(label, to);
      if (!place) throw new Error('One of the folders you ticked cannot be restored here. Untick it and try again.');
      // Outlook Files lives inside Documents, so it comes back with it.
      if (place.kind === 'outlookfiles' && ticked.has(p.prof + ' \\ Documents')) continue;
      const pair = { item: label, rel: place.rel, dest: place.dest, account: to, mode: place.mode, label: p.prof + '\\' + p.name + ' \u2192 ' + place.shown };
      if (a.keepOlder === true) pair.older = join(USERS, to, 'Desktop', 'Older copies from backup ' + ticket, p.prof, place.rel.split('\\').slice(1).join('\\'));
      pairs.push({ pair, manifest: it.files, kind: place.kind });
    }
    return { row, pairs };
  }

  async function callScript(action, p, extra, onProgress) {
    const t = await target();
    const env = backupNas.credEnv(t.username, t.password);
    env.TM_BK_ITEMS = JSON.stringify(Object.assign({ job: p.row.jobFolder, pc: p.row.pc, stamp: p.row.stamp, pairs: p.pairs.map((x) => x.pair) }, extra || {}));
    return run({
      scriptPath: script('restore-files.ps1'),
      timeoutMs: action === 'copy' ? 24 * 60 * 60 * 1000 : 30 * 60 * 1000,
      onProgress,
      scriptArgs: backupNas.namedArgs([['NasHost', t.host], ['Share', t.share], ['Base', t.base], ['Action', action]]),
      env,
    });
  }

  async function check(args, onProgress) {
    if (busy) throw new Error('A restore is already running. Wait for it to finish.');
    const p = plan(args);
    busy = true;
    try {
      const data = await callScript('check', p, null, onProgress);
      if (!data || data.ok !== true) throw new Error((data && data.error) || 'This PC could not be checked against the backup.');
      const per = new Map((Array.isArray(data.perItem) ? data.perItem : []).map((x) => [String(x.item), x]));
      const perItem = p.pairs.map((x) => {
        const r = per.get(x.pair.item) || {};
        const n = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
        return { item: x.pair.item, newC: n(r.newC), same: n(r.same), newerPc: n(r.newerPc), olderPc: n(r.olderPc), bytes: n(r.bytes) };
      });
      const sum = (k) => perItem.reduce((s, x) => s + x[k], 0);
      return {
        perItem, newC: sum('newC'), same: sum('same'), newerPc: sum('newerPc'), olderPc: sum('olderPc'),
        needBytes: sum('bytes'), freeBytes: Number.isFinite(Number(data.freeBytes)) ? Number(data.freeBytes) : null,
        newerNames: (Array.isArray(data.newerNames) ? data.newerNames : []).slice(0, 200).map(String),
        known: data.known !== false,
        skipped: (args && Array.isArray(args.items) ? args.items.length : 0) - p.pairs.length,
      };
    } finally { busy = false; }
  }

  async function copy(args, onProgress) {
    if (busy) throw new Error('A restore is already running. Wait for it to finish.');
    const p = plan(args);
    busy = true;
    try {
      const data = await callScript('copy', p, { scan: !!(args && args.scan === true) }, onProgress);
      if (!data || data.ok !== true) throw new Error((data && data.error) || 'The files could not be restored.');
      const per = new Map((Array.isArray(data.perItem) ? data.perItem : []).map((x) => [String(x.item), x]));
      const n = (v) => (v != null && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
      const perItem = p.pairs.map((x) => {
        const r = per.get(x.pair.item) || {};
        // The Outlook store is copied as .pst files only, so its manifest
        // figure (every file in the folder) is not comparable.
        const manifest = x.pair.mode === 'pst' ? null : n(x.manifest);
        const nas = n(r.nas);
        const pc = n(r.pc);
        const ok = r.ok === true && nas != null && pc != null && pc >= nas && (manifest == null || nas >= manifest);
        return { item: x.pair.item, manifest, nas, pc, ok, keptNewer: n(r.keptNewer) || 0, olderSaved: n(r.olderSaved) || 0, pst: x.pair.mode === 'pst' };
      });
      const total = perItem.reduce((s, x) => s + (x.pc || 0), 0);
      const expected = perItem.reduce((s, x) => s + (x.manifest != null ? x.manifest : (x.nas || 0)), 0);
      const scan = data.scan && typeof data.scan === 'object' ? { ran: data.scan.ran === true, available: data.scan.available === true, threats: data.scan.threats === true } : { ran: false, available: false, threats: false };
      return {
        perItem, total, expected, allThere: perItem.length > 0 && perItem.every((x) => x.ok),
        keptNewer: perItem.reduce((s, x) => s + x.keptNewer, 0), olderSaved: perItem.reduce((s, x) => s + x.olderSaved, 0),
        complete: !!p.row.complete, scan, known: data.known !== false,
      };
    } finally { busy = false; }
  }

  // The folder on this PC for an account (for "Open alexr's folder").
  function accountFolder(name) {
    if (typeof name !== 'string' || !plainSeg(name) || !accounts || !(name === 'Public' || accounts.has(name.toLowerCase()))) return null;
    return join(USERS, name);
  }

  return { listAccounts, check, copy, plan, accountFolder, isBusy: () => busy };
}

module.exports = { create, placeFor };
