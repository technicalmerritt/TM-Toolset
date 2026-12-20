'use strict';
// IPC for "Save this PC to Syncro" on the Information tab and the Apple devices tab.
//
//   syncro:findAssets  { ticketId, serial }
//       -> { serialKnown, sameCustomer: [{ id, name, updatedAt, linked, managed }], otherCustomerCount, ticketCustomerId }
//   syncro:saveAsset   { ticketId, expectCustomerId?, assetId?, name, assetTypeId | assetTypeName, serial, properties,
//                        checkedOther, createUnchecked, confirmedManaged, kind }
//       -> { assetId, created, updated, linked, linkSkipped, warning }
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// The renderer sends a ticket id, never a customer: main reads the ticket's
// customer from Syncro (syncro.js findTicketAssets / saveTicketAsset). Another
// customer's asset is only ever counted. Nothing is written to the stick, and
// log lines hold the asset id, the ticket id and whether it was created or
// updated, nothing else.

const MAX_PROPS = 40;
const MAX_PROP_KEY = 100;
const MAX_PROP_VALUE = 500;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function register(ipcMain, deps) {
  const settings = deps.settings;
  const syncro = deps.syncro;
  const syncroAgent = deps.syncroAgent || require('./syncro-agent');
  const log = typeof deps.tmLog === 'function' ? deps.tmLog : () => {};
  // Scam recovery: while a scam job is open on this PC, Syncro writes are refused (null: go ahead).
  const scamGate = typeof deps.scamGate === 'function' ? deps.scamGate : async () => null;
  // A PC saved: the "this PC" check (syncro-thispc-ipc.js) must not answer from its old copy.
  const pcSaved = typeof deps.onPcSaved === 'function' ? deps.onPcSaved : () => require('./syncro-thispc-ipc').forget();

  const NOT_SET = { ok: false, error: 'Syncro is not set up yet. Add your subdomain and API token in Settings, then try again.' };
  const NO_TICKET = { ok: false, error: 'No ticket is set. Pick the ticket in the top bar first.' };
  const BUSY = { ok: false, error: 'The app is still saving to this ticket. Wait a moment, then try again.' };
  const busy = new Set(); // ticket ids with a save in flight

  async function creds() {
    const got = (await settings.getForApi()) || {};
    if (!got.subdomain || !got.token) return null;
    return { subdomain: got.subdomain, token: got.token };
  }

  const ticketIdOf = (a) => ((typeof a.ticketId === 'string' || typeof a.ticketId === 'number') ? syncro.cleanId(a.ticketId) : '');

  // One line of text, control characters removed, trimmed and capped.
  function line(v, max) {
    if (typeof v !== 'string' && typeof v !== 'number') return '';
    return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }

  // A serial the app can search on: 4 to 100 characters and not a placeholder.
  function serialOf(v) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length < 4 || s.length > 100 || /[\u0000-\u001f\u007f]/.test(s)) return '';
    return syncroAgent.meaningfulSerial(s) ? s : '';
  }

  // At most 40 keys; keys and values are text (numbers and true/false become text);
  // anything else is left out. Values are capped at 500 characters.
  function propsOf(v) {
    if (v == null) return { ok: true, props: {} };
    if (typeof v !== 'object' || Array.isArray(v)) return { ok: false };
    const keys = Object.keys(v);
    if (keys.length > MAX_PROPS) return { ok: false };
    const props = {};
    for (const k of keys) {
      const key = line(k, MAX_PROP_KEY);
      if (!key || BAD_KEYS.has(key)) continue;
      const raw = v[k];
      if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') continue;
      const val = line(String(raw), MAX_PROP_VALUE);
      if (val) props[key] = val;
    }
    return { ok: true, props };
  }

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

  const out = (r) => (r && r.ok ? { ok: true, data: r.data } : { ok: false, error: (r && r.error) || 'Syncro did not answer. Try again.' });

  ipcMain.handle('syncro:findAssets', wrap('syncro:findAssets', async (c, a) => {
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    const serial = serialOf(a.serial);
    // No usable serial: nothing to search on, so no request is made at all.
    if (!serial) return { ok: true, data: { serialKnown: false, sameCustomer: [], otherCustomerCount: 0, ticketCustomerId: null } };
    return out(await syncro.findTicketAssets({ subdomain: c.subdomain, token: c.token, ticketId: id, serial }));
  }));

  ipcMain.handle('syncro:saveAsset', wrap('syncro:saveAsset', async (c, a) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const id = ticketIdOf(a);
    if (!id) return NO_TICKET;
    let assetId = '';
    if (a.assetId != null && a.assetId !== '') {
      assetId = (typeof a.assetId === 'string' || typeof a.assetId === 'number') ? syncro.cleanId(a.assetId) : '';
      if (!assetId) return { ok: false, error: 'That asset number is not valid. Close this window, open it again and choose again. Nothing was saved.' };
    }
    const name = line(a.name, 200);
    if (!name) return { ok: false, error: 'Enter a name for the asset, then try again.' };
    const serial = serialOf(a.serial);
    // A serial that cannot be searched on is still sent when it is a placeholder
    // ("Default string", "To be filled by O.E.M."), as before. One that looks real but
    // could not be searched (too long, or with control characters) is left out, so an
    // asset is never created with a real serial number that was not checked first.
    const cleaned = typeof a.serial === 'string' ? line(a.serial, 101) : '';
    const rawSerial = !serial && cleaned && cleaned.length <= 100 && !syncroAgent.meaningfulSerial(cleaned) ? cleaned : '';
    // The customer the dialog named. Only a check: the customer still comes from the
    // ticket in Syncro, and the save is refused when the two differ.
    let expectCustomerId = '';
    if (a.expectCustomerId != null && a.expectCustomerId !== '') {
      expectCustomerId = (typeof a.expectCustomerId === 'string' || typeof a.expectCustomerId === 'number') ? syncro.cleanId(a.expectCustomerId) : '';
      if (!expectCustomerId) return { ok: false, error: 'The customer in the top bar is not valid. Load the ticket again, then try again. Nothing was saved.' };
    }
    let assetTypeId = '';
    let assetTypeName = '';
    if (!assetId) {
      if (a.assetTypeId != null && a.assetTypeId !== '') {
        assetTypeId = (typeof a.assetTypeId === 'string' || typeof a.assetTypeId === 'number') ? syncro.cleanId(a.assetTypeId) : '';
        if (!assetTypeId) return { ok: false, error: 'Choose an asset type, then try again.' };
      } else {
        assetTypeName = line(a.assetTypeName, 100);
        if (!assetTypeName) return { ok: false, error: 'Choose or type an asset type, then try again.' };
      }
    }
    const p = propsOf(a.properties);
    if (!p.ok) return { ok: false, error: 'The details to save were not in the expected form, so nothing was sent. Close this window and try again.' };
    const kind = a.kind === 'device' ? 'device' : 'pc';

    if (busy.has(id)) return BUSY;
    busy.add(id);
    try {
      const r = await syncro.saveTicketAsset({
        subdomain: c.subdomain, token: c.token, ticketId: id, expectCustomerId,
        assetId, name, assetTypeId, assetTypeName,
        // A placeholder serial is sent as before (create only); it is never searched on.
        serial: serial || rawSerial, serialKnown: !!serial,
        properties: p.props,
        checkedOther: a.checkedOther === true,
        createUnchecked: a.createUnchecked === true,
        confirmedManaged: a.confirmedManaged === true,
        kind,
      });
      if (r && r.ok) {
        const d = r.data;
        log('syncro', 'asset saved', (d.assetId ? 'asset #' + d.assetId : 'asset') + ', ticket #' + id + ', ' + (d.updated ? 'updated' : 'created'), d.linked ? 'linked' : (d.linkSkipped ? 'link skipped' : 'not linked'));
        if (kind === 'pc') { try { pcSaved(); } catch { /* the check refreshes on its own within minutes */ } }
        return { ok: true, data: { assetId: d.assetId, created: !!d.created, updated: !!d.updated, linked: !!d.linked, linkSkipped: !!d.linkSkipped, warning: d.warning || '' } };
      }
      const res = out(r);
      if (r && r.managed) res.managed = true;
      return res;
    } finally {
      busy.delete(id);
    }
  }));
}

module.exports = { register };
