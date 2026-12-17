'use strict';

// Customer backups held on the workshop NAS: the Stored backups list, the
// start-up line about backups past their delete-by date, counting a file
// backup's folders, and deleting backups (stored.ps1 does the NAS work).
//
// The list is read from the NAS itself (every file backup has a manifest), so
// every USB stick sees the same list. When the NAS cannot be reached, this
// stick's own register is used instead and the page says so.
//
// SAFETY: the page never names a folder. It names a row by an id from the
// last list main read; ids are random for every list. A delete is only sent
// for rows in that list that are past their delete-by date, and stored.ps1
// checks each folder again before it touches anything.
//
// PRIVACY: the job folder's name holds the customer's name. It goes to the
// page for the technician's screen and nowhere else: never into the register,
// the log or anything sent away. Callers log counts only.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runPowerShellScript } = require('../ps-runner');
const backupNas = require('./backup-nas');
const backupRegister = require('./backup-register');

const STAMP = /^\d{4}-\d{2}-\d{2}_\d{6}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// "<ticket> — <customer>" or just "<ticket>": how backup-nas.js buildSub names
// a job folder. Anything else is a folder with no ticket.
const JOB_RE = /^(\d{1,12})(?: \u2014 (.+))?$/;
const MAX_DELETE = 50;

function script(name) { return path.join(__dirname, name); }
function newId() { return crypto.randomBytes(9).toString('hex'); }
function dayOf(d) {
  const two = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}
function today(nowMs) { return dayOf(new Date(Number.isFinite(nowMs) ? nowMs : Date.now())); }
function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + n));
}
// Whole days from day a to day b (b later is positive).
function daysBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
function stampDay(stamp) { return STAMP.test(String(stamp || '')) ? String(stamp).slice(0, 10) : ''; }
function num(v) { const n = Number(v); return (v !== null && v !== '' && Number.isFinite(n) && n >= 0) ? n : null; }

// The folder inside a file backup that holds one manifest item ("alex \ Desktop"),
// named the way backup-files.ps1 names it: the profile, then the folder, with
// the mail and browser data folders flattened (AppData\Local\... -> AppData_Local_...).
// null for anything that is not a plain folder name.
const FLAT = {
  'Outlook (local store)': 'AppData_Local_Microsoft_Outlook',
  'Outlook Files': 'Documents_Outlook Files',
  'Chrome profile': 'AppData_Local_Google_Chrome_User Data',
  'Edge profile': 'AppData_Local_Microsoft_Edge_User Data',
  'Firefox profiles': 'AppData_Roaming_Mozilla_Firefox_Profiles',
};
const BAD_SEG = /[\\/:*?"<>|\x00-\x1f]/;
function plainSeg(s) { return typeof s === 'string' && !!s && s.length <= 255 && s !== '.' && s !== '..' && !BAD_SEG.test(s) && s.trim() === s; }
function splitItem(label) {
  const s = String(label == null ? '' : label);
  const i = s.indexOf(' \\ ');
  if (i <= 0) return null;
  const prof = s.slice(0, i);
  const name = s.slice(i + 3);
  if (!plainSeg(prof) || !plainSeg(name)) return null;
  return { prof, name };
}
function nasRelFor(label) {
  const p = splitItem(label);
  if (!p) return null;
  const folder = Object.prototype.hasOwnProperty.call(FLAT, p.name) ? FLAT[p.name] : p.name;
  return p.prof + '\\' + folder;
}

// One row of the list, worked out from what stored.ps1 read and this stick's
// register. Pure: no NAS, no clock.
function buildRow(r, register, keepDays, todayDay) {
  const kind = r.kind === 'Image' ? 'Image' : 'Files';
  const stage = kind === 'Image' ? 'image' : 'files';
  const m = JOB_RE.exec(String(r.job || ''));
  const ticket = m ? m[1] : '';
  const customer = m && m[2] ? m[2] : '';
  const reg = (register || []).find((e) => e && typeof e === 'object' && (e.stage === 'image' ? 'image' : 'files') === stage
    && backupRegister.cleanStamp(e.stamp) === r.stamp && (!ticket || backupRegister.cleanTicket(e.ticket) === ticket)) || null;
  let deleteAfter = DAY.test(String(r.deleteAfter || '')) ? r.deleteAfter : '';
  let dateFrom = 'manifest';
  if (!deleteAfter && reg && DAY.test(String(reg.deleteAfter || ''))) { deleteAfter = reg.deleteAfter; dateFrom = 'register'; }
  if (!deleteAfter) { deleteAfter = addDays(stampDay(r.stamp), keepDays); dateFrom = 'stamp'; }
  const due = deleteAfter < todayDay;
  const status = String(r.lastStatus || '');
  const finished = status === 'complete' || status === 'finished';
  const marks = [];
  if ((r.hasManifest && !finished) || (reg && reg.partial === true)) marks.push('notcomplete');
  if (r.infected === true || (reg && reg.infected === true)) marks.push('infected');
  if (!r.hasManifest) marks.push('nomanifest');
  const runs = Array.isArray(r.runs) ? r.runs : [];
  return {
    ticket, customer, jobFolder: String(r.job || ''), pc: String(r.pc || ''), kind, stamp: r.stamp,
    startedAt: typeof r.startedAt === 'string' ? r.startedAt : '',
    takenAt: DAY.test(String(r.takenAt || '')) ? r.takenAt : stampDay(r.stamp),
    lastRunAt: DAY.test(String(r.lastRunAt || '')) ? r.lastRunAt : '',
    deleteAfter, dateFrom, due,
    daysOver: due ? daysBetween(deleteAfter, todayDay) : 0,
    daysLeft: due ? 0 : daysBetween(todayDay, deleteAfter),
    bytes: kind === 'Image' ? num(r.sizeBytes) : num(r.totalBytes),
    files: kind === 'Image' ? null : num(r.totalFiles),
    failedFiles: num(r.failedFiles),
    runCount: runs.length,
    runs: runs.map((x) => ({ startedAt: x && x.startedAt ? String(x.startedAt) : '', finishedAt: x && x.finishedAt ? String(x.finishedAt) : '', status: String((x && x.status) || ''), gentle: !!(x && x.gentle), copiedFiles: num(x && x.copiedFiles), skippedFiles: num(x && x.skippedFiles), failedFiles: num(x && x.failedFiles) })),
    items: (Array.isArray(r.items) ? r.items : []).filter((x) => x && typeof x.item === 'string' && splitItem(x.item)).map((x) => ({ item: x.item, files: num(x.files), bytes: num(x.bytes), ok: !!x.ok })),
    marks,
    complete: !!r.hasManifest && finished && !(reg && reg.partial === true),
    infected: marks.includes('infected'),
    hasManifest: !!r.hasManifest,
    machine: typeof r.machine === 'string' ? r.machine : '',
    sha: typeof r.sha === 'string' ? r.sha : '',
  };
}

// Register entries past their delete-by date that are not on the NAS any more.
function registerOnlyOf(register, rows, todayDay) {
  const out = [];
  for (const e of register || []) {
    if (!e || typeof e !== 'object' || e.deletedAt) continue;
    const stamp = backupRegister.cleanStamp(e.stamp);
    if (!stamp || typeof e.deleteAfter !== 'string' || !(e.deleteAfter < todayDay)) continue;
    const stage = e.stage === 'image' ? 'image' : 'files';
    const ticket = backupRegister.cleanTicket(e.ticket);
    const onNas = rows.some((r) => r.stamp === stamp && (r.kind === 'Image' ? 'image' : 'files') === stage && (!r.ticket || !ticket || r.ticket === ticket));
    if (!onNas) out.push({ ticket, stage, stamp, takenAt: typeof e.takenAt === 'string' ? e.takenAt : '', deleteAfter: e.deleteAfter });
  }
  return out;
}

// What the page gets for a row: no SHA, no manifest internals beyond what it shows.
function forPage(id, row) {
  const o = Object.assign({ id }, row);
  delete o.sha;
  delete o.dateFrom;
  return o;
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeJson(file, data) {
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  try { fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, file); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
}

// deps: { registerFile(), nudgeFile(), keepDays(): Promise<number>, run?, target?, now? }
function create(deps) {
  const d = deps || {};
  const run = d.run || runPowerShellScript;
  const target = d.target || backupNas.savedTarget;
  const now = d.now || Date.now;
  let listed = new Map();      // id -> row (the last list main read)
  let regOnly = new Map();     // id -> register key, from the last list
  let deletedIds = new Set();

  async function keepDays() {
    try { const k = Number(await d.keepDays()); return Number.isInteger(k) && k >= 1 && k <= 3650 ? k : 30; } catch { return 30; }
  }
  function register() { try { return backupRegister.read(d.registerFile()); } catch { return []; } }
  function rootLabel(t) { return '\\\\' + t.host + '\\' + t.share + (t.base ? '\\' + String(t.base).replace(/\//g, '\\') : ''); }

  async function callScript(t, action, items, timeoutMs, onProgress) {
    const env = backupNas.credEnv(t.username, t.password);
    if (items != null) env.TM_BK_ITEMS = JSON.stringify(items);
    return run({
      scriptPath: script('stored.ps1'),
      timeoutMs,
      onProgress,
      scriptArgs: backupNas.namedArgs([['NasHost', t.host], ['Share', t.share], ['Base', t.base], ['Action', action]]),
      env,
    });
  }

  // The whole list. Never throws for an unreachable NAS: it says so.
  async function list(opts) {
    const o = opts || {};
    const day = today(now());
    const kd = await keepDays();
    let t;
    try { t = await target(); } catch (e) {
      return { configured: false, reachable: false, error: (e && e.message) || String(e), keepDays: kd, rows: [], registerOnly: [], registerDue: [] };
    }
    const reg = register();
    let data = null;
    let err = '';
    try { data = await callScript(t, 'list', null, 5 * 60 * 1000); } catch (e) { err = (e && e.message) || String(e); }
    if (!data || data.ok !== true || !Array.isArray(data.rows)) {
      const due = backupRegister.due(d.registerFile(), now());
      return {
        configured: true, reachable: false, fromRegister: true, root: rootLabel(t), keepDays: kd,
        error: (data && data.error) || err || 'The NAS could not be read.',
        rows: [], registerOnly: [],
        registerDue: due.map((e) => ({ ticket: backupRegister.cleanTicket(e.ticket), stage: e.stage === 'image' ? 'image' : 'files', stamp: backupRegister.cleanStamp(e.stamp), takenAt: typeof e.takenAt === 'string' ? e.takenAt : '', deleteAfter: e.deleteAfter })),
      };
    }
    const rows = data.rows.filter((r) => r && STAMP.test(String(r.stamp || '')) && plainSeg(String(r.job || '')) && plainSeg(String(r.pc || '')))
      .map((r) => buildRow(r, reg, kd, day));
    // A row read again keeps its id (same folder, same manifest), so a list
    // on another screen stays usable. Anything changed gets a new one.
    const keyOf = (r) => [r.jobFolder, r.pc, r.kind, r.stamp, r.sha, r.deleteAfter].join('\u0000');
    const old = new Map();
    for (const [id, r] of listed) if (!deletedIds.has(id)) old.set(keyOf(r), id);
    listed = new Map();
    deletedIds = new Set();
    for (const r of rows) listed.set(old.get(keyOf(r)) || newId(), r);
    regOnly = new Map();
    // A list cut short (more than stored.ps1 reads) cannot say a backup is
    // not on the NAS, so no register entry is offered for removal then.
    if (!data.more) for (const k of registerOnlyOf(reg, rows, day)) regOnly.set(newId(), k);
    const out = {
      configured: true, reachable: true, fromRegister: false, root: rootLabel(t), keepDays: kd, readAt: now(), more: !!data.more,
      rows: Array.from(listed, ([id, r]) => forPage(id, r)),
      registerOnly: Array.from(regOnly, ([id, k]) => Object.assign({ id }, k)),
    };
    if (o.ticketNumber != null) {
      const n = String(o.ticketNumber);
      out.rows = out.rows.filter((r) => r.ticket === n);
      out.registerOnly = [];
    }
    return out;
  }

  // Once a day at start-up: is anything past its delete-by date? The NAS is
  // only read when the line has not been shown today and was not put off.
  async function startup() {
    const day = today(now());
    let state = null;
    try { state = readJson(d.nudgeFile()); } catch { state = null; }
    const st = (state && typeof state === 'object') ? state : {};
    const hidden = DAY.test(String(st.hiddenUntil || '')) && st.hiddenUntil > day;
    if (hidden || st.lastShown === day) return { configured: true, nudge: { show: false }, skipped: true };
    const res = await list({});
    if (!res.configured) return { configured: false, nudge: { show: false } };
    let nudge;
    if (res.reachable) {
      const due = res.rows.filter((r) => r.due);
      nudge = { show: due.length > 0, reachable: true, count: due.length, oldestDays: due.reduce((m, r) => Math.max(m, r.daysOver), 0) };
      try { writeJson(d.nudgeFile(), { lastShown: day, hiddenUntil: DAY.test(String(st.hiddenUntil || '')) ? st.hiddenUntil : '' }); } catch { /* the line still shows */ }
    } else {
      nudge = { show: res.registerDue.length > 0, reachable: false, count: res.registerDue.length };
    }
    return Object.assign(res, { nudge });
  }

  function nudgeHide() {
    const day = today(now());
    writeJson(d.nudgeFile(), { lastShown: day, hiddenUntil: addDays(day, 1) });
    return { hiddenUntil: addDays(day, 1) };
  }

  function get(id) {
    if (typeof id !== 'string' || !listed.has(id) || deletedIds.has(id)) return null;
    return listed.get(id);
  }

  // Counts each folder of a file backup on the NAS now, against its manifest.
  async function count(id, onProgress) {
    const row = get(id);
    if (!row || row.kind !== 'Files' || !row.hasManifest) throw new Error('That backup is not in the list any more. Read the list again.');
    const rels = row.items.map((it) => ({ item: it.item, rel: nasRelFor(it.item) })).filter((x) => x.rel);
    const t = await target();
    const data = await callScript(t, 'count', { job: row.jobFolder, pc: row.pc, stamp: row.stamp, rels }, 10 * 60 * 1000, onProgress);
    if (!data || data.ok !== true) throw new Error((data && data.error) || 'The backup could not be counted on the NAS.');
    const got = new Map((Array.isArray(data.items) ? data.items : []).map((x) => [String(x.item), x]));
    const items = row.items.map((it) => {
      const n = got.get(it.item);
      return { item: it.item, manifest: it.files, nas: n ? num(n.files) : null };
    });
    const matched = items.length > 0 && items.every((x) => x.manifest != null && x.nas != null && x.nas >= x.manifest);
    const files = items.reduce((s, x) => s + (x.manifest || 0), 0);
    return { items, matched, files };
  }

  // Right after a file backup on this PC: count it on the NAS against its
  // manifest. job: { ticketNumber, customerName }; stamp from the backup.
  async function countTaken(job, stamp, pcName, onProgress) {
    if (!STAMP.test(String(stamp || ''))) throw new Error('No backup folder to count.');
    const folder = backupNas.buildSub(job && job.ticketNumber, job && job.customerName);
    const res = await list({});
    if (!res.reachable) throw new Error(res.error || 'The NAS could not be read.');
    let id = null;
    for (const [k, r] of listed) {
      if (r.kind === 'Files' && r.stamp === stamp && r.jobFolder === folder && r.pc.toLowerCase() === String(pcName || '').toLowerCase()) { id = k; break; }
    }
    if (!id) throw new Error('The backup was not found on the NAS.');
    return count(id, onProgress);
  }

  // Deletes backups from the last list. Only rows past their delete-by date.
  async function del(ids, onProgress) {
    const want = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
    const uniq = Array.from(new Set(want)).slice(0, MAX_DELETE);
    const day = today(now());
    const failed = [];
    const send = [];
    for (const id of uniq) {
      const row = get(id);
      if (!row) { failed.push({ id, reason: 'unknown' }); continue; }
      if (!(row.deleteAfter < day)) { failed.push({ id, reason: 'notdue' }); continue; }
      send.push({ id, job: row.jobFolder, pc: row.pc, kind: row.kind, stamp: row.stamp, sha: row.sha, dueBy: row.deleteAfter });
    }
    const deleted = [];
    let parentsRemoved = 0;
    let registerMarked = 0;
    let registerProblem = false;
    if (send.length) {
      const t = await target();
      const data = await callScript(t, 'delete', send, 30 * 60 * 1000, onProgress);
      if (!data || data.ok !== true) throw new Error((data && data.error) || 'The NAS did not answer the delete.');
      const sent = new Set(send.map((x) => x.id));
      const gone = new Set();
      for (const x of Array.isArray(data.deleted) ? data.deleted : []) {
        const id = String(x && x.id);
        if (!sent.has(id) || gone.has(id)) continue;
        gone.add(id);
        const row = listed.get(id);
        deletedIds.add(id);
        deleted.push({ id, bytes: row.bytes || 0 });
        try {
          if (backupRegister.markDeleted(d.registerFile(), { ticket: row.ticket, stage: row.kind === 'Image' ? 'image' : 'files', stamp: row.stamp }, now())) registerMarked++;
        } catch { registerProblem = true; }
      }
      const reasons = new Set(['bad', 'link', 'gone', 'changed', 'notdue', 'refused']);
      for (const x of Array.isArray(data.failed) ? data.failed : []) {
        const id = String(x && x.id);
        if (!sent.has(id) || gone.has(id)) continue;
        failed.push({ id, reason: reasons.has(x.reason) ? x.reason : 'refused' });
      }
      for (const id of sent) if (!gone.has(id) && !failed.some((f) => f.id === id)) failed.push({ id, reason: 'refused' });
      parentsRemoved = Number.isInteger(data.parentsRemoved) ? data.parentsRemoved : 0;
    }
    return { deleted, failed, parentsRemoved, registerMarked, registerProblem, deletedOn: day };
  }

  // "Remove from the register": only an entry the last list said is not on the NAS.
  function registerRemove(id) {
    if (typeof id !== 'string' || !regOnly.has(id)) throw new Error('That entry is not in the list any more. Read the list again.');
    const k = regOnly.get(id);
    const ok = backupRegister.remove(d.registerFile(), k);
    regOnly.delete(id);
    return { removed: ok };
  }

  // The UNC path of a listed backup's job folder (or one item's folder inside
  // a file backup), built here from the list, for "Open the folder on the NAS".
  async function folderPath(id, item) {
    const row = get(id) || (typeof id === 'string' && listed.get(id)) || null;
    if (!row) return null;
    const t = await target();
    let p = '\\\\' + t.host + '\\' + t.share;
    for (const s of String(t.base || '').split(/[\\/]+/).filter(Boolean)) p += '\\' + s;
    p += '\\' + row.jobFolder;
    if (item != null) {
      const rel = row.items.some((x) => x.item === item) ? nasRelFor(item) : null;
      if (!rel) return null;
      p += '\\' + row.pc + '\\Files\\' + row.stamp + '\\' + rel;
    }
    return p;
  }

  return { list, startup, nudgeHide, get, count, countTaken, del, registerRemove, folderPath };
}

module.exports = { create, buildRow, registerOnlyOf, nasRelFor, splitItem, plainSeg, addDays, daysBetween, JOB_RE };
