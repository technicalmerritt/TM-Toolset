'use strict';
// IPC for "is this PC already in Syncro, and which open ticket is it here for?"
//
// One channel, 'syncro:thisPc', and it takes NO arguments: main reads this PC's
// serial number itself, so the page cannot use the channel to search Syncro for
// other machines or customers. The decision rules live in syncro-thispc.js.
//
// Privacy: the answer (which includes customer names for the ticket picker) is
// kept in main memory for a few minutes and never written to disk. The log line
// records counts only.

const syncroThisPc = require('./syncro-thispc');

const CACHE_OK_MS = 5 * 60 * 1000; // a good answer is reused for this long
const CACHE_SHORT_MS = 30 * 1000;  // a failure or "no usable serial" is not retried sooner than this

const EMPTY = () => ({ serialKnown: false, assets: [], openTickets: [], via: '' });

// Called when this PC has just been saved to Syncro (syncro-asset-ipc.js): the answer
// kept in memory may now be wrong, so the next lookup asks Syncro again.
const forgetters = new Set();
function forget() { for (const f of forgetters) { try { f(); } catch { /* ignore */ } } }

function register(ipcMain, deps) {
  const { syncro, syncroAgent, settings } = deps;
  const tmLog = typeof deps.tmLog === 'function' ? deps.tmLog : () => {};
  const now = typeof deps.now === 'function' ? deps.now : Date.now;

  let identity = null; // this PC's { serial, hostnames }, kept for the run once a real serial is read
  let cached = null;   // { at, ttl, host, result }
  let running = null;  // { host, promise }: one lookup at a time, shared by every caller
  let epoch = 0;       // bumped by forget(): a lookup started before it is not kept or shared
  forgetters.add(() => { epoch++; cached = null; running = null; });

  async function readIdentity() {
    if (identity) return identity;
    let ident = null;
    try { ident = await syncroAgent.thisPcIdentity(); } catch { ident = null; }
    ident = { serial: String((ident && ident.serial) || '').trim(), hostnames: (ident && ident.hostnames) || [] };
    // Only a real serial is kept: an empty one may just be a slow start, so it is read again next time.
    if (syncroAgent.meaningfulSerial(ident.serial)) identity = ident;
    return ident;
  }

  async function lookup(subdomain, token) {
    const ident = await readIdentity();
    const res = await syncroThisPc.lookup({
      identity: ident,
      searchAssets: (query) => syncro.searchAssets({ subdomain, token, query }),
      listTickets: (arg) => {
        const a = arg || {};
        return a.assetSerial
          ? syncro.listOpenTickets({ subdomain, token, assetSerial: a.assetSerial })
          : syncro.listOpenTickets({ subdomain, token, customerId: a.customerId });
      },
    });
    if (!res || !res.ok) {
      const auth = !!(res && res.authError);
      tmLog('syncro', 'this-pc lookup', 'failed', auth ? 'token refused' : 'no answer from Syncro');
      return {
        ok: false,
        authError: auth,
        error: auth
          ? 'Syncro refused the API token while looking up this PC. In Syncro, give the token the "Assets - List/Search" permission, then start TM Toolset again.'
          : 'This PC could not be looked up in Syncro, so the customer check is off for now. Check the internet connection. TM Toolset tries again when you load a ticket.',
      };
    }
    const d = res.data || EMPTY();
    if (!d.serialKnown) tmLog('syncro', 'this-pc lookup', 'skipped', 'no usable serial number');
    else tmLog('syncro', 'this-pc lookup', 'ok', 'assets ' + d.assets.length + ', open tickets ' + d.openTickets.length + (d.via ? ', by ' + d.via : ''));
    return { ok: true, data: { configured: true, serialKnown: !!d.serialKnown, assets: d.assets, openTickets: d.openTickets, via: d.via || '' } };
  }

  ipcMain.handle('syncro:thisPc', async () => {
    try {
      let creds = null;
      try { creds = await settings.getForApi(); } catch { creds = null; }
      const subdomain = (creds && creds.subdomain) || '';
      const token = (creds && creds.token) || '';
      // Not set up: say so quietly. Nothing is read from this PC and nothing is sent.
      if (!subdomain || !token) return { ok: true, data: Object.assign({ configured: false }, EMPTY()) };
      const host = syncro.syncroHost(subdomain) || '';

      if (cached && cached.host === host && now() - cached.at < cached.ttl) return cached.result;
      if (running && running.host === host) return await running.promise;

      const job = { host, promise: null };
      const mine = epoch;
      job.promise = lookup(subdomain, token).then((result) => {
        const good = !!(result && result.ok && result.data && result.data.serialKnown);
        if (mine === epoch) cached = { at: now(), ttl: good ? CACHE_OK_MS : CACHE_SHORT_MS, host, result };
        return result;
      }).finally(() => { if (running === job) running = null; });
      running = job;
      return await job.promise;
    } catch (e) {
      tmLog('syncro', 'this-pc lookup', 'failed', (e && e.code) || 'error');
      return { ok: false, authError: false, error: 'This PC could not be looked up in Syncro, so the customer check is off for now. Close TM Toolset and open it again.' };
    }
  });
}

module.exports = { register, forget, CACHE_OK_MS, CACHE_SHORT_MS };
