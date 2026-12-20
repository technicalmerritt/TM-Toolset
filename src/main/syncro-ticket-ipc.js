'use strict';
// IPC for the ticket panel and the labour timer in the top bar.
//
//   syncro:ticketDetail     { ticketId }                  what the panel shows
//   syncro:ticketHistory    { ticketId }                  other jobs for the ticket's customer
//   syncro:ticketStatuses   (no arguments)                the account's own status names
//   syncro:setTicketStatus  { ticketId, status }          status must be one of those names
//   syncro:timerState       { ticketId }                  is a timer live on the ticket, since when
//   syncro:timerStart       { ticketId }
//   syncro:timerStop        { ticketId, minutes, notes, billable }
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// The renderer only ever sends a ticket id (plus the status, minutes, note and
// billable tick). The customer, the timer and the list of allowed statuses are
// always read from Syncro here. The timer itself lives in Syncro: nothing is
// written to the stick, and the only things kept in memory are the status
// names, the "charge when a timer stops" setting and the token's own user id.
//
// Logging: ticket ids and minutes only. Never names, notes or status text.

const crypto = require('crypto');

function register(ipcMain, deps) {
  const settings = deps.settings;
  const syncro = deps.syncro;
  const log = typeof deps.tmLog === 'function' ? deps.tmLog : () => {};
  // Scam recovery: while a scam job is open on this PC, Syncro writes are refused (null: go ahead).
  const scamGate = typeof deps.scamGate === 'function' ? deps.scamGate : async () => null;

  const NOT_SET = { ok: false, error: 'Syncro is not set up yet. Add your subdomain and API token in Settings, then try again.' };
  const BUSY = { ok: false, error: 'The app is still working on the last timer request for this ticket. Wait a moment, then try again.' };

  // Kept for the run, and dropped when the Syncro account in Settings changes.
  let cache = { key: '', statuses: null, charge: null, userId: '' };
  const busy = new Set(); // ticket ids with a timer start or stop in flight

  async function creds() {
    const got = (await settings.getForApi()) || {};
    if (!got.subdomain || !got.token) return null;
    const key = String(syncro.syncroHost(got.subdomain) || '') + ':' +
      crypto.createHash('sha256').update(String(got.token)).digest('hex').slice(0, 16);
    if (cache.key !== key) cache = { key, statuses: null, charge: null, userId: '' };
    return { subdomain: got.subdomain, token: got.token };
  }

  async function statusList(c) {
    if (cache.statuses) return { ok: true, statuses: cache.statuses };
    const r = await syncro.ticketSettings(c);
    if (!r.ok) return { ok: false, error: r.error };
    cache.statuses = r.data.statuses.slice();
    cache.charge = r.data.chargeTimersByDefault;
    return { ok: true, statuses: cache.statuses };
  }

  // The technician the token belongs to. Not knowing is allowed: every live
  // timer on the ticket is then treated as a possible match.
  async function myUserId(c) {
    if (cache.userId) return cache.userId;
    try {
      const r = await syncro.currentUserId(c);
      if (r && r.ok) cache.userId = r.data.userId;
    } catch { /* leave unknown */ }
    return cache.userId;
  }

  // A ticket id from the renderer: a whole number (or digits as text) and nothing else.
  const NO_TICKET = { ok: false, error: 'No ticket is set. Pick the ticket in the top bar first.' };
  const ticketIdOf = (a) => ((typeof a.ticketId === 'string' || typeof a.ticketId === 'number') ? syncro.cleanId(a.ticketId) : '');

  const out = (r) => (r && r.ok ? { ok: true, data: r.data } : { ok: false, error: (r && r.error) || 'Syncro did not answer. Try again.' });

  // Each channel below is registered by name in its own handle call, so the
  // preload-against-handlers check can see it.
  function wrap(channel, fn) {
    return async (_evt, args) => {
      try {
        const c = await creds();
        if (!c) return NOT_SET;
        return await fn(c, (args && typeof args === 'object' && !Array.isArray(args)) ? args : {});
      } catch (e) {
        log('syncro', channel.replace('syncro:', ''), 'failed', (e && e.code) || '');
        return { ok: false, error: 'Something went wrong in the app. Nothing more was sent to Syncro. Try again.' };
      }
    };
  }

  ipcMain.handle('syncro:ticketDetail', wrap('syncro:ticketDetail', async (c, a) => {
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    return out(await syncro.ticketDetail({ subdomain: c.subdomain, token: c.token, ticketId: id }));
  }));

  // Only the ticket id is read from the request. A customer id sent by the renderer is ignored.
  ipcMain.handle('syncro:ticketHistory', wrap('syncro:ticketHistory', async (c, a) => {
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    return out(await syncro.ticketHistory({ subdomain: c.subdomain, token: c.token, ticketId: id }));
  }));

  ipcMain.handle('syncro:ticketStatuses', wrap('syncro:ticketStatuses', async (c) => {
    const r = await statusList(c);
    return r.ok ? { ok: true, data: { statuses: r.statuses.slice() } } : { ok: false, error: r.error };
  }));

  ipcMain.handle('syncro:setTicketStatus', wrap('syncro:setTicketStatus', async (c, a) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    const list = await statusList(c);
    if (!list.ok) return { ok: false, error: list.error };
    const r = await syncro.setTicketStatus({ subdomain: c.subdomain, token: c.token, ticketId: id, status: a.status, allowed: list.statuses });
    if (r.ok) log('syncro', 'status changed', 'ticket #' + id, '');
    return out(r);
  }));

  ipcMain.handle('syncro:timerState', wrap('syncro:timerState', async (c, a) => {
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    const userId = await myUserId(c);
    const r = await syncro.timerState({ subdomain: c.subdomain, token: c.token, ticketId: id, userId });
    if (!r.ok) return out(r);
    // Does stopping a timer add a charge? true, false, or null when Syncro did not say.
    let charges = null;
    try { const s = await statusList(c); if (s.ok) charges = cache.charge; } catch { charges = null; }
    return { ok: true, data: Object.assign({}, r.data, { chargesOnStop: charges }) };
  }));

  async function locked(id, fn) {
    if (busy.has(id)) return BUSY;
    busy.add(id);
    try { return await fn(); } finally { busy.delete(id); }
  }

  ipcMain.handle('syncro:timerStart', wrap('syncro:timerStart', async (c, a) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    return locked(id, async () => {
      const userId = await myUserId(c);
      const r = await syncro.timerStart({ subdomain: c.subdomain, token: c.token, ticketId: id, userId });
      if (r.ok && !r.data.already) log('syncro', 'timer started', 'ticket #' + id, '');
      return out(r);
    });
  }));

  ipcMain.handle('syncro:timerStop', wrap('syncro:timerStop', async (c, a) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    return locked(id, async () => {
      const userId = await myUserId(c);
      const r = await syncro.timerStop({ subdomain: c.subdomain, token: c.token, ticketId: id, minutes: a.minutes, notes: a.notes, billable: a.billable, userId });
      if (r.ok) {
        const m = r.data.minutes == null ? r.data.asked : r.data.minutes;
        log('syncro', 'timer stopped', 'ticket #' + id, m + ' min' + (r.data.warning ? ', needs checking in Syncro' : ''));
      }
      return out(r);
    });
  }));
}

module.exports = { register };
