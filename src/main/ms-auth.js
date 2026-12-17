'use strict';
// Microsoft 365 sign-in, used only to add the customer report PDF to a Syncro
// ticket (see report-attach.js). Built on Node's own crypto, http and fetch:
// self-update ships code only, so there is no npm library here.
//
// How it signs in (Microsoft identity platform, auth code flow with PKCE):
//   - a one-off listener on 127.0.0.1 (and ::1 when free) on a random port,
//     redirect_uri http://localhost:<port>;
//   - the system browser opens the authorize page (never an app window), so the
//     password is never typed into TM Toolset;
//   - exactly one request is accepted; its state must match; the reply is a
//     static page with no scripts; the listener gives up after 5 minutes;
//   - the code is swapped for tokens with the PKCE verifier and no secret.
// Scope: offline_access Files.ReadWrite.AppFolder (the app's own folder only).
//
// What is kept where:
//   - client ID and tenant ID: tools.json, block `msGraph` (checked as GUIDs);
//   - refresh token: tools.json, `msGraph.refresh`, base64 like the Syncro token
//     (no DPAPI, so the stick stays portable). Replaced on every renewal, removed
//     on Sign out, when the IDs change, and when Microsoft says it is no longer
//     good (invalid_grant / interaction_required);
//   - access token: memory only.
// None of these, nor the code, verifier, state, the user's address or the
// tenant ID, ever reaches the renderer or the log. The log gets step names,
// HTTP status and AADSTS numbers only.
//
// IPC (each returns { ok: true, data } or { ok: false, error, code }):
//   ms:status   (no arguments)              { configured, signedIn, clientIdSaved, tenantIdSaved, busy }
//   ms:saveIds  { clientId, tenantId }      blank keeps the saved one
//   ms:signIn   (no arguments)              opens the browser and waits for the sign-in
//   ms:signOut  (no arguments)              forgets the sign-in on this stick
//   ms:test     (no arguments)              renews the sign-in and reads the app folder only

const crypto = require('node:crypto');
const http = require('node:http');

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access Files.ReadWrite.AppFolder';
const KEY = 'msGraph';
const SIGNIN_TIMEOUT_MS = 5 * 60 * 1000;
const NET_TIMEOUT_MS = 30000;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Tests point the module at stub servers. Only a loopback address is taken,
// so a bad value can never send a token anywhere else.
const TEST_BASE_RE = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;
const APP = 'TM Toolset Reports';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function isGuid(v) { return typeof v === 'string' && GUID_RE.test(v.trim()); }
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// PKCE (RFC 7636, S256). 32 random bytes give a 43-character verifier.
function pkce() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier, 'ascii').digest());
  return { verifier, challenge };
}
function newState() { return b64url(crypto.randomBytes(32)); }
function sameText(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

// Same obfuscation as the Syncro token (settings.js): base64 only.
function pack(t) { return t ? { enc: 'portable', v: Buffer.from(String(t), 'utf8').toString('base64') } : null; }
function unpack(t) {
  if (!isObj(t) || t.enc !== 'portable' || typeof t.v !== 'string' || !t.v) return '';
  try { return Buffer.from(t.v, 'base64').toString('utf8'); } catch { return ''; }
}

// The AADSTS number only, never Microsoft's description (it can name the user).
function aadstsOf(v) {
  if (Array.isArray(v)) { const n = v.find((x) => Number.isInteger(x) && x > 0 && x < 100000000); if (n) return n; }
  const m = /AADSTS(\d{4,8})/.exec(String(v == null ? '' : v));
  return m ? Number(m[1]) : 0;
}

// ---- messages (plain UK English: what went wrong and what to do) ----
const MSG = {
  notSetUp: 'Microsoft 365 isn’t set up yet. In Settings → Connections, add the client ID and tenant ID, then sign in.',
  signin: 'Sign in to Microsoft 365 to add reports to Syncro tickets.',
  cancelled: 'Sign-in was cancelled, so the report wasn’t added to the ticket. Click Try again when you’re ready.',
  blocked: 'Microsoft 365 blocked this sign-in because of your organisation’s security settings. Ask your Microsoft 365 administrator to allow ‘' + APP + '’, or add the PDF to the ticket by hand.',
  consent: 'This app hasn’t been approved in Microsoft 365 yet. Ask your administrator to grant consent for ‘' + APP + '’ (Entra → App registrations → API permissions).',
  publicClient: 'Microsoft 365 wants “Allow public client flows” switched on for ‘' + APP + '’. In Entra → App registrations → Authentication, set it to Yes, then sign in again.',
  mismatch: 'The sign-in reply from your web browser didn’t match this sign-in, so it was ignored for safety. Sign in again.',
  browser: 'Your web browser could not be opened for the sign-in. Check a default browser is set in Windows, then try again.',
  offline: 'Microsoft 365 could not be reached. Check this PC is online, then try again.',
  appfolder: 'OneDrive refused the app folder. Ask the developer to switch to the Files.ReadWrite fallback.',
  quota: 'OneDrive has no room or isn’t set up for this account. Sign in to OneDrive in a browser once, free some space, then click Try again.',
  busy: 'A sign-in is already open in your web browser. Finish it there, or wait 5 minutes for it to cancel itself.',
  noRefresh: 'Microsoft 365 signed you in but didn’t allow the sign-in to be remembered. Check the app has the Files.ReadWrite.AppFolder permission with admin consent, then sign in again.',
  stick: 'The sign-in could not be saved on the USB stick. Check the stick is plugged in and not full, then sign in again.',
  changed: 'Sign-in was stopped because you signed out or changed the IDs while it was open, so nothing was kept. Press Save and sign in to start again.',
};
function idsMsg(code) { return 'Microsoft 365 didn’t recognise the app or its redirect address (AADSTS' + code + '). Check the client ID and tenant ID in Settings and that http://localhost is listed under Mobile and desktop applications in Entra, then sign in again.'; }
function failMsg(what) { return 'Microsoft 365 sign-in didn’t work (' + what + '). Try again; if it keeps happening, check the Setup steps in Settings → Connections.'; }

class MsError extends Error {
  constructor(code, message, extra) {
    super(message || MSG[code] || failMsg('unknown error'));
    this.code = code;
    Object.assign(this, extra || {});
  }
}

// Map an OAuth error (from the redirect or from /token) to one of the messages above.
function classify(oauth, aadsts, status) {
  const e = String(oauth || '');
  const n = Number(aadsts) || 0;
  if (n === 7000218 || n === 700025) return new MsError('publicClient', MSG.publicClient, { aadsts: n });
  if (e === 'consent_required' || n === 65001 || n === 90094) return new MsError('consent', MSG.consent, { aadsts: n });
  if ((n >= 53000 && n <= 53999) || (n >= 530000 && n <= 530999) || n === 50105) return new MsError('blocked', MSG.blocked, { aadsts: n });
  if ([700016, 90002, 900023, 50011, 500113, 700038, 50194].includes(n) || e === 'unauthorized_client' || e === 'invalid_client') {
    return new MsError('ids', idsMsg(n || 0), { aadsts: n });
  }
  if (e === 'access_denied' || n === 65004) return new MsError('cancelled', MSG.cancelled, { aadsts: n });
  return new MsError('msfail', failMsg(n ? 'AADSTS' + n : status ? 'HTTP ' + status : e ? e.replace(/[^a-z_]/gi, '').slice(0, 40) : 'no answer'), { aadsts: n });
}

function testBases(b) {
  const out = { login: LOGIN, graph: GRAPH, test: false };
  if (!isObj(b)) return out;
  if (typeof b.login === 'string' && TEST_BASE_RE.test(b.login)) { out.login = b.login; out.test = true; }
  if (typeof b.graph === 'string' && TEST_BASE_RE.test(b.graph)) { out.graph = b.graph; out.test = true; }
  return out;
}

// ---- the one-off loopback listener ----
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'",
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  Connection: 'close',
};
const page = (title, text) => '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>' + title + '</title></head><body><h1>' + title + '</h1><p>' + text + '</p></body></html>';
const OK_PAGE = page('Signed in', 'You can close this tab and go back to TM Toolset.');
const FAIL_PAGE = page('Not signed in', 'TM Toolset was not signed in. Close this tab and go back to TM Toolset to see why.');
const GONE_PAGE = page('Finished', 'This sign-in has already finished. Close this tab.');

// Resolves once listening: { port, redirectUri, result, close }. `result`
// resolves once with { code } | { error, aadsts } | { timeout: true } | { error: 'closed' }.
function startLoopback(opts) {
  const o = opts || {};
  const state = String(o.state || '');
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : SIGNIN_TIMEOUT_MS;
  return new Promise((resolveStart, rejectStart) => {
    let done = false;
    let settle;
    const result = new Promise((r) => { settle = r; });
    const servers = [];
    let timer = null;
    let port = 0;
    const closeAll = () => {
      for (const s of servers) {
        try { s.close(); } catch { /* already closed */ }
        try { if (typeof s.closeIdleConnections === 'function') s.closeIdleConnections(); } catch { /* ignore */ }
      }
    };
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle(v);
      setImmediate(closeAll);
    };
    const reply = (res, status, body) => { try { res.writeHead(status, PAGE_HEADERS); res.end(body); } catch { /* the browser went away */ } };
    const handler = (req, res) => {
      // Only the first request counts. Anything after it gets a static page.
      if (done) { reply(res, 410, GONE_PAGE); return; }
      let u = null;
      try { u = new URL(String(req.url || ''), 'http://localhost'); } catch { u = null; }
      const host = String(req.headers.host || '').toLowerCase();
      const hostOk = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(host);
      if (req.method !== 'GET' || !u || u.pathname !== '/' || !hostOk) { reply(res, 400, FAIL_PAGE); finish({ error: 'bad_request' }); return; }
      const q = u.searchParams;
      if (!sameText(q.get('state'), state)) { reply(res, 400, FAIL_PAGE); finish({ error: 'state_mismatch' }); return; }
      const err = q.get('error');
      if (err) { reply(res, 200, FAIL_PAGE); finish({ error: err.replace(/[^a-z_]/gi, '').slice(0, 64), aadsts: aadstsOf(q.get('error_description')) }); return; }
      const code = q.get('code');
      if (!code || code.length > 8192) { reply(res, 400, FAIL_PAGE); finish({ error: 'bad_request' }); return; }
      reply(res, 200, OK_PAGE);
      finish({ code });
    };
    const main = http.createServer(handler);
    servers.push(main);
    main.on('error', (e) => { if (!port) rejectStart(e); });
    main.listen(0, '127.0.0.1', () => {
      port = main.address().port;
      // Some browsers resolve localhost to ::1 first. Listen there too when the
      // same port is free; if it is not, 127.0.0.1 alone is used.
      const six = http.createServer(handler);
      const go = () => {
        timer = setTimeout(() => finish({ timeout: true }), timeoutMs);
        resolveStart({ port, redirectUri: 'http://localhost:' + port, result, close: () => { finish({ error: 'closed' }); closeAll(); } });
      };
      six.once('error', () => { go(); });
      six.listen(port, '::1', () => {
        // An error after it is listening must never take the app down.
        six.on('error', () => { /* ignored: 127.0.0.1 still answers */ });
        servers.push(six); go();
      });
    });
  });
}

function authorizeUrl(base, { tenantId, clientId, redirectUri, state, challenge }) {
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return base + '/' + encodeURIComponent(tenantId) + '/oauth2/v2.0/authorize?' + q.toString();
}

// ---- the sign-in itself ----
function createMsAuth(deps) {
  const d = deps || {};
  const bases = testBases(d.bases);
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const log = typeof d.log === 'function' ? (...a) => { try { d.log(...a); } catch { /* never break sign-in */ } } : () => {};
  const signInTimeoutMs = Number(d.signInTimeoutMs) > 0 ? Number(d.signInTimeoutMs) : SIGNIN_TIMEOUT_MS;
  let access = null;     // { token, until } in memory only
  let gen = 0;           // goes up on every sign-in, sign-out and change of IDs
  let refreshing = null; // one renewal at a time (each one replaces the refresh token)
  let signingIn = null;
  let openLoopback = null; // the listener of the sign-in waiting in the browser, if any
  let resets = 0;          // goes up on Sign out and on a change of IDs only
  // Sign out, or a change of IDs, while a sign-in is still waiting in the
  // browser: stop listening at once, so it can never finish and be kept.
  const stopSignIn = () => { resets++; const lb = openLoopback; openLoopback = null; if (lb) { try { lb.close(); } catch { /* already closed */ } } };

  async function readBlock() {
    let cfg = {};
    try { cfg = (await d.readConfig()) || {}; } catch { cfg = {}; }
    return isObj(cfg[KEY]) ? cfg[KEY] : {};
  }
  async function ids() {
    const b = await readBlock();
    return {
      clientId: isGuid(b.clientId) ? b.clientId.trim().toLowerCase() : '',
      tenantId: isGuid(b.tenantId) ? b.tenantId.trim().toLowerCase() : '',
      refresh: unpack(b.refresh),
    };
  }
  async function status() {
    const i = await ids();
    const configured = !!(i.clientId && i.tenantId);
    return { configured, signedIn: configured && !!i.refresh, clientIdSaved: !!i.clientId, tenantIdSaved: !!i.tenantId, busy: !!signingIn };
  }

  async function saveIds(args) {
    const a = isObj(args) ? args : {};
    const cid = typeof a.clientId === 'string' ? a.clientId.trim() : '';
    const tid = typeof a.tenantId === 'string' ? a.tenantId.trim() : '';
    if (cid && !isGuid(cid)) throw new MsError('badId', 'The client ID doesn’t look right. Copy the Application (client) ID from the app’s Overview page in Entra. It looks like 1a2b3c4d-1234-5678-9abc-1234567890ab.');
    if (tid && !isGuid(tid)) throw new MsError('badId', 'The tenant ID doesn’t look right. Copy the Directory (tenant) ID from the app’s Overview page in Entra. It looks like 1a2b3c4d-1234-5678-9abc-1234567890ab.');
    let changed = false;
    await d.updateConfig((cfg) => {
      const b = isObj(cfg[KEY]) ? cfg[KEY] : {};
      const before = [String(b.clientId || '').toLowerCase(), String(b.tenantId || '').toLowerCase()].join('|');
      if (cid) b.clientId = cid.toLowerCase();
      if (tid) b.tenantId = tid.toLowerCase();
      const after = [String(b.clientId || '').toLowerCase(), String(b.tenantId || '').toLowerCase()].join('|');
      // A sign-in belongs to one app in one organisation.
      if (before !== after) { changed = true; delete b.refresh; }
      cfg[KEY] = b;
    });
    if (changed) { gen++; access = null; stopSignIn(); log('ms365', 'ids', 'saved', 'sign-in reset'); }
    return status();
  }

  async function storeRefresh(rt, atGen) {
    let kept = false;
    await d.updateConfig((cfg) => {
      if (gen !== atGen) return; // signed out (or the IDs changed) meanwhile: keep nothing
      const b = isObj(cfg[KEY]) ? cfg[KEY] : {};
      b.refresh = pack(rt);
      cfg[KEY] = b;
      kept = true;
    });
    return kept;
  }
  async function forget(reason, explicit) {
    gen++;
    access = null;
    if (explicit) stopSignIn();
    try {
      await d.updateConfig((cfg) => { if (isObj(cfg[KEY]) && 'refresh' in cfg[KEY]) delete cfg[KEY].refresh; });
    } catch { log('ms365', 'sign-in', 'not removed', 'stick not writable'); throw new MsError('stick', 'The sign-in could not be removed from the USB stick. Check the stick is plugged in and not write-protected, then try again.'); }
    log('ms365', 'sign-in', 'removed', reason);
  }

  async function tokenRequest(tenantId, form, step) {
    let res;
    try {
      res = await fetch(bases.login + '/' + encodeURIComponent(tenantId) + '/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(form).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(NET_TIMEOUT_MS),
      });
    } catch {
      log('ms365', step, 'failed', 'step token, no connection');
      throw new MsError('offline', MSG.offline);
    }
    let j = null;
    try { j = await res.json(); } catch { j = null; }
    if (res.ok && j && typeof j.access_token === 'string' && j.access_token) return j;
    const oauth = j && typeof j.error === 'string' ? j.error : '';
    const n = aadstsOf(j && j.error_codes) || aadstsOf(j && j.error_description);
    log('ms365', step, 'failed', 'step token, HTTP ' + res.status + (n ? ', AADSTS' + n : ''));
    const e = classify(oauth, n, res.status);
    e.oauth = oauth;
    throw e;
  }

  const keep = (j) => {
    const secs = Number(j.expires_in);
    const life = Number.isFinite(secs) && secs > 0 ? secs : 3600;
    access = { token: j.access_token, until: now() + Math.max(60, life - 300) * 1000 };
  };

  async function doSignIn() {
    const startResets = resets;
    const i = await ids();
    if (!i.clientId || !i.tenantId) throw new MsError('notSetUp');
    const { verifier, challenge } = pkce();
    const state = newState();
    const lb = await startLoopback({ state, timeoutMs: signInTimeoutMs });
    openLoopback = lb;
    try {
      if (resets !== startResets) throw new MsError('cancelled', MSG.changed);
      const url = authorizeUrl(bases.login, { tenantId: i.tenantId, clientId: i.clientId, redirectUri: lb.redirectUri, state, challenge });
      // Only ever the Microsoft authorize page for this organisation.
      if (!url.startsWith(bases.login + '/' + i.tenantId + '/oauth2/v2.0/authorize?') || (!bases.test && !url.startsWith(LOGIN + '/'))) throw new MsError('msfail', failMsg('bad address'));
      try { await d.openExternal(url); } catch { log('ms365', 'sign-in', 'failed', 'step browser'); throw new MsError('browser'); }
      log('ms365', 'sign-in', 'browser opened');
      const r = await lb.result;
      if (r.timeout) { log('ms365', 'sign-in', 'cancelled', 'step redirect, timed out'); throw new MsError('cancelled'); }
      if (r.error === 'state_mismatch' || r.error === 'bad_request') { log('ms365', 'sign-in', 'refused', 'step redirect, ' + r.error); throw new MsError('mismatch'); }
      if (r.error === 'closed') throw new MsError('cancelled', resets !== startResets ? MSG.changed : MSG.cancelled);
      if (r.error) { log('ms365', 'sign-in', 'failed', 'step redirect, ' + r.error + (r.aadsts ? ', AADSTS' + r.aadsts : '')); throw classify(r.error, r.aadsts); }
      const j = await tokenRequest(i.tenantId, {
        client_id: i.clientId, grant_type: 'authorization_code', code: r.code,
        redirect_uri: lb.redirectUri, code_verifier: verifier, scope: SCOPE,
      }, 'sign-in');
      if (typeof j.refresh_token !== 'string' || !j.refresh_token) { log('ms365', 'sign-in', 'failed', 'step token, no refresh token'); throw new MsError('noRefresh'); }
      // Signed out, or the IDs changed, while this sign-in was open: it
      // belongs to what was there before, so nothing of it is kept.
      if (resets !== startResets) { log('ms365', 'sign-in', 'dropped', 'signed out or IDs changed meanwhile'); throw new MsError('cancelled', MSG.changed); }
      gen++;
      const g = gen;
      keep(j);
      let kept = false;
      try { kept = await storeRefresh(j.refresh_token, g); } catch { kept = false; }
      if (!kept) { access = null; throw new MsError('stick'); }
      log('ms365', 'sign-in', 'ok');
      return { signedIn: true };
    } finally {
      if (openLoopback === lb) openLoopback = null;
      lb.close();
    }
  }
  function signIn() {
    if (signingIn) return signingIn;
    signingIn = doSignIn().finally(() => { signingIn = null; });
    return signingIn;
  }

  async function doRefresh() {
    const i = await ids();
    if (!i.clientId || !i.tenantId) throw new MsError('notSetUp');
    if (!i.refresh) throw new MsError('signin');
    const g = gen;
    let j;
    try {
      j = await tokenRequest(i.tenantId, { client_id: i.clientId, grant_type: 'refresh_token', refresh_token: i.refresh, scope: SCOPE }, 'renew');
    } catch (e) {
      if (e && (e.oauth === 'invalid_grant' || e.oauth === 'interaction_required')) {
        try { await forget('no longer valid'); } catch { /* still ask for a new sign-in */ }
        throw new MsError('signin', MSG.signin, { aadsts: e.aadsts || 0 });
      }
      throw e;
    }
    if (g !== gen) throw new MsError('signin');
    keep(j);
    // Rotation: the new refresh token replaces the old one straight away.
    if (typeof j.refresh_token === 'string' && j.refresh_token) {
      let kept = false;
      try { kept = await storeRefresh(j.refresh_token, g); } catch { kept = false; }
      if (!kept && g === gen) log('ms365', 'renew', 'not saved', 'stick not writable');
    }
    log('ms365', 'renew', 'ok');
    return access.token;
  }
  function getAccessToken(opts) {
    const force = !!(opts && opts.force);
    if (!force && access && access.until > now()) return Promise.resolve(access.token);
    if (refreshing) return refreshing;
    refreshing = doRefresh().finally(() => { refreshing = null; });
    return refreshing;
  }

  // One Graph request with the current token. A 401 renews the token once and
  // asks again (that is not a second upload: a 401 means nothing was stored).
  async function graph(method, pathname, opts) {
    const o = opts || {};
    const url = /^https?:\/\//.test(pathname) ? pathname : bases.graph + pathname;
    if (!url.startsWith(bases.graph + '/')) throw new MsError('msfail', failMsg('bad address'));
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getAccessToken({ force: attempt > 0 });
      let res;
      try {
        res = await fetch(url, {
          method,
          headers: Object.assign({ Authorization: 'Bearer ' + token, Accept: 'application/json' }, o.headers || {}),
          body: o.body,
          redirect: 'error',
          signal: AbortSignal.timeout(o.timeoutMs || 60000),
        });
      } catch {
        throw new MsError('offline', MSG.offline, { step: o.step || 'graph' });
      }
      if (res.status === 401 && attempt === 0) { access = null; continue; }
      let json = null;
      if (res.status !== 204) { try { json = await res.json(); } catch { json = null; } }
      return { status: res.status, json };
    }
    return { status: 401, json: null };
  }

  async function test() {
    const st = await status();
    if (!st.configured) throw new MsError('notSetUp');
    if (!st.signedIn) throw new MsError('signin', 'Not signed in. Press Save and sign in first.');
    await getAccessToken({ force: true });
    const r = await graph('GET', '/me/drive/special/approot?$select=id', { step: 'test' });
    if (r.status === 200) { log('ms365', 'test', 'ok'); return { message: 'Signed in, and the app’s OneDrive folder can be reached. Nothing was changed.' }; }
    log('ms365', 'test', 'failed', 'HTTP ' + r.status);
    if (r.status === 401) throw new MsError('signin');
    if (r.status === 400 || r.status === 403) throw new MsError('appfolder');
    if (r.status === 404 || r.status === 507) throw new MsError('quota');
    throw new MsError('msfail', 'OneDrive answered with HTTP ' + r.status + '. Try again in a minute.');
  }

  async function signOut() {
    await forget('signed out', true);
    return status();
  }

  return { status, saveIds, signIn, signOut, test, getAccessToken, graph, bases };
}

// ---- settings copied to another stick ----
// The sign-in stays on the stick it was made on. A copy of tools.json for
// another stick keeps the IDs but never msGraph.refresh.
function withoutSignIn(cfg) {
  if (!isObj(cfg)) return cfg;
  const out = JSON.parse(JSON.stringify(cfg));
  if (isObj(out[KEY]) && 'refresh' in out[KEY]) delete out[KEY].refresh;
  return out;
}
// Are two tools.json texts the same settings, apart from the sign-in? (A copy
// made by Make boot stick never has the sign-in, so it would otherwise always
// look different from this PC's.)
function sameSettingsApartFromSignIn(aText, bText) {
  let a; let b;
  try { a = JSON.parse(String(aText)); b = JSON.parse(String(bText)); } catch { return false; }
  if (!isObj(a) || !isObj(b)) return false;
  return JSON.stringify(withoutSignIn(a)) === JSON.stringify(withoutSignIn(b));
}

// ---- IPC ----
function register(ipcMain, auth, deps) {
  const d = deps || {};
  const log = typeof d.log === 'function' ? (...a) => { try { d.log(...a); } catch { /* ignore */ } } : () => {};
  const failed = (e, fallback) => {
    if (e instanceof MsError) return { ok: false, error: e.message, code: e.code };
    log('ms365', 'request', 'failed', 'unexpected');
    return { ok: false, error: fallback, code: 'msfail' };
  };
  ipcMain.handle('ms:status', async () => {
    try { return { ok: true, data: await auth.status() }; }
    catch (e) { return failed(e, 'The Microsoft 365 settings could not be read. Check the USB stick is plugged in.'); }
  });
  ipcMain.handle('ms:saveIds', async (_evt, args) => {
    const a = isObj(args) ? args : {};
    const cid = a.clientId == null ? '' : a.clientId;
    const tid = a.tenantId == null ? '' : a.tenantId;
    if (typeof cid !== 'string' || typeof tid !== 'string' || cid.length > 100 || tid.length > 100) return { ok: false, error: 'That request was not understood, so nothing was saved. Try again.', code: 'bad' };
    try { return { ok: true, data: await auth.saveIds({ clientId: cid, tenantId: tid }) }; }
    catch (e) { return failed(e, 'The IDs could not be saved on the USB stick. Check the stick is plugged in and not full.'); }
  });
  ipcMain.handle('ms:signIn', async () => {
    try { return { ok: true, data: await auth.signIn() }; }
    catch (e) { return failed(e, failMsg('unexpected error')); }
  });
  ipcMain.handle('ms:signOut', async () => {
    try { return { ok: true, data: await auth.signOut() }; }
    catch (e) { return failed(e, 'The sign-in could not be removed from the USB stick. Check the stick is plugged in, then try again.'); }
  });
  ipcMain.handle('ms:test', async () => {
    try { return { ok: true, data: await auth.test() }; }
    catch (e) { return failed(e, failMsg('unexpected error')); }
  });
}

module.exports = { createMsAuth, register, withoutSignIn, sameSettingsApartFromSignIn, startLoopback, authorizeUrl, pkce, newState, isGuid, aadstsOf, classify, pack, unpack, MsError, MSG, SCOPE, KEY, LOGIN, GRAPH };
