'use strict';
// IPC for Settings > Data on this stick.
//
//   stickdata:summary  (no arguments)          counts, dates and sizes per store
//   stickdata:delete   { id, olderThanDays }   id: a store id or 'all-jobs';
//                                              olderThanDays: whole number 0-3650 (0 = all)
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// The renderer never sends a path or a file name, only a store id from the
// fixed table in stickdata.js and a number of days. Every delete is put to
// the technician in a native dialog built here (the page cannot skip it),
// naming the store in plain words and how many items go.
//
// Nothing about the items reaches the page or the log: the summary carries
// counts, dates and sizes only, and the log says "deleted N from <store id>".
// The connected-services line says only whether each key is saved.
//
// Start-up clean-up (pruneAfterShow) runs once the window is on screen, never
// throws, and logs counts only.

const stick = require('./stickdata');

const state = { deps: null, busy: false };

const BUSY = { ok: false, error: 'The app is still deleting from the stick. Wait a moment, then try again.' };
const BAD = { ok: false, error: 'That delete request was not understood, so nothing was deleted. Close Settings, open it again and try once more.' };
const NO_DIALOG = { ok: false, error: 'The app could not ask you to confirm, so nothing was deleted. Restart TM Toolset and try again.' };
const CANCELLED = { ok: false, cancelled: true, error: 'Cancelled. Nothing was deleted.' };
const CLOCK_WRONG = 'This PC’s clock looks wrong, so the app cannot tell how old the guided job records are and none can be deleted by age. Nothing was deleted. Set the date and time in Windows, or enter 0 to delete them all.';
const READ_FAIL = 'The data on this stick could not be read. Check the USB stick is still plugged in, then open this page again.';

function dataDir(d) { try { return typeof d.getDataDir === 'function' ? d.getDataDir() : String(d.getDataDir || ''); } catch { return ''; } }
function hooksOf(d) { return { pcbStore: d.pcbStore, jobsStore: d.jobsStore, checklistSerial: d.checklistSerial, historySerial: d.historySerial, scamStore: d.scamStore }; }
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const plural = (n, id) => n.toLocaleString('en-GB') + ' ' + stick.storeName(id, n);

// Whether each key is saved. Never the value.
async function services(settings) {
  const out = [];
  const add = async (id, fn, key) => {
    try { if (settings && typeof settings[fn] === 'function') { const p = await settings[fn](); out.push({ id, saved: !!(p && p[key]) }); } } catch { /* leave it out */ }
  };
  await add('syncro', 'getPublic', 'hasToken');
  await add('emsisoft', 'getEmsisoftPublic', 'hasKey');
  await add('ebay', 'getEbayPublic', 'hasKeys');
  await add('target', 'getTargetPublic', 'hasKeys');
  await add('github', 'getGithubPublic', 'hasToken');
  await add('nas', 'getBackupPublic', 'hasPassword');
  await add('claude', 'getClaudePublic', 'hasKey');
  return out;
}

function register(ipcMain, deps) {
  const d = deps || {};
  state.deps = d;
  const log = typeof d.tmLog === 'function' ? d.tmLog : () => {};

  ipcMain.handle('stickdata:summary', async () => {
    try {
      const r = await stick.summaryAll(dataDir(d), hooksOf(d));
      if (r.failed || r.skipped) log('stickdata', 'summary', 'partial', r.failed + ' store(s) unreadable, ' + r.skipped + ' link(s) skipped');
      // `unreadable` is sent only for a list that could not be read.
      const items = r.items.map((i) => Object.assign({ id: i.id, count: i.count, oldest: iso(i.oldest), newest: iso(i.newest), bytes: i.bytes, keepDays: i.keepDays, dueSoon: i.dueSoon }, i.unreadable === true ? { unreadable: true } : {}));
      return { ok: true, data: { items, services: await services(d.settings) } };
    } catch {
      log('stickdata', 'summary', 'failed');
      return { ok: false, error: READ_FAIL };
    }
  });

  ipcMain.handle('stickdata:delete', async (_evt, args) => {
    const a = (args && typeof args === 'object' && !Array.isArray(args)) ? args : null;
    const id = a && typeof a.id === 'string' ? a.id : '';
    const days = a ? stick.validDays(a.olderThanDays) : null;
    if (!(id === 'all-jobs' || stick.STORE_IDS.includes(id)) || days === null) return BAD;
    if (typeof d.askDestructive !== 'function') return NO_DIALOG;
    if (state.busy) return BUSY;
    state.busy = true;
    try {
      const dir = dataDir(d);
      const hooks = hooksOf(d);
      const ids = id === 'all-jobs' ? stick.ALL_JOBS : [id];
      const counts = [];
      let unread = 0;
      let clockWrong = false; // a store that will not age anything on this PC's clock (guided jobs)
      for (const s of ids) {
        let n = 0;
        try { const c = await stick.countToRemoveDetail(dir, s, days, hooks); n = c.count; if (c.clockWrong) clockWrong = true; } catch { n = 0; unread++; }
        if (n > 0) counts.push([s, n]);
      }
      const total = counts.reduce((x, c) => x + c[1], 0);
      // A list that could not be read is never reported as "nothing to delete".
      if (!total && unread) { log('stickdata', 'delete', 'failed', unread + ' store(s) unreadable'); return { ok: false, error: READ_FAIL }; }
      // Nothing can go because the clock is not believable: say so, not "nothing is older".
      if (!total && clockWrong) { log('stickdata', 'delete', 'refused', 'clock looks wrong'); return { ok: false, clock: true, error: CLOCK_WRONG }; }
      if (!total) return { ok: true, data: { removed: 0, nothing: true } };

      let message, detail;
      const older = days === 0 ? '' : ' older than ' + days + (days === 1 ? ' day' : ' days');
      if (id === 'all-jobs') {
        message = 'Delete everything about jobs and customers from this USB stick?';
        detail = counts.map((c) => plural(c[1], c[0])).join('\n') +
          (days ? '\n\nOnly items' + older + ' are deleted.' : '') +
          '\n\nKept: your settings, saved keys, tools, the register of NAS backups, your feedback notes, parts search history, power signatures and unpacked BIOS packages. This cannot be undone.';
      } else {
        message = 'Delete ' + plural(total, id) + ' from this USB stick?';
        detail = (days === 0 ? 'That is everything in this list.' : 'Only those' + older + '.') + ' This cannot be undone.';
        if (id === 'backup-register') detail += '\n\nThis register is the only record of which customer backups are on the NAS and when each should be deleted. Note any that are still due first.';
        if (id === 'settings-copies') detail += '\n\nYour current settings and saved keys are not affected.';
      }
      if (clockWrong) detail += '\n\nGuided job records are left as they are: this PC’s clock looks wrong, so their age cannot be trusted.';
      if (unread) detail += '\n\nSome lists could not be read, so they are left as they are.';
      let yes = false;
      try { yes = await d.askDestructive(message, detail, 'Delete'); } catch { return NO_DIALOG; }
      if (yes !== true) return CANCELLED;

      let removed = 0, failed = 0;
      for (const [s] of counts) {
        try {
          const r = await stick.remove(dir, s, days, hooks);
          removed += r.removed;
          log('stickdata', 'deleted ' + r.removed + ' from ' + s, 'ok');
        } catch {
          failed++;
          log('stickdata', 'delete from ' + s, 'failed');
        }
      }
      if (failed && !removed) return { ok: false, error: 'Nothing could be deleted. Check the USB stick is plugged in and not write-protected, then try again.' };
      // A list that could not be read counts as not deleted, so the page says so.
      return { ok: true, data: { removed, failed: failed + unread } };
    } finally {
      state.busy = false;
    }
  });
}

// Start-up clean-up with the keep periods in stickdata.js. Never throws.
async function pruneNow() {
  const d = state.deps;
  if (!d || state.busy) return { removed: 0, failed: 0 };
  const log = typeof d.tmLog === 'function' ? d.tmLog : () => {};
  state.busy = true;
  try {
    const r = await stick.prune(dataDir(d), hooksOf(d));
    for (const id of Object.keys(r.byStore)) log('stickdata', 'deleted ' + r.byStore[id] + ' from ' + id, 'start-up');
    if (r.failed) log('stickdata', 'start-up clean-up', 'failed', r.failed + ' store(s)');
    return { removed: r.removed, failed: r.failed };
  } catch {
    try { log('stickdata', 'start-up clean-up', 'failed', '1 error'); } catch { /* ignore */ }
    return { removed: 0, failed: 1 };
  } finally {
    state.busy = false;
  }
}

// Wait until the window is on screen, then a few seconds more, so the
// clean-up never delays it. getWin() returns the main window (or null).
function pruneAfterShow(getWin, delayMs) {
  const wait = Number.isFinite(delayMs) ? delayMs : 5000;
  let started = false;
  const go = () => { if (started) return; started = true; const t = setTimeout(() => { pruneNow().catch(() => {}); }, wait); if (t && t.unref) t.unref(); };
  setImmediate(() => {
    try {
      const w = typeof getWin === 'function' ? getWin() : null;
      if (w && typeof w.isVisible === 'function' && !w.isDestroyed() && !w.isVisible()) w.once('show', go);
      else go();
    } catch { go(); }
  });
}

module.exports = { register, pruneAfterShow, pruneNow };
