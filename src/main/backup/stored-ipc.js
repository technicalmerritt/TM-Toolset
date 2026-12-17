'use strict';
// IPC for Stored backups (the customer backups on the workshop NAS) and the
// Restore files tool.
//
//   backup:navListStored     { reason? }            the list, read from the NAS ('startup': the once-a-day nudge)
//   backup:navNudgeHide      (no arguments)         "Not now": hide the nudge until tomorrow
//   backup:navStoredFor      { ticketNumber }       the backups for one ticket, and this PC's name
//   backup:navCount          { id } | { stamp, job } count a file backup on the NAS against its manifest
//   backup:navDeleteStored   { ids }                delete listed backups that are past their delete-by date
//   backup:navRegisterRemove { id }                 remove a register entry that is no longer on the NAS
//   backup:navOpenStored     { id, item? }          open the job folder (or one folder of it) in Explorer
//   backup:restoreAccounts   (no arguments)         the Windows accounts on this PC and free space on C:
//   backup:restoreCheck      { id, map, items, ... } compare a backup with this PC (copies nothing)
//   backup:restoreCopy       { id, map, items, keepOlder, scan } copy and count
//   backup:restoreOpenAccount { name }              open an account's folder on this PC
//
// The page names backups by the ids of main's last list, never by a path. Every
// handler returns { ok: true, data } or { ok: false, error }.
// PRIVACY: the job folder names (customer names), account names and file names
// go to the page only; the log gets counts.

const os = require('node:os');
const path = require('node:path');
const storedNas = require('./stored-nas');
const restoreNas = require('./restore-nas');

function register(ipcMain, deps) {
  const { getDataDir, settings, tmLog, shell, safe, backupProgress } = deps;
  // Restore files writes to this PC's drive, so it waits while a boot repair
  // has a boot partition open (main's bootRepairRefusal; null when nothing runs).
  const diskBusy = () => { try { return typeof deps.diskBusy === 'function' ? deps.diskBusy() : null; } catch { return null; } };
  const thisPcName = () => String(process.env.COMPUTERNAME || os.hostname() || '');
  const stored = storedNas.create({
    registerFile: () => path.join(getDataDir(), 'backup-register.json'),
    nudgeFile: () => path.join(getDataDir(), 'backup-nudge.json'),
    keepDays: async () => (await settings.getBackupPublic()).keepDays,
  });
  const restorer = restoreNas.create({ stored });
  const nasGb = (b) => (Math.round(((Number(b) || 0) / 1073741824) * 10) / 10) + ' GB';
  const storedLog = (what, res) => {
    if (!res) return;
    if (!res.configured) return;
    if (!res.reachable) { tmLog('backup', what, 'NAS not reached', (res.registerDue || []).length + ' due in the register'); return; }
    tmLog('backup', what, 'ok', res.rows.filter((r) => r.due).length + ' due, ' + res.rows.length + ' stored');
  };

  ipcMain.handle('backup:navListStored', safe(async (_evt, args) => {
    const startup = !!(args && args.reason === 'startup');
    const data = startup ? await stored.startup() : await stored.list({});
    if (!(startup && data.skipped)) storedLog(startup ? 'stored list (start-up)' : 'stored list', data);
    return { ok: true, data };
  }));

  ipcMain.handle('backup:navNudgeHide', safe(async () => ({ ok: true, data: stored.nudgeHide() })));

  ipcMain.handle('backup:navStoredFor', safe(async (_evt, args) => {
    const n = String((args && args.ticketNumber) == null ? '' : args.ticketNumber).trim();
    if (!/^\d{1,12}$/.test(n)) return { ok: false, error: 'Type a ticket number (digits only).' };
    const data = await stored.list({ ticketNumber: n });
    if (data.configured && data.reachable) tmLog('backup', 'stored for ticket', 'ok', data.rows.length + ' found');
    // This PC's name, so the page can tell a backup taken on another PC.
    data.thisPc = String(thisPcName());
    return { ok: true, data };
  }));

  ipcMain.handle('backup:navCount', safe(async (_evt, args) => {
    const a = args || {};
    let data;
    if (typeof a.id === 'string') data = await stored.count(a.id, backupProgress);
    else {
      const job = (a.job && typeof a.job === 'object') ? a.job : {};
      data = await stored.countTaken({ ticketNumber: job.ticketNumber, customerName: job.customerName }, String(a.stamp || ''), thisPcName(), backupProgress);
    }
    tmLog('backup', 'count on NAS', data.matched ? 'matches' : 'does not match', data.files + ' files in the manifest');
    return { ok: true, data };
  }));

  ipcMain.handle('backup:navDeleteStored', safe(async (_evt, args) => {
    const ids = (args && Array.isArray(args.ids)) ? args.ids : [];
    if (!ids.length) return { ok: false, error: 'Tick at least one backup to delete.' };
    const data = await stored.del(ids, backupProgress);
    const freed = data.deleted.reduce((s, x) => s + (Number(x.bytes) || 0), 0);
    tmLog('backup', 'delete stored', data.failed.length ? 'partly' : 'ok', data.deleted.length + ' deleted, ' + data.failed.length + ' not deleted, ' + nasGb(freed));
    if (data.registerProblem) tmLog('backup', 'register', 'failed', 'not marked deleted');
    return { ok: true, data };
  }));

  ipcMain.handle('backup:navRegisterRemove', safe(async (_evt, args) => {
    const data = stored.registerRemove(String((args && args.id) || ''));
    tmLog('backup', 'register', data.removed ? 'entry removed' : 'nothing removed', '1 not on the NAS');
    return { ok: true, data };
  }));

  // Opens the job folder (or one folder of a file backup) on the NAS in
  // Explorer. The path is built here from main's list; Explorer asks for the
  // NAS login itself when the share is not connected.
  ipcMain.handle('backup:navOpenStored', safe(async (_evt, args) => {
    const a = args || {};
    const p = await stored.folderPath(String(a.id || ''), typeof a.item === 'string' ? a.item : null);
    if (!p) return { ok: false, error: 'That backup is not in the list any more. Read the list again.' };
    const err = await shell.openPath(p);
    if (err) return { ok: false, error: 'The folder could not be opened. Check the NAS is reachable, then try again.' };
    return { ok: true, data: true };
  }));

  ipcMain.handle('backup:restoreAccounts', safe(async () => ({ ok: true, data: await restorer.listAccounts() })));

  ipcMain.handle('backup:restoreCheck', safe(async (_evt, args) => {
    const data = await restorer.check(args || {}, backupProgress);
    tmLog('backup', 'restore check', 'ok', data.newC + ' to copy, ' + data.same + ' same, ' + data.newerPc + ' newer here, ' + nasGb(data.needBytes));
    return { ok: true, data };
  }));

  ipcMain.handle('backup:restoreCopy', safe(async (_evt, args) => {
    { const busy = diskBusy(); if (busy) return busy; }
    let data;
    try { data = await restorer.copy(args || {}, backupProgress); }
    catch (e) { tmLog('backup', 'restore', 'failed', 'stopped'); throw e; }
    tmLog('backup', 'restore', data.allThere ? 'count matches' : 'count does not match', data.total + ' of ' + data.expected + ' files' + (data.scan.ran ? (data.scan.threats ? ', scan found threats' : ', scan clean') : ''));
    return { ok: true, data };
  }));

  ipcMain.handle('backup:restoreOpenAccount', safe(async (_evt, args) => {
    const p = restorer.accountFolder(String((args && args.name) || ''));
    if (!p) return { ok: false, error: 'That account is not on this PC.' };
    const err = await shell.openPath(p);
    if (err) return { ok: false, error: 'The folder could not be opened.' };
    return { ok: true, data: true };
  }));

  // For main's job checks: a restore is busy from the moment it is accepted,
  // before its PowerShell has started (it reads the NAS login first).
  return { restoreBusy: () => restorer.isBusy() };
}

module.exports = { register };
