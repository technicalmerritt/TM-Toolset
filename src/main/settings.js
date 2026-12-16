'use strict';

// Syncro credential store.
//
// PORTABILITY: TM Toolset runs from a USB stick. Credentials must travel WITH
// the stick, so they live in the portable config (tools.json in the data dir
// next to the executable), NOT in the per-machine userData folder.
//
// That rules out OS-keychain encryption (Electron safeStorage / Windows DPAPI):
// DPAPI ciphertext is bound to the Windows user+machine that created it and can
// never be decrypted on a different PC, which would defeat the whole point. So
// the portable token is stored with app-level obfuscation (base64) only — it is
// NOT strong encryption. The USB stick itself is the security boundary; keep it
// physically secure. (Old installs that encrypted the token in userData are
// migrated across on first run, decrypting with safeStorage while still on the
// machine that created them.)

const { app, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');

// Injected by main.js at startup so this module reads/writes the SAME portable
// tools.json (and its serialized atomic writer) as the rest of the app.
let _readConfig = null;
let _writeConfig = null;
// `exclusive(fn)` runs fn with nothing else reading-then-writing tools.json at
// the same time. Every save below reads the whole file, changes one block and
// writes it back, so two saves that overlapped could drop one of the changes.
let _exclusive = null;
function configure({ readConfig, writeConfig, exclusive } = {}) {
  if (typeof readConfig === 'function') _readConfig = readConfig;
  if (typeof writeConfig === 'function') _writeConfig = writeConfig;
  if (typeof exclusive === 'function') _exclusive = exclusive;
}
const oneAtATime = (fn) => (...a) => (_exclusive ? _exclusive(() => fn(...a)) : fn(...a));

// ---- portable token obfuscation (travels across machines) ----
function packToken(token) {
  if (!token) return null;
  return { enc: 'portable', v: Buffer.from(String(token), 'utf8').toString('base64') };
}
function unpackToken(t) {
  if (!t || !t.v) return '';
  try {
    // New portable form, and the legacy 'plain' base64 form, decode the same way.
    if (t.enc === 'portable' || t.enc === 'plain') {
      return Buffer.from(t.v, 'base64').toString('utf8');
    }
    // Legacy DPAPI form — only decodes on the machine that created it. Used
    // during migration from the old userData store.
    if (t.enc === 'os' && safeStorage && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(t.v, 'base64'));
    }
  } catch {
    /* ignore */
  }
  return '';
}

// ---- legacy per-machine store (userData/settings.json) ----
function legacyFile() {
  try { return path.join(app.getPath('userData'), 'settings.json'); } catch { return null; }
}
function readLegacy() {
  const f = legacyFile();
  if (!f) return null;
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

// Read the portable config's syncro block, migrating a legacy userData store
// into it on first run if the portable block is empty.
async function readSyncro() {
  if (!_readConfig) return {};
  let cfg;
  try { cfg = await _readConfig(); } catch { cfg = null; }
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  if (cfg.syncro && typeof cfg.syncro === 'object') return cfg.syncro;

  // No portable creds yet — try to migrate the old per-machine store.
  const legacy = readLegacy();
  if (legacy && (legacy.syncroSubdomain || (legacy.syncroToken && legacy.syncroToken.v))) {
    const migrated = {
      subdomain: String(legacy.syncroSubdomain || '').trim(),
      token: null,
    };
    const tok = unpackToken(legacy.syncroToken); // decrypts DPAPI here, on-machine
    if (tok) migrated.token = packToken(tok); // re-store in portable form
    // Saved through the config lock against the file as it is now, so a save
    // made in the meantime is kept, and a block saved since then is not replaced.
    const keep = async () => {
      const now = (await _readConfig()) || {};
      if (now.syncro && typeof now.syncro === 'object') return;
      now.syncro = migrated;
      if (_writeConfig) await _writeConfig(now);
    };
    try { await (_exclusive ? _exclusive(keep) : keep()); } catch { /* best effort */ }
    return migrated;
  }
  return {};
}

async function getPublic() {
  const s = await readSyncro();
  return { subdomain: (s && s.subdomain) || '', hasToken: !!(s && s.token && s.token.v) };
}

async function getForApi() {
  const s = await readSyncro();
  return { subdomain: (s && s.subdomain) || '', token: unpackToken(s && s.token) };
}

// The subdomain must be a Syncro address (see syncro.syncroHost), because the
// token is sent to whatever host it names. A token belongs to one Syncro
// account, so changing the subdomain without pasting a token removes the
// saved one rather than sending it to a different account.
// Returns { subdomain, hasToken } and, when nothing was saved, { error }.
async function save({ subdomain, token } = {}) {
  if (!_readConfig || !_writeConfig) throw new Error('Settings store not initialised.');
  const { syncroHost, subdomainProblem } = require('./syncro');
  const cfg = (await _readConfig()) || {};
  const cur = (cfg.syncro && typeof cfg.syncro === 'object') ? cfg.syncro : {};
  const next = { subdomain: cur.subdomain || '', token: cur.token || null };
  const newToken = (typeof token === 'string' && token.trim().length) ? token.trim() : null;
  let tokenCleared = false;
  if (subdomain !== undefined) {
    const raw = String(subdomain || '').trim();
    if (raw && !syncroHost(raw)) {
      return { subdomain: cur.subdomain || '', hasToken: !!(cur.token && cur.token.v), error: subdomainProblem(raw) };
    }
    const before = syncroHost(cur.subdomain);
    const after = raw ? syncroHost(raw) : null;
    next.subdomain = raw;
    if (before && before !== after && !newToken && next.token) { next.token = null; tokenCleared = true; }
  }
  if (token === null) next.token = null; // explicit clear
  else if (newToken) next.token = packToken(newToken);
  cfg.syncro = next;
  await _writeConfig(cfg);
  const out = { subdomain: next.subdomain || '', hasToken: !!(next.token && next.token.v) };
  if (tokenCleared) out.tokenCleared = true;
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
//  Emsisoft partner API key + non-secret deploy defaults.
//  Stored in the SAME portable tools.json, obfuscated the same way as the
//  Syncro token, so it travels on the USB stick. `defaults` holds no secrets
//  (preferred product, seat count, which licence option is pre-selected).
// ─────────────────────────────────────────────────────────────────────────

async function readEmsisoft() {
  if (!_readConfig) return {};
  let cfg;
  try { cfg = await _readConfig(); } catch { cfg = null; }
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  return (cfg.emsisoft && typeof cfg.emsisoft === 'object') ? cfg.emsisoft : {};
}

function cleanDefaults(d) {
  d = d && typeof d === 'object' ? d : {};
  const option = ['coupon', 'msp', 'trial'].includes(d.option) ? d.option : 'coupon';
  const product = (typeof d.product === 'string' && d.product.trim()) ? d.product.trim() : 'EAM'; // Home by default
  let seats = parseInt(d.seats, 10);
  if (!(seats > 0)) seats = 1;
  const logToTicket = d.logToTicket !== false; // default on
  const pt = (d.policyTemplate && typeof d.policyTemplate === 'object')
    ? { guid: String(d.policyTemplate.guid || ''), name: String(d.policyTemplate.name || '') }
    : { guid: '', name: '' };
  return { option, product, seats, logToTicket, policyTemplate: pt };
}

async function getEmsisoftPublic() {
  const e = await readEmsisoft();
  return { hasKey: !!(e && e.key && e.key.v), defaults: cleanDefaults(e && e.defaults) };
}

async function getEmsisoftForApi() {
  const e = await readEmsisoft();
  return { key: unpackToken(e && e.key) };
}

async function saveEmsisoft({ key, defaults } = {}) {
  if (!_readConfig || !_writeConfig) throw new Error('Settings store not initialised.');
  const cfg = (await _readConfig()) || {};
  const cur = (cfg.emsisoft && typeof cfg.emsisoft === 'object') ? cfg.emsisoft : {};
  const next = { key: cur.key || null, defaults: cleanDefaults(cur.defaults) };
  if (key === null) next.key = null; // explicit clear
  else if (typeof key === 'string' && key.length) next.key = packToken(key);
  if (defaults !== undefined) next.defaults = cleanDefaults({ ...next.defaults, ...defaults });
  cfg.emsisoft = next;
  await _writeConfig(cfg);
  return { hasKey: !!(next.key && next.key.v), defaults: next.defaults };
}

// ─────────────────────────────────────────────────────────────────────────
//  eBay developer API credentials (App ID / Cert ID) for live price lookups.
//  Stored obfuscated in the portable tools.json, same as the other secrets.
// ─────────────────────────────────────────────────────────────────────────
async function readEbay() {
  if (!_readConfig) return {};
  let cfg;
  try { cfg = await _readConfig(); } catch { cfg = null; }
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  return (cfg.ebay && typeof cfg.ebay === 'object') ? cfg.ebay : {};
}
async function getEbayPublic() {
  const e = await readEbay();
  return { hasKeys: !!(e && e.appId && e.appId.v && e.certId && e.certId.v) };
}
async function getEbayForApi() {
  const e = await readEbay();
  return { appId: unpackToken(e && e.appId), certId: unpackToken(e && e.certId) };
}
async function saveEbay({ appId, certId } = {}) {
  if (!_readConfig || !_writeConfig) throw new Error('Settings store not initialised.');
  const cfg = (await _readConfig()) || {};
  const cur = (cfg.ebay && typeof cfg.ebay === 'object') ? cfg.ebay : {};
  const next = { appId: cur.appId || null, certId: cur.certId || null };
  if (appId === null) next.appId = null;
  else if (typeof appId === 'string' && appId.length) next.appId = packToken(appId.trim());
  if (certId === null) next.certId = null;
  else if (typeof certId === 'string' && certId.length) next.certId = packToken(certId.trim());
  cfg.ebay = next;
  await _writeConfig(cfg);
  return { hasKeys: !!(next.appId && next.appId.v && next.certId && next.certId.v) };
}

// ─────────────────────────────────────────────────────────────────────────
//  Target Components XML Services (account code + XML security code). Stored
//  obfuscated and LOCAL to this machine only — never synced to the repo.
// ─────────────────────────────────────────────────────────────────────────
async function readTarget() {
  if (!_readConfig) return {};
  let cfg; try { cfg = await _readConfig(); } catch { cfg = null; }
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  return (cfg.target && typeof cfg.target === 'object') ? cfg.target : {};
}
async function getTargetPublic() {
  const e = await readTarget();
  return { hasKeys: !!(e && e.account && e.account.v && e.security && e.security.v) };
}
async function getTargetForApi() {
  const e = await readTarget();
  return { account: unpackToken(e && e.account), security: unpackToken(e && e.security) };
}
async function saveTarget({ account, security } = {}) {
  if (!_readConfig || !_writeConfig) throw new Error('Settings store not initialised.');
  const cfg = (await _readConfig()) || {};
  const cur = (cfg.target && typeof cfg.target === 'object') ? cfg.target : {};
  const next = { account: cur.account || null, security: cur.security || null };
  if (account === null) next.account = null;
  else if (typeof account === 'string' && account.length) next.account = packToken(account.trim());
  if (security === null) next.security = null;
  else if (typeof security === 'string' && security.length) next.security = packToken(security.trim());
  cfg.target = next;
  await _writeConfig(cfg);
  return { hasKeys: !!(next.account && next.account.v && next.security && next.security.v) };
}

// ─────────────────────────────────────────────────────────────────────────
//  GitHub token (fine-grained PAT) for syncing the shared part-number database.
// ─────────────────────────────────────────────────────────────────────────
async function readGithub() {
  if (!_readConfig) return {};
  let cfg; try { cfg = await _readConfig(); } catch { cfg = null; }
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  return (cfg.github && typeof cfg.github === 'object') ? cfg.github : {};
}
async function getGithubPublic() { const g = await readGithub(); return { hasToken: !!(g && g.token && g.token.v) }; }
async function getGithubForApi() { const g = await readGithub(); return { token: unpackToken(g && g.token) }; }
async function saveGithub({ token } = {}) {
  if (!_readConfig || !_writeConfig) throw new Error('Settings store not initialised.');
  const cfg = (await _readConfig()) || {};
  const cur = (cfg.github && typeof cfg.github === 'object') ? cfg.github : {};
  const next = { token: cur.token || null };
  if (token === null) next.token = null;
  else if (typeof token === 'string' && token.length) next.token = packToken(token.trim());
  cfg.github = next;
  await _writeConfig(cfg);
  return { hasToken: !!(next.token && next.token.v) };
}

// ─────────────────────────────────────────────────────────────────────────
//  Workshop backup target (TrueNAS / SMB share) for the one-click customer
//  backup flow. Host / share / base folder / username are plain config; the
//  share PASSWORD is obfuscated the same way as every other secret, so the
//  whole target travels on the USB stick. Not strong encryption — the stick is
//  the security boundary (see the header note above).
// ─────────────────────────────────────────────────────────────────────────
async function readBackup() {
  if (!_readConfig) return {};
  let cfg; try { cfg = await _readConfig(); } catch { cfg = null; }
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  return (cfg.backup && typeof cfg.backup === 'object') ? cfg.backup : {};
}
// How long a customer backup is kept on the NAS before it should be deleted.
const BACKUP_KEEP_DAYS_DEFAULT = 30;
function backupKeepDays(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n >= 1 && n <= 3650) ? n : BACKUP_KEEP_DAYS_DEFAULT;
}
// What is wrong with a backup target, in words, or '' when it is fine. The host
// has to be a plain name or IP address and the share and base folder may not
// climb out with "..", so the saved password can only ever go to a real
// \\host\share that the technician typed.
function backupTargetProblem(t) {
  const host = String((t && t.host) || '');
  const share = String((t && t.share) || '');
  const base = String((t && t.base) || '');
  // (An underscore is allowed: Windows and NAS names such as MY_NAS use one.)
  if (host && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(host)) {
    return 'The NAS host must be a plain name or IP address, such as nas01 or 192.168.1.20, with no slashes or spaces.';
  }
  for (const [v, what] of [[share, 'share name'], [base, 'base folder']]) {
    if (/\.\./.test(v) || /^[\\/\u2013\u2014\u2015-]/.test(v) || /[\u0000-\u001f]/.test(v)) {
      return 'The ' + what + ' cannot contain "..", or start with a slash or a hyphen.';
    }
  }
  return '';
}
async function getBackupPublic() {
  const b = await readBackup();
  return {
    host: (b && b.host) || '',
    share: (b && b.share) || '',
    base: (b && b.base) || '',
    username: (b && b.username) || '',
    hasPassword: !!(b && b.password && b.password.v),
    keepDays: backupKeepDays(b && b.keepDays),
  };
}
async function getBackupForApi() {
  const b = await readBackup();
  return {
    host: (b && b.host) || '',
    share: (b && b.share) || '',
    base: (b && b.base) || '',
    username: (b && b.username) || '',
    password: unpackToken(b && b.password),
    keepDays: backupKeepDays(b && b.keepDays),
  };
}
async function saveBackup({ host, share, base, username, password, keepDays } = {}) {
  if (!_readConfig || !_writeConfig) throw new Error('Settings store not initialised.');
  const cfg = (await _readConfig()) || {};
  const cur = (cfg.backup && typeof cfg.backup === 'object') ? cfg.backup : {};
  const next = {
    host: cur.host || '',
    share: cur.share || '',
    base: cur.base || '',
    username: cur.username || '',
    password: cur.password || null,
    keepDays: backupKeepDays(cur.keepDays),
  };
  if (host !== undefined) next.host = String(host || '').trim();
  if (share !== undefined) next.share = String(share || '').trim().replace(/^[\\/]+|[\\/]+$/g, '');
  if (base !== undefined) next.base = String(base || '').trim().replace(/^[\\/]+|[\\/]+$/g, '');
  if (username !== undefined) next.username = String(username || '').trim();
  if (keepDays !== undefined) next.keepDays = backupKeepDays(keepDays);
  const problem = backupTargetProblem(next);
  if (problem) throw new Error(problem);
  // A blank password means "keep the existing one", but only while it still
  // belongs to the same NAS account: if the host or the username changes and no
  // new password is typed, the old one is dropped, so it is never sent to a
  // different server. Pass null to clear it on purpose.
  const lower = (v) => String(v || '').toLowerCase();
  const moved = lower(next.host) !== lower(cur.host) || lower(next.username) !== lower(cur.username);
  let passwordCleared = false;
  if (password === null) next.password = null;
  else if (typeof password === 'string' && password.length) next.password = packToken(password);
  else if (moved && next.password) { next.password = null; passwordCleared = true; }
  cfg.backup = next;
  await _writeConfig(cfg);
  return {
    host: next.host, share: next.share, base: next.base, username: next.username,
    hasPassword: !!(next.password && next.password.v),
    keepDays: next.keepDays,
    passwordCleared,
  };
}

module.exports = {
  configure, getPublic, getForApi, save: oneAtATime(save),
  getEmsisoftPublic, getEmsisoftForApi, saveEmsisoft: oneAtATime(saveEmsisoft),
  getEbayPublic, getEbayForApi, saveEbay: oneAtATime(saveEbay),
  getTargetPublic, getTargetForApi, saveTarget: oneAtATime(saveTarget),
  getGithubPublic, getGithubForApi, saveGithub: oneAtATime(saveGithub),
  getBackupPublic, getBackupForApi, saveBackup: oneAtATime(saveBackup), backupTargetProblem, backupKeepDays,
};
