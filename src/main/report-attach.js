'use strict';
// Add the saved customer report PDF to a Syncro ticket's Attachments.
//
// Syncro's API cannot take a file for a ticket; it can only collect one from a
// link (POST /tickets/{id}/attach_file_url). So, for each report:
//   1. the ticket number is turned into the ticket id (the usual lookup);
//   2. the PDF (under 20 MB) goes into the app's own OneDrive folder under a
//      random name: PUT /me/drive/special/approot:/<uuid>.pdf:/content
//      (conflictBehavior=fail). The name never holds the customer or ticket;
//   3. Graph gives a short-lived pre-authenticated download link for it;
//   4. Syncro is asked to collect it, named TM-Report-<ticket>-<yyyymmdd-hhmm>.pdf;
//   5. the ticket is read every 15 seconds for up to 5 minutes until the file
//      shows (same name, or one more attachment than before);
//   6. the OneDrive copy is deleted for good (permanentDelete, or DELETE when
//      that is refused), whatever happened, in a finally. If the upload's
//      answer was lost, the random name is looked up so a stored copy goes too.
// Before anything leaves the PC, the PDF's bytes must still match the SHA-256
// main recorded when it saved them (report-ipc), so only that PDF is sent.
// Nothing is ever retried by itself: a slow success plus a retry would give
// two copies. The one exception is Syncro's rate limit (HTTP 429): that is a
// refusal, so after waiting a minute the same request is made once more.
// Try again first reads the ticket for the name sent last time (also after a
// 5xx from Syncro, which does not prove the file wasn't taken).
// No sharing link is made. The download link, tokens and the customer's name
// never reach the renderer or the log; the log gets step names and HTTP
// status only.

const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { MsError } = require('./ms-auth');

const MAX_BYTES = 20 * 1024 * 1024;
const POLL_MS = 15000;
const POLL_MAX_MS = 5 * 60 * 1000;
const RATE_WAIT_MS = 60000;
const SWEEP_AGE_MS = 15 * 60 * 1000;
const SYNCRO_TIMEOUT_MS = 30000;
const TEST_BASE_RE = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;
const TEMP_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf$/i;
const ID_RE = /^[A-Za-z0-9!._-]{1,200}$/;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const MSG = {
  offline: 'The report was saved, but it couldn’t be added to the Syncro ticket because this PC isn’t online. Connect to the internet and click Try again, or add the PDF to the ticket by hand.',
  tooLarge: 'This report is too large for Syncro (over 20 MB). Add it to the ticket by hand.',
  syncroAuth: 'Syncro refused the request. Check the API token in Settings has ‘Tickets - Edit’ and ‘Tickets - View Details’ and hasn’t expired.',
  syncroBusy: 'Syncro is busy. Click Try again in a minute.',
  syncroSetup: 'Syncro isn’t set up, so the PDF can’t be added. Add the subdomain and API token in Settings → Connections.',
  notCollected: 'Syncro didn’t pick up the report within 5 minutes. It may still appear. Refresh the ticket in Syncro. If it isn’t there, add the PDF by hand.',
  noPdf: 'Save this report as a PDF first, so the right PDF goes on the ticket.',
  pdfGone: 'The saved PDF could not be found. It may have been moved or deleted. Save it again, then click Try again.',
  pdfChanged: 'The saved PDF has been changed since TM Toolset saved it, so it wasn’t sent. Save the report as a PDF again, then click Try again.',
  busy: 'The PDF is already being added to a ticket. Wait for that to finish.',
  bad: 'That request was not understood, so nothing was sent. Try again.',
  appfolder: 'OneDrive refused the app folder. Ask the developer to switch to the Files.ReadWrite fallback.',
  syncroBadRequest: 'Syncro didn’t understand the request to add the PDF (HTTP 422), so it wasn’t added. Add the PDF to the ticket by hand, and tell the developer.',
  offlineAfterSend: 'The PDF was sent to Syncro, but this PC went offline before TM Toolset could check it arrived. Connect to the internet, then click Try again: it checks the ticket first, so it never adds a second copy.',
  quota: 'OneDrive has no room or isn’t set up for this account. Sign in to OneDrive in a browser once, free some space, then click Try again.',
};
const notFound = (n) => 'Ticket #' + n + ' wasn’t found in Syncro. Check the ticket number on the report.';
const graphFail = (s) => 'OneDrive didn’t accept the PDF (HTTP ' + s + '). Click Try again in a minute, or add the PDF to the ticket by hand.';
const syncroFail = (s) => 'Syncro returned HTTP ' + s + ', so the PDF wasn’t added. Click Try again in a minute, or add the PDF to the ticket by hand.';

class StepError extends Error {
  constructor(code, message, step, status, retry) {
    super(message);
    this.code = code; this.step = step || ''; this.status = status || 0; this.retry = retry !== false;
  }
}

// TM-Report-<ticket>-<yyyymmdd-hhmm>.pdf, local time.
function reportFileName(ticketNumber, when) {
  const d = new Date(when);
  const p = (n) => String(n).padStart(2, '0');
  return 'TM-Report-' + ticketNumber + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.pdf';
}

// Syncro does not document an attachment's fields, so any string field (or one
// level down) that is the name, or a path or link ending in it, counts.
function hasFile(list, filename) {
  if (!Array.isArray(list) || !filename) return false;
  const enc = encodeURIComponent(filename);
  const hit = (v) => typeof v === 'string' && (v === filename || v.endsWith('/' + filename) || v.endsWith('/' + enc) || v.split('?')[0].endsWith('/' + filename) || v.split('?')[0].endsWith('/' + enc));
  return list.some((a) => isObj(a) && Object.values(a).some((v) => hit(v) || (isObj(v) && Object.values(v).some(hit))));
}

function createAttacher(deps) {
  const d = deps || {};
  const auth = d.auth;
  const t = Object.assign({ pollMs: POLL_MS, pollMaxMs: POLL_MAX_MS, rateWaitMs: RATE_WAIT_MS, sweepAgeMs: SWEEP_AGE_MS }, d.timing || {});
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const sleep = typeof d.sleep === 'function' ? d.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const log = typeof d.log === 'function' ? (...a) => { try { d.log(...a); } catch { /* never break the attach */ } } : () => {};
  const testSyncro = isObj(d.bases) && typeof d.bases.syncro === 'string' && TEST_BASE_RE.test(d.bases.syncro) ? d.bases.syncro : '';
  const graphTest = !!(auth && auth.bases && auth.bases.test);
  // ticket id -> { filename, pdfKey } for a send Syncro may have taken but that
  // was not seen on the ticket. Try again looks for this name first.
  const pending = new Map();
  let busy = false;

  const syncroBase = (subdomain) => testSyncro || (d.syncro && typeof d.syncro.normalizeBase === 'function' ? d.syncro.normalizeBase(subdomain) : null);

  async function syncroCall(base, token, method, pathname, body, step) {
    let res;
    try {
      res = await fetch(base + pathname, {
        method,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(SYNCRO_TIMEOUT_MS),
      });
    } catch {
      throw new StepError('offline', MSG.offline, step, 0);
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  }

  async function readAttachments(base, token, id, step, ticketNumber) {
    const r = await syncroCall(base, token, 'GET', '/tickets/' + id, null, step);
    if (r.status === 401 || r.status === 403) throw new StepError('syncroAuth', MSG.syncroAuth, step, r.status);
    if (r.status === 404) throw new StepError('notFound', notFound(ticketNumber), step, r.status, false);
    if (r.status === 429) throw new StepError('syncroBusy', MSG.syncroBusy, step, r.status);
    if (r.status < 200 || r.status >= 300) throw new StepError('syncroFail', syncroFail(r.status), step, r.status);
    const tk = r.json && isObj(r.json.ticket) ? r.json.ticket : null;
    if (!tk || String(tk.id) !== String(id)) throw new StepError('syncroFail', syncroFail(r.status), step, r.status);
    return Array.isArray(tk.attachments) ? tk.attachments : [];
  }

  // Delete one temporary copy for good. Never throws; says how it went.
  async function removeTemp(item) {
    if (!item || !ID_RE.test(String(item.id || '')) || !ID_RE.test(String(item.driveId || ''))) return 'left';
    const where = '/drives/' + encodeURIComponent(item.driveId) + '/items/' + encodeURIComponent(item.id);
    try {
      const p = await auth.graph('POST', where + '/permanentDelete', { step: 'delete' });
      if (p.status === 204 || p.status === 200) return 'deleted';
      // Refused (perhaps not allowed under the app-folder permission): the recycle bin instead.
      const x = await auth.graph('DELETE', where, { step: 'delete' });
      if (x.status === 204 || x.status === 200) return 'recycled';
      if (x.status === 404 && p.status === 404) return 'deleted';
      return 'left';
    } catch { return 'left'; }
  }
  // The upload's answer was lost: look the random name up in the app folder,
  // so a copy that did get stored is deleted now, not at the next start-up.
  // Returns the item, null when it is not there, or 'unknown'.
  async function findTemp(name) {
    if (!TEMP_RE.test(String(name || ''))) return 'unknown';
    try {
      const r = await auth.graph('GET', '/me/drive/special/approot:/' + name + '?$select=id,name,parentReference', { step: 'delete' });
      if (r.status === 404) return null;
      const j = r.status === 200 && isObj(r.json) ? r.json : null;
      const driveId = j && j.parentReference && j.parentReference.driveId;
      if (j && j.name === name && ID_RE.test(String(j.id || '')) && ID_RE.test(String(driveId || ''))) return { id: String(j.id), driveId: String(driveId) };
      return 'unknown';
    } catch { return 'unknown'; }
  }
  function logRemoved(how) {
    if (how === 'deleted') log('report attach', 'temp file deleted', 'ok');
    else if (how === 'recycled') log('report attach', 'temp file deleted', 'recycle bin', 'permanent delete refused; it stays in the OneDrive recycle bin until emptied');
    else log('report attach', 'temp file', 'left', '1 temporary file left for clean-up');
  }

  async function run(ticketNumber) {
    // ---- checks before anything leaves the PC ----
    const pdf = typeof d.getPdf === 'function' ? d.getPdf() : null;
    if (!pdf || !pdf.path || String(pdf.ticket || '') !== ticketNumber) throw new StepError('noPdf', MSG.noPdf, 'check', 0);
    let stat;
    try { stat = await fsp.stat(pdf.path); } catch { throw new StepError('noPdf', MSG.pdfGone, 'check', 0); }
    if (!stat.isFile()) throw new StepError('noPdf', MSG.pdfGone, 'check', 0);
    if (stat.size >= MAX_BYTES) throw new StepError('tooLarge', MSG.tooLarge, 'check', 0, false);
    // Only the very PDF main made for this ticket goes out: its bytes must
    // still match what was written when it was saved.
    let bytes;
    try { bytes = await fsp.readFile(pdf.path); } catch { throw new StepError('noPdf', MSG.pdfGone, 'check', 0); }
    if (bytes.length >= MAX_BYTES) throw new StepError('tooLarge', MSG.tooLarge, 'check', 0, false);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (typeof pdf.sha256 !== 'string' || !pdf.sha256 || pdf.sha256 !== sha) throw new StepError('noPdf', MSG.pdfChanged, 'check', 0);
    const st = await auth.status();
    if (!st.configured) throw new MsError('notSetUp');
    if (!st.signedIn) throw new MsError('signin');
    let syn = {};
    try { syn = (await d.getSyncro()) || {}; } catch { syn = {}; }
    const base = syn.subdomain && syn.token ? syncroBase(syn.subdomain) : null;
    if (!base) throw new StepError('syncroSetup', MSG.syncroSetup, 'check', 0, false);

    // ---- 1. ticket number to id ----
    let lk;
    try { lk = await d.lookupTicket({ subdomain: syn.subdomain, token: syn.token, number: ticketNumber }); } catch { lk = { ok: false, message: 'Could not reach Syncro' }; }
    if (!lk || !lk.ok || !lk.ticket) {
      const m = String((lk && lk.message) || '');
      if (/^No ticket/.test(m)) throw new StepError('notFound', notFound(ticketNumber), 'lookup', 0, false);
      if (/rejected|not set/i.test(m)) throw new StepError('syncroAuth', MSG.syncroAuth, 'lookup', 0);
      if (/HTTP 429/.test(m)) throw new StepError('syncroBusy', MSG.syncroBusy, 'lookup', 429);
      if (/HTTP (\d+)/.test(m)) { const s = Number(/HTTP (\d+)/.exec(m)[1]); throw new StepError('syncroFail', syncroFail(s), 'lookup', s); }
      throw new StepError('offline', MSG.offline, 'lookup', 0);
    }
    const id = String(lk.ticket.id == null ? '' : lk.ticket.id);
    if (!/^\d{1,12}$/.test(id) || String(lk.ticket.number) !== ticketNumber) throw new StepError('notFound', notFound(ticketNumber), 'lookup', 0, false);

    // ---- what is on the ticket now; did the last send arrive late? ----
    const pdfKey = [pdf.path, sha].join('|');
    const prev = pending.get(id);
    const same = !!(prev && prev.pdfKey === pdfKey);
    // Syncro allows 180 requests a minute: on a 429, wait a minute once.
    let before;
    try { before = await readAttachments(base, syn.token, id, 'recheck', ticketNumber); }
    catch (e) {
      if (!(e instanceof StepError) || e.code !== 'syncroBusy') throw e;
      log('report attach', 'syncro busy', 'waiting', 'step recheck (HTTP 429)');
      await sleep(t.rateWaitMs);
      before = await readAttachments(base, syn.token, id, 'recheck', ticketNumber);
    }
    if (same && hasFile(before, prev.filename)) {
      pending.delete(id);
      log('report attach', 'confirmed', 'ok', 'it arrived after the last try');
      return { state: 'done', late: true };
    }
    const filename = same ? prev.filename : reportFileName(ticketNumber, now());

    // ---- 2. into the app folder ----
    await auth.getAccessToken();
    let item = null;
    // Set once the upload was sent and its answer did not say for certain
    // that nothing was stored (answer lost, or a 2xx without the item's ids).
    let maybeStored = false;
    const tempName = crypto.randomUUID() + '.pdf';
    try {
      let up;
      try {
        up = await auth.graph('PUT', '/me/drive/special/approot:/' + tempName + ':/content?@microsoft.graph.conflictBehavior=fail', {
          step: 'upload', body: bytes, headers: { 'Content-Type': 'application/pdf' }, timeoutMs: 120000,
        });
      } catch (e) { if (e && e.code === 'offline') maybeStored = true; throw e; }
      if (up.status === 200 || up.status === 201 || up.status >= 500) maybeStored = true;
      if (up.status === 200 || up.status === 201) {
        const j = up.json || {};
        const driveId = j.parentReference && j.parentReference.driveId;
        if (ID_RE.test(String(j.id || '')) && ID_RE.test(String(driveId || ''))) item = { id: String(j.id), driveId: String(driveId) };
        if (!item) throw new StepError('graphFail', graphFail(up.status), 'upload', up.status);
      } else {
        const code = up.json && up.json.error && typeof up.json.error.code === 'string' ? up.json.error.code : '';
        if (up.status === 401) throw new MsError('signin');
        if (up.status === 507 || /quota/i.test(code)) throw new StepError('quota', MSG.quota, 'upload', up.status);
        if (up.status === 400 || up.status === 403) throw new StepError('appfolder', MSG.appfolder, 'upload', up.status, false);
        if (up.status === 404) throw new StepError('quota', MSG.quota, 'upload', up.status);
        if (up.status === 413) throw new StepError('tooLarge', MSG.tooLarge, 'upload', up.status, false);
        throw new StepError('graphFail', graphFail(up.status), 'upload', up.status);
      }
      log('report attach', 'uploaded', 'ok', '1 file');

      // ---- 3. the short-lived download link (kept in this function only) ----
      const link = await auth.graph('GET', '/drives/' + encodeURIComponent(item.driveId) + '/items/' + encodeURIComponent(item.id) + '?$select=id,@microsoft.graph.downloadUrl', { step: 'link' });
      const url = link.status === 200 && link.json ? link.json['@microsoft.graph.downloadUrl'] : '';
      let okUrl = false;
      try {
        const u = new URL(String(url || ''));
        okUrl = String(url).length <= 4096 && (u.protocol === 'https:' || (graphTest && u.protocol === 'http:' && u.hostname === '127.0.0.1')) && !u.username && !u.password;
      } catch { okUrl = false; }
      if (!okUrl) throw new StepError('graphFail', graphFail(link.status === 200 ? 'no link' : link.status), 'link', link.status);

      // ---- 4. ask Syncro to collect it ----
      // Remembered before sending: if the answer is lost, Syncro may still
      // have taken it, and Try again must look for this name first.
      pending.set(id, { filename, pdfKey });
      let post = await syncroCall(base, syn.token, 'POST', '/tickets/' + id + '/attach_file_url', { files: [{ url, filename }] }, 'syncro');
      // A 429 is a refusal (nothing was taken), so asking once more after a
      // minute can never make a second copy.
      if (post.status === 429) {
        log('report attach', 'syncro busy', 'waiting', 'step syncro (HTTP 429)');
        await sleep(t.rateWaitMs);
        post = await syncroCall(base, syn.token, 'POST', '/tickets/' + id + '/attach_file_url', { files: [{ url, filename }] }, 'syncro');
      }
      if (post.status < 200 || post.status >= 300) {
        // A 5xx (often a gateway timing out) does not say Syncro didn't take
        // it, so Try again must still look for this name first. Only a
        // refusal (4xx) means for certain that nothing was taken.
        if (post.status < 500) pending.delete(id);
        if (post.status === 401 || post.status === 403) throw new StepError('syncroAuth', MSG.syncroAuth, 'syncro', post.status);
        if (post.status === 404) throw new StepError('notFound', notFound(ticketNumber), 'syncro', post.status, false);
        if (post.status === 429) throw new StepError('syncroBusy', MSG.syncroBusy, 'syncro', post.status);
        // A 422 is a fault in the request itself: trying again cannot help.
        if (post.status === 422) throw new StepError('syncroFail', MSG.syncroBadRequest, 'syncro', post.status, false);
        throw new StepError('syncroFail', syncroFail(post.status), 'syncro', post.status);
      }
      log('report attach', 'syncro accepted', 'ok');

      // ---- 5. wait for it to show on the ticket ----
      const end = now() + t.pollMaxMs;
      let backedOff = false;
      let lastOffline = false; // the latest read could not reach Syncro at all
      while (now() < end) {
        await sleep(t.pollMs);
        let list;
        try { list = await readAttachments(base, syn.token, id, 'confirm', ticketNumber); lastOffline = false; }
        catch (e) {
          lastOffline = e.code === 'offline';
          if (e.code === 'syncroBusy' && !backedOff) { backedOff = true; await sleep(t.rateWaitMs); continue; }
          if (e.code === 'offline' || e.code === 'syncroFail' || e.code === 'syncroBusy') continue;
          throw e;
        }
        if (hasFile(list, filename) || list.length > before.length) {
          pending.delete(id);
          log('report attach', 'confirmed', 'ok');
          return { state: 'done' };
        }
      }
      // Offline at the end: it is not known whether Syncro took it, so say
      // that (Try again checks the ticket first) rather than "not collected".
      if (lastOffline) throw new StepError('offline', MSG.offlineAfterSend, 'confirm', 0);
      throw new StepError('notCollected', MSG.notCollected, 'confirm', 0);
    } finally {
      // ---- 6. the OneDrive copy goes, whatever happened ----
      if (!item && maybeStored) {
        const found = await findTemp(tempName);
        if (found === 'unknown') logRemoved('left');
        else if (found) item = found;
      }
      if (item) logRemoved(await removeTemp(item));
    }
  }

  async function attach(args) {
    const n = isObj(args) && typeof args.ticketNumber === 'string' ? args.ticketNumber.trim().replace(/^#/, '') : '';
    if (!/^\d{1,10}$/.test(n)) return { ok: false, error: MSG.bad, code: 'bad', retry: false };
    if (busy) return { ok: false, error: MSG.busy, code: 'busy', retry: true };
    busy = true;
    log('report attach', 'started', 'ok');
    try {
      const out = await run(n);
      return { ok: true, data: { state: 'done', ticketNumber: n, late: !!out.late } };
    } catch (e) {
      if (e instanceof MsError) {
        log('report attach', 'failed', e.code, 'step ' + (e.step || 'sign-in') + (e.aadsts ? ', AADSTS' + e.aadsts : ''));
        return { ok: false, error: e.code === 'offline' ? MSG.offline : e.message, code: e.code, retry: !['notSetUp', 'appfolder', 'consent', 'publicClient', 'ids'].includes(e.code) };
      }
      if (e instanceof StepError) {
        log('report attach', 'failed', e.code, 'step ' + e.step + (e.status ? ' (HTTP ' + e.status + ')' : ''));
        return { ok: false, error: e.message, code: e.code, retry: e.retry };
      }
      log('report attach', 'failed', 'unexpected');
      return { ok: false, error: 'The PDF couldn’t be added to the ticket because of an unexpected problem. Click Try again, or add the PDF to the ticket by hand.', code: 'failed', retry: true };
    } finally {
      busy = false;
    }
  }

  // Start-up: temporary copies left by a run that was cut off. Only when a
  // sign-in is saved, only random-named PDFs, only ones older than 15 minutes.
  async function sweep() {
    try {
      const st = await auth.status();
      if (!st.signedIn || busy) return 0;
      const r = await auth.graph('GET', '/me/drive/special/approot/children?$select=id,name,createdDateTime,parentReference&$top=200', { step: 'sweep' });
      if (r.status !== 200 || !r.json || !Array.isArray(r.json.value)) { log('report attach', 'clean-up', 'skipped', r.status ? 'HTTP ' + r.status : ''); return 0; }
      const cutoff = now() - t.sweepAgeMs;
      let n = 0; let left = 0;
      for (const it of r.json.value) {
        if (!isObj(it) || !TEMP_RE.test(String(it.name || ''))) continue;
        const at = Date.parse(String(it.createdDateTime || ''));
        if (!Number.isFinite(at) || at > cutoff) continue;
        const how = await removeTemp({ id: it.id, driveId: it.parentReference && it.parentReference.driveId });
        if (how === 'left') left++; else n++;
      }
      if (n || left) log('report attach', 'clean-up', 'ok', n + ' temporary file(s) deleted' + (left ? ', ' + left + ' left' : ''));
      return n;
    } catch (e) {
      log('report attach', 'clean-up', 'skipped', e && e.code ? String(e.code) : '');
      return 0;
    }
  }

  return { attach, sweep, isBusy: () => busy };
}

module.exports = { createAttacher, reportFileName, hasFile, MAX_BYTES, MSG };
