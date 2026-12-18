'use strict';
// Storage drivers: the laptop look-up (bootdrive:driversLookup) and adding the maker's
// driver it finds (bootdrive:driversAddFound). Plan sections 3.2 to 3.6.
//
// - What the technician typed is matched here, against the makers' own lists; it is never
//   sent anywhere and never logged. Only the chosen model's own file is fetched.
// - The makers' lists are kept in <data>\Drivers-cache as the original signed files, with
//   cache.json { file: { url, fetchedAt, sha256, perModel } }. Every use copies the file
//   into a locked temp folder, checks that copy's SHA-256 against cache.json and runs the
//   signature check and the parser on the copy, never on the cache itself.
// - Writes to the cache go through deps.cacheLock (one at a time, never nested).
// - A result that offers "Add <Maker>'s driver" carries a token; main keeps what the token
//   names (maker, link, checksum, size, chip IDs) for 10 minutes, so the page never sends
//   a link back.
// - Adding: download (64 MB cap, the exact size the maker's list gives), SHA-256, the
//   maker's signature, then the bundled 7za only. Nothing the maker ships is run.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./drivers');
const C = require('./drivers-catalog');
const L = require('./drivers-lookup');
const X = require('./xml-lite');
const I = require('./drivers-ipc');

const MB = 1024 * 1024;
const CACHE_DIR = 'Drivers-cache';
const CACHE_JSON = 'cache.json';
const FRESH_MS = 24 * 60 * 60 * 1000;
const PER_MODEL_MAX = 40;
const TOKEN_MS = 10 * 60 * 1000;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const URLS = {
  dellIndex: 'https://downloads.dell.com/catalog/CatalogIndexPC.cab',
  dellPacks: I.URLS.dellCatalogue,
  hpPlatforms: 'https://hpia.hpcloud.hp.com/ref/platformList.cab',
  lenovo: 'https://download.lenovo.com/cdrt/td/catalogv2.xml',
};
const MAKER = { dell: 'Dell', hp: 'HP', lenovo: 'Lenovo' };
const MSG = {
  admin: 'Looking up a laptop needs TM Toolset to be running as administrator.',
  running: 'A look-up is already running. Wait for it to finish.',
  expired: 'That look-up result has expired. Look the laptop up again.',
  cancelled: 'Cancelled. Nothing was added.',
};

function fErr(code, msg, extra) {
  const e = new Error(msg);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

// ---------------------------------------------------------------------------
// The cache

const cacheDir = (deps) => path.join(deps.getDataDir(), CACHE_DIR);
const okName = (n) => typeof n === 'string' && NAME_RE.test(n) && n !== CACHE_JSON && !/\.tmp-/.test(n);

async function readCache(deps) {
  const out = {};
  if (!deps.getDataDir) return out;
  try {
    const file = path.join(cacheDir(deps), CACHE_JSON);
    const st = await fsp.lstat(file);
    if (!st.isFile() || st.size > 256 * 1024) return out;
    const j = JSON.parse(await fsp.readFile(file, 'utf8'));
    const files = j && typeof j.files === 'object' && !Array.isArray(j.files) ? j.files : {};
    for (const [name, e] of Object.entries(files)) {
      if (!okName(name) || !e || typeof e !== 'object') continue;
      if (!D.isHttpsAllowed(e.url) || !/^[0-9a-f]{64}$/.test(String(e.sha256 || '')) || Number.isNaN(Date.parse(e.fetchedAt))) continue;
      out[name] = { url: String(e.url), fetchedAt: String(e.fetchedAt), sha256: String(e.sha256), perModel: !!e.perModel };
    }
  } catch { /* no cache yet, or unreadable: start again */ }
  return out;
}
const writeCache = (deps, files) => D.writeAtomic(path.join(cacheDir(deps), CACHE_JSON), JSON.stringify({ files }, null, 1) + '\n');

// Store a verified file (already in the locked temp folder) under `name`.
async function cachePut(deps, name, url, src, perModel) {
  if (!deps.getDataDir || !deps.cacheLock || !okName(name)) return;
  const sha = await D.sha256File(src);
  return deps.cacheLock(async () => {
    const dir = cacheDir(deps);
    await fsp.mkdir(dir, { recursive: true });
    await D.plainOrMissing(dir, true);
    const dest = path.join(dir, name);
    await D.plainOrMissing(dest, false);
    const tmp = dest + '.tmp-' + crypto.randomBytes(4).toString('hex');
    await fsp.copyFile(src, tmp);
    if ((await D.sha256File(tmp)) !== sha) { await fsp.rm(tmp, { force: true }).catch(() => {}); return; }
    await D.renameRetry(tmp, dest, deps.renameOpts).catch(async (e) => { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; });
    const files = await readCache(deps);
    files[name] = { url, fetchedAt: new Date().toISOString(), sha256: sha, perModel: !!perModel };
    // At most 40 per-model files: the oldest go.
    const models = Object.entries(files).filter(([, e]) => e.perModel).sort((a, b) => Date.parse(b[1].fetchedAt) - Date.parse(a[1].fetchedAt));
    for (const [n] of models.slice(PER_MODEL_MAX)) { delete files[n]; await fsp.rm(path.join(dir, n), { force: true }).catch(() => {}); }
    await writeCache(deps, files);
  });
}

async function cacheDrop(deps, name) {
  if (!deps.getDataDir || !deps.cacheLock || !okName(name)) return;
  return deps.cacheLock(async () => {
    const files = await readCache(deps);
    delete files[name];
    const p = path.join(cacheDir(deps), name);
    const st = await fsp.lstat(p).catch(() => null);
    if (st && st.isFile()) await fsp.rm(p, { force: true }).catch(() => {});
    await writeCache(deps, files).catch(() => {});
  });
}

// A cache file name for a link: maker prefix, a short hash of the whole link and the
// file's own name, so two links never share a name.
function nameFor(prefix, url) {
  const base = String(url).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(-40);
  return (prefix + '-' + crypto.createHash('sha256').update(String(url)).digest('hex').slice(0, 8) + '-' + base).slice(0, 80);
}

// ---------------------------------------------------------------------------
// Getting one of the makers' files, verified

// lk: { deps, job, tmp, n, fresh, cachedOn, sig: Map } for one look-up or add.
// spec: { name, url, maker, sig: 'authenticode'|'xmldsig'|'none', sha256?, size?, maxBytes, perModel }
async function copyCached(lk, spec, entry, dest) {
  if (!lk.deps.getDataDir) return false;
  const src = path.join(cacheDir(lk.deps), spec.name);
  const st = await fsp.lstat(src).catch(() => null);
  if (!st || !st.isFile() || st.size > spec.maxBytes) { await cacheDrop(lk.deps, spec.name); return false; }
  await fsp.copyFile(src, dest);
  const sha = await D.sha256File(dest);
  if (sha !== entry.sha256 || (spec.sha256 && sha !== spec.sha256)) {
    await fsp.rm(dest, { force: true }).catch(() => {});
    await cacheDrop(lk.deps, spec.name);
    return false;
  }
  return true;
}

async function obtain(lk, spec, noCache) {
  const dest = path.join(lk.tmp, 'f' + (lk.n++) + '-' + spec.name);
  const cache = noCache ? {} : await readCache(lk.deps);
  const entry = cache[spec.name];
  const same = !!(entry && entry.url === spec.url && (!spec.sha256 || entry.sha256 === spec.sha256));
  if (same && !lk.fresh && Date.now() - Date.parse(entry.fetchedAt) < FRESH_MS) {
    if (await copyCached(lk, spec, entry, dest)) return { spec, file: dest, from: 'cache', sha: entry.sha256 };
  }
  try {
    await I.download(lk.deps, lk.job, spec.maker, spec.url, dest, { maxBytes: spec.maxBytes, exactSize: spec.size > 0 ? spec.size : undefined });
  } catch (e) {
    // Offline: an older copy of the same file still works; the card says how old.
    if (e && /-offline$/.test(String(e.code)) && same && await copyCached(lk, spec, entry, dest)) {
      if (!lk.cachedOn || Date.parse(entry.fetchedAt) < Date.parse(lk.cachedOn)) lk.cachedOn = entry.fetchedAt;
      return { spec, file: dest, from: 'cache', sha: entry.sha256, stale: true };
    }
    throw e;
  }
  const sha = await D.sha256File(dest);
  if (spec.sha256 && sha !== spec.sha256) { await fsp.rm(dest, { force: true }).catch(() => {}); throw fErr(spec.maker + '-hash', 'checksum'); }
  return { spec, file: dest, from: 'net', sha };
}

// Signature checks for a batch, one PowerShell run per mode.
async function verify(lk, items) {
  for (const mode of ['authenticode', 'xmldsig']) {
    const these = items.filter((it) => it.spec.sig === mode);
    if (!these.length) continue;
    const map = await I.sigcheck(lk.deps, lk.job, lk.tmp, these.map((it) => it.file), mode);
    for (const it of these) it.ok = D.signerOk(map.get(it.file.toLowerCase()), it.spec.maker);
  }
  for (const it of items) if (it.spec.sig === 'none') it.ok = true;
}

// Get several files; a cached copy that fails its check is dropped and fetched again.
// Returns the items: { spec, file, ok, err }.
async function getMany(lk, specs) {
  const items = [];
  for (const spec of specs) {
    try { items.push(await obtain(lk, spec)); } catch (e) { if (lk.job.cancelled) throw fErr('ECANCELLED', 'Cancelled.'); items.push({ spec, err: e }); }
  }
  const have = items.filter((it) => !it.err);
  await verify(lk, have);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.err || it.ok) continue;
    if (it.from === 'cache') {
      await cacheDrop(lk.deps, it.spec.name);
      try {
        const again = await obtain(lk, it.spec, true);
        await verify(lk, [again]);
        items[i] = again;
        if (again.ok) continue;
      } catch (e) { items[i] = { spec: it.spec, err: e }; continue; }
    }
    items[i] = { spec: it.spec, err: fErr(it.spec.maker + '-sig', 'signature') };
  }
  for (const it of items) if (it.ok && it.from === 'net') await cachePut(lk.deps, it.spec.name, it.spec.url, it.file, it.spec.perModel).catch(() => {});
  return items;
}
async function getOne(lk, spec) {
  const [it] = await getMany(lk, [spec]);
  if (it.err) throw it.err;
  return it;
}

// The one XML file inside a signed CAB (unpacked by the bundled 7za into the locked folder).
async function cabXml(lk, file, maker) {
  const out = path.join(lk.tmp, 'x' + (lk.n++));
  await I.unpack(lk.deps, lk.job, file, out, { code: maker + '-cab', expectType: 'Cab', maxTotal: 64 * MB, maxEntries: 50 });
  const xmls = (await D.walkFiles(out)).filter((f) => /\.xml$/i.test(f.rel));
  if (xmls.length !== 1 || xmls[0].size > 48 * MB) throw fErr(maker + '-list', 'cab');
  return X.decodeText(await fsp.readFile(xmls[0].abs));
}
const readText = async (file, max) => {
  const st = await fsp.lstat(file);
  if (!st.isFile() || st.size > max) throw fErr('EBIG', 'too big');
  return X.decodeText(await fsp.readFile(file));
};

// Parsed lists are kept for the session, keyed by the verified file's checksum.
const memo = new Map();
async function parsedOnce(key, sha, make) {
  const k = key + ':' + sha;
  if (memo.has(k)) return memo.get(k);
  const v = await make();
  memo.set(k, v);
  while (memo.size > 8) memo.delete(memo.keys().next().value);
  return v;
}
const parseOr = (maker, fn) => { try { return fn(); } catch (e) { throw fErr(maker + '-list', (e && e.message) || 'list'); } };

// ---------------------------------------------------------------------------
// Each maker's list of models

async function dellIndex(lk) {
  const it = await getOne(lk, { name: 'CatalogIndexPC.cab', url: URLS.dellIndex, maker: 'dell', sig: 'authenticode', maxBytes: D.LIMITS.catalogue });
  return parsedOnce('dellIndex', it.sha, async () => { const xml = await cabXml(lk, it.file, 'dell'); return parseOr('dell', () => C.dellCatalogIndex(xml)); });
}

// DriverPackCatalog as a second source of Dell names; its systemIDs point at the
// per-model files listed in CatalogIndexPC.
async function dellPackModels(lk, index) {
  const it = await getOne(lk, { name: 'DriverPackCatalog.cab', url: URLS.dellPacks, maker: 'dell', sig: 'authenticode', maxBytes: D.LIMITS.catalogue });
  const models = await parsedOnce('dellPacks', it.sha, async () => { const xml = await cabXml(lk, it.file, 'dell'); return parseOr('dell', () => C.dellPackModels(xml)); });
  const bySid = new Map();
  for (const c of index) for (const cab of c.cabs) if (!bySid.has(cab.systemID)) bySid.set(cab.systemID, cab);
  return models.map((m) => Object.assign({}, m, { cabs: m.systemIDs.map((s) => bySid.get(s)).filter(Boolean) })).filter((m) => m.cabs.length);
}

async function hpModels(lk) {
  const it = await getOne(lk, { name: 'platformList.cab', url: URLS.hpPlatforms, maker: 'hp', sig: 'authenticode', maxBytes: D.LIMITS.catalogue });
  return parsedOnce('hpPlatforms', it.sha, async () => { const xml = await cabXml(lk, it.file, 'hp'); return parseOr('hp', () => C.hpPlatforms(xml)); });
}

async function lenovoModels(lk) {
  const it = await getOne(lk, { name: 'catalogv2.xml', url: URLS.lenovo, maker: 'lenovo', sig: 'xmldsig', maxBytes: D.LIMITS.catalogue });
  return parsedOnce('lenovo', it.sha, async () => { const xml = await readText(it.file, D.LIMITS.catalogue); return parseOr('lenovo', () => C.lenovoModels(xml)); });
}

// ---------------------------------------------------------------------------
// One model's storage driver: { md } (md null = none listed) or { notFound: true }

async function dellDriver(lk, cand) {
  for (const cab of (cand.cabs || []).slice(0, 3)) {
    const it = await getOne(lk, { name: nameFor('dell', cab.url), url: cab.url, maker: 'dell', sig: 'authenticode', sha256: cab.sha256, size: cab.size, maxBytes: D.LIMITS.catalogue, perModel: true });
    const xml = await cabXml(lk, it.file, 'dell');
    const md = parseOr('dell', () => C.dellModelDriver(xml));
    if (md) return { md };
  }
  return { md: null };
}

async function hpDriver(lk, cand) {
  for (const sys of (cand.systems || []).filter((s) => s.release).slice(0, 3)) {
    const url = C.hpRefUrl(sys.id, sys.release);
    const it = await getOne(lk, { name: nameFor('hp', url), url, maker: 'hp', sig: 'authenticode', maxBytes: D.LIMITS.catalogue, perModel: true });
    const xml = await cabXml(lk, it.file, 'hp');
    const md = parseOr('hp', () => C.hpRefStorage(xml));
    if (md) return { md };
  }
  return { md: null };
}

async function lenovoDriver(lk, mt) {
  let list = null;
  for (const win of [11, 10]) {
    const url = C.lenovoMtUrl(mt, win);
    try { list = await getOne(lk, { name: nameFor('lenovo', url), url, maker: 'lenovo', sig: 'none', maxBytes: D.LIMITS.catalogue, perModel: true }); break; }
    catch (e) { if (e && e.code === 'lenovo-http' && e.status === 404) continue; throw e; }
  }
  if (!list) return { notFound: true };
  const pkgs = parseOr('lenovo', () => C.lenovoMtPackages(X.decodeText(fs.readFileSync(list.file))));
  if (!pkgs.length) return { md: null };
  const items = await getMany(lk, pkgs.map((p) => ({ name: nameFor('lenovo', p.url), url: p.url, maker: 'lenovo', sig: 'xmldsig', sha256: p.sha256, maxBytes: MB, perModel: true })));
  const mds = [];
  for (const it of items) {
    if (it.err || !it.ok) { lk.skipped = (lk.skipped || 0) + 1; continue; }
    try { const md = C.lenovoDescriptor(await readText(it.file, MB)); if (md) mds.push(md); } catch { lk.skipped = (lk.skipped || 0) + 1; }
  }
  return { md: C.pickNewest(mds) };
}

// ---------------------------------------------------------------------------
// Tokens for choices and offers (held in main, never a link from the page)

const tokens = new Map();
function putToken(v) {
  const now = Date.now();
  for (const [k, t] of tokens) if (t.expires <= now) tokens.delete(k);
  while (tokens.size >= 200) tokens.delete(tokens.keys().next().value);
  const t = crypto.randomBytes(16).toString('hex');
  tokens.set(t, Object.assign({ expires: now + TOKEN_MS }, v));
  return t;
}
function getToken(t, type) {
  if (!TOKEN_RE.test(String(t || ''))) return null;
  const v = tokens.get(t);
  if (!v || v.type !== type) return null;
  if (v.expires <= Date.now()) { tokens.delete(t); return null; }
  return v;
}

// ---------------------------------------------------------------------------
// bootdrive:driversLookup

async function resolveModel(lk, maker, cand, mt) {
  let r;
  const theMt = maker === 'lenovo' ? (mt || (cand.types || [])[0] || '') : '';
  if (maker === 'dell') r = await dellDriver(lk, cand);
  else if (maker === 'hp') r = await hpDriver(lk, cand);
  else r = await lenovoDriver(lk, theMt);
  const model = (cand.names || [])[0] || '';
  if (r.notFound) return { card: L.resultText('notfound', { maker, typed: lk.typed || model, cachedOn: lk.cachedOn }), kind: 'notfound' };
  const md = r.md;
  const cov = L.coverage(md, lk.index);
  const card = L.resultText(cov.kind, {
    maker, model, mt: theMt, typed: lk.typed, family: cov.family, title: md && md.title, version: md && md.version, size: md && md.size,
    libMajors: cov.libMajors, mode: lk.mode, hpPack: !!(lk.index && lk.index.packs && lk.index.packs.hp), cachedOn: lk.cachedOn,
  });
  if (card.button && card.button.action === 'add' && md && (maker === 'dell' || maker === 'hp')) {
    card.button.token = putToken({ type: 'offer', maker, model, url: md.url, sha256: md.sha256, size: md.size, ids: md.ids || [], family: cov.family, version: md.version, title: md.title });
  }
  return { card, kind: cov.kind };
}

async function lookupIn(lk, plan, q) {
  if (plan.kind === 'mt') {
    const cand = C.lenovoByType(await lenovoModels(lk), plan.mt);
    if (!cand) return { card: L.resultText('notfound', { maker: 'lenovo', typed: lk.typed, cachedOn: lk.cachedOn }), kind: 'notfound', maker: 'lenovo' };
    return Object.assign(await resolveModel(lk, 'lenovo', cand, plan.mt), { maker: 'lenovo' });
  }
  const found = []; const failed = [];
  for (const maker of plan.makers) {
    try {
      let ms = [];
      if (maker === 'dell') {
        const index = await dellIndex(lk);
        ms = L.matchModels(q, index);
        if (!ms.length) ms = L.matchModels(q, await dellPackModels(lk, index));
      } else if (maker === 'hp') ms = L.matchModels(q, await hpModels(lk));
      else {
        const models = await lenovoModels(lk);
        if (plan.mt) { const c = C.lenovoByType(models, plan.mt); if (c) ms.push({ id: c.id, name: c.names[0], score: -1, candidate: c, mt: plan.mt }); }
        for (const m of L.matchModels(q, models)) if (!ms.some((x) => x.id === m.id)) ms.push(m);
      }
      for (const m of ms) found.push(Object.assign({ maker }, m));
    } catch (e) {
      if (lk.job.cancelled || (e && e.code === 'ECANCELLED')) throw e;
      if (plan.makers.length === 1) throw e;
      failed.push(e);
    }
  }
  if (!found.length) {
    if (failed.length && failed.length === plan.makers.length) throw failed[0];
    const one = plan.makers.length === 1 ? plan.makers[0] : null;
    return { card: L.resultText(one ? 'notfound' : 'notfound-any', { maker: one, typed: lk.typed, cachedOn: lk.cachedOn }), kind: one ? 'notfound' : 'notfound-any', maker: one || 'any' };
  }
  if (found.length === 1) return Object.assign(await resolveModel(lk, found[0].maker, found[0].candidate, found[0].mt), { maker: found[0].maker });
  found.sort((a, b) => a.score - b.score);
  const choices = found.slice(0, 8).map((m) => ({
    label: L.whoText(m.maker, L.choiceLabel(m)),
    token: putToken({ type: 'choice', maker: m.maker, candidate: m.candidate, mt: m.mt || '', typed: lk.typed }),
  }));
  return { card: L.resultText('choose', { choices, cachedOn: lk.cachedOn }), kind: 'choose', maker: plan.makers.length === 1 ? plan.makers[0] : 'any' };
}

// The words for a look-up that couldn't finish.
function lookupError(e) {
  const code = String((e && e.code) || 'error');
  const m = /^(dell|hp|lenovo)-(.+)$/.exec(code);
  if (m) {
    const M = MAKER[m[1]];
    switch (m[2]) {
      case 'offline': return M + "'s server couldn't be reached, and there is no saved copy of its list. Check the internet connection and try again.";
      case 'sig': return M + "'s list wasn't signed by " + M + ", so it wasn't used. Try again later.";
      case 'hash': return M + "'s list didn't match its checksum, so it wasn't used. Try again later.";
      case 'http': return M + "'s server didn't send its list. Try again later.";
      case 'size': case 'big': return M + "'s list wasn't the expected size, so it wasn't used. Try again later.";
      case 'host': return M + "'s server sent TM Toolset somewhere else, so nothing was downloaded.";
      default: return M + "'s list couldn't be read, so the look-up stopped. Try again later.";
    }
  }
  if (code === 'ESIG') return "The signature check couldn't run, so the look-up stopped. Try again.";
  if (code === 'ESPACE') return (e && e.message) || "There isn't enough free space on the system drive.";
  if (code === 'EUNREACH') return (e && e.message) || I.MSG.unreachable;
  return "The look-up couldn't finish (" + D.ascii(code, 20) + '). Try again.';
}

let lookupRunning = false;

async function lookup(deps, args) {
  const a = args || {};
  let plan = null; let q = ''; let choice = null; let typed = '';
  if (a.token) {
    choice = getToken(a.token, 'choice');
    if (!choice) return { ok: false, error: MSG.expired };
    typed = choice.typed;
  } else {
    const c = L.cleanQuery(a.text);
    if (!c.ok) return { ok: false, error: c.error };
    q = c.text; typed = c.text;
    plan = L.lookupPlan(q);
    // Makers without a list: the card needs nothing from the network.
    if (plan.kind === 'nolist') {
      deps.tmLog('bootdrive', 'drivers-lookup', 'ok', D.ascii(plan.maker, 10) + ' nolist');
      return { ok: true, data: { card: L.resultText('nolist', { maker: plan.maker, typed }) } };
    }
  }
  if (!deps.isElevated()) return { ok: false, error: MSG.admin };
  if (lookupRunning) return { ok: false, error: MSG.running };
  lookupRunning = true;
  let tmp = null;
  const lk = { deps, job: { cancelled: false, child: null, abort: null }, tmp: null, n: 0, fresh: false, cachedOn: null, typed, index: null, mode: 'pc', skipped: 0 };
  let maker = choice ? choice.maker : (plan.makers ? plan.makers.join('+') : plan.maker);
  try {
    const ctx = await deps.bootContext(false);
    lk.mode = ctx.mode === 'stick' ? 'stick' : 'pc';
    if (!ctx.dirError) {
      const read = await D.readIndex(I.storageDir(ctx)).catch(() => ({ state: 'damaged', index: null }));
      lk.index = read.state === 'ready' ? read.index : null;
    }
    tmp = await deps.bootLockedDir('tm-drv-');
    lk.tmp = tmp;
    const r = choice ? Object.assign(await resolveModel(lk, choice.maker, choice.candidate, choice.mt), { maker: choice.maker }) : await lookupIn(lk, plan, q);
    maker = r.maker || maker;
    deps.tmLog('bootdrive', 'drivers-lookup', 'ok', D.ascii(maker, 20) + ' ' + r.kind + (lk.cachedOn ? ' cached' : '') + (lk.skipped ? ', ' + lk.skipped + ' skipped' : ''));
    return { ok: true, data: { card: r.card } };
  } catch (e) {
    deps.tmLog('bootdrive', 'drivers-lookup', 'failed', D.ascii(maker, 20) + ' ' + D.ascii((e && e.code) || 'error', 30));
    return { ok: false, error: lookupError(e) };
  } finally {
    lookupRunning = false;
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// bootdrive:driversAddFound

const addFailCard = (off) => L.resultText('addfail', { maker: off.maker, model: off.model });
const notInsideCard = (off) => L.resultText('notinside', { maker: off.maker, model: off.model });

async function addFound(deps, job, args) {
  const token = args && args.token;
  const off = getToken(token, 'offer');
  if (!off) return { ok: false, error: MSG.expired };
  const M = MAKER[off.maker];
  const say = (t, pct) => { if (!job.cancelled) deps.bootSend({ phase: 'drivers', text: t, pct: typeof pct === 'number' ? pct : -1 }); };
  let tmp = null; let step = 'start';
  try {
    const lib = await I.ownLibrary(deps);
    tmp = await deps.bootLockedDir('tm-drv-');
    const file = path.join(tmp, off.maker === 'hp' ? 'softpaq.exe' : 'package.exe');
    const label = 'Downloading ' + M + "'s driver";
    say(label + '…', 0);
    step = 'download';
    await I.download(deps, job, off.maker, off.url, file, {
      maxBytes: D.LIMITS.lookupDriver, exactSize: off.size > 0 ? off.size : undefined,
      onBytes: (got, total) => say(label + ' · ' + Math.max(1, Math.round(got / MB)) + ' of ' + Math.max(1, Math.round((total || off.size) / MB)) + ' MB', total || off.size ? Math.round((got / (total || off.size)) * 100) : -1),
    });
    say('Checking ' + M + "'s signature…", -1);
    step = 'hash';
    if ((await (deps.sha256File || D.sha256File)(file)) !== String(off.sha256).toLowerCase()) throw fErr(off.maker + '-hash', 'checksum');
    step = 'sig';
    await I.checkMakerSig(deps, job, tmp, file, off.maker, off.maker + '-sig');
    say('Taking out the storage driver…', -1);
    step = 'unpack';
    const out = path.join(tmp, 'x');
    try {
      if (off.maker === 'hp') {
        let listing;
        try { listing = I.parseSlt(await deps.list7z(file, { type: '7z' })); }
        catch (e) { if (job.cancelled) throw fErr('ECANCELLED', 'Cancelled.'); throw fErr('hp-7z', 'not 7z'); }
        const o = String(listing.header.Offset || ''); const p = String(listing.header['Physical Size'] || '');
        if (!/^\d+$/.test(o) || !/^\d+$/.test(p)) throw fErr('hp-7z', 'no offset');
        const tail = await D.peTailFile(file, { offset: Number(o), physicalSize: Number(p) }).catch(() => ({ ok: false, why: 'read' }));
        if (!tail.ok) throw fErr('hp-tail', 'tail ' + D.ascii(tail.why, 30));
        await I.unpack(deps, job, file, out, { code: 'hp-7z', type: '7z', expectType: '7z', tailOk: true });
      } else {
        await I.unpack(deps, job, file, out, { code: 'dell-7z' });
      }
    } catch (e) {
      if (job.cancelled || (e && e.code === 'ECANCELLED')) throw fErr('ECANCELLED', 'Cancelled.');
      if (e && (e.code === off.maker + '-7z' || e.code === 'E7ZLIST' || e.code === 'E7ZTYPE')) {
        deps.tmLog('bootdrive', 'drivers-add-found', 'failed', off.maker + ' cannot unpack');
        return { ok: false, error: addFailCard(off).text, card: addFailCard(off) };
      }
      throw e;
    }
    const files = await D.walkFiles(out);
    if (!files.some((f) => /\.inf$/i.test(f.rel))) {
      deps.tmLog('bootdrive', 'drivers-add-found', 'failed', off.maker + ' no inf');
      return { ok: false, error: addFailCard(off).text, card: addFailCard(off) };
    }
    step = 'select';
    say('Checking the driver…', -1);
    const ids = new Set((off.ids || []).map(D.venDev).filter(Boolean));
    const filter = ids.size ? (r) => r.drivers.some((d) => d.role === 'bind' && d.ids.some((id) => ids.has(D.venDev(id)))) : null;
    let r;
    try { r = await I.addOwnFrom(deps, job, lib, out, { title: L.whoText(off.maker, off.model) + ' storage', from: off.maker }, filter); }
    catch (e) {
      if (e && e.code === 'ENOSTORAGE') {
        deps.tmLog('bootdrive', 'drivers-add-found', 'failed', off.maker + ' not inside');
        return { ok: false, error: notInsideCard(off).text, card: notInsideCard(off) };
      }
      throw e;
    }
    tokens.delete(token);
    deps.tmLog('bootdrive', 'drivers-add-found', 'ok', off.maker + ', ' + r.releases.length + ' folders, ' + r.entry.drivers + ' drivers, ' + I.mbText(r.releases.reduce((s, x) => s + x.bytes, 0)) + ', ' + r.catBad + ' cat dropped');
    return { ok: true, data: { drivers: await I.statusFor(lib.ctx), id: r.entry.id, toast: 'Added ' + M + "'s driver to Your own drivers." } };
  } catch (e) {
    if (!job.driversCommitted && (job.cancelled || (e && e.code === 'ECANCELLED'))) {
      deps.tmLog('bootdrive', 'drivers-add-found', 'cancelled', off.maker + ' ' + step);
      return { ok: false, cancelled: true, error: MSG.cancelled };
    }
    const code = String((e && e.code) || 'error');
    deps.tmLog('bootdrive', 'drivers-add-found', 'failed', off.maker + ' ' + D.ascii(code, 30) + (e && e.log ? ' (' + e.log + ')' : ''));
    if (job.driversCommitted) return { ok: false, error: 'The driver was copied, but the list of storage drivers could not be written (' + D.ascii(code, 20) + '). Nothing was added. Try again.' };
    const short = code.replace(/^(dell|hp)-/, '');
    if (short === 'hash') return { ok: false, error: M + "'s driver didn't match the checksum in " + M + "'s list, so it was thrown away. Try again later." };
    if (short === 'sig') return { ok: false, error: M + "'s driver wasn't signed by " + (off.maker === 'hp' ? 'HP Inc.' : 'Dell') + ', so it was thrown away.' };
    if (short === 'tail') return { ok: false, error: "HP's package had unexpected data in it, so it was thrown away." };
    if (short === 'offline') return { ok: false, error: M + "'s server couldn't be reached. Check the internet connection and try again." };
    if (short === 'size' || short === 'big') return { ok: false, error: M + "'s driver wasn't the size " + M + "'s list gives, so it was thrown away. Try again later." };
    if (short === 'host') return { ok: false, error: M + "'s server sent TM Toolset somewhere else, so nothing was downloaded." };
    if (short === 'http') return { ok: false, error: M + "'s server didn't send the driver. Try again later." };
    if (['ELINK', 'EPATH', 'ELONG', 'EBIG'].includes(code) && step === 'unpack') return { ok: false, error: M + "'s package held something TM Toolset doesn't unpack, so it was thrown away." };
    if (['ECATBAD', 'EDAMAGED', 'EUNREACH', 'ESPACE', 'EBIG'].includes(code)) return { ok: false, error: e.message };
    if (code === 'ESIG') return { ok: false, error: "The signature check on " + M + "'s driver couldn't run, so it wasn't used. Try again." };
    return { ok: false, error: M + "'s driver could not be added (" + D.ascii(code, 20) + '). Nothing was changed. Try again.' };
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

function register(ipcMain, deps, helpers) {
  ipcMain.handle('bootdrive:driversLookup', async (_evt, args) => {
    { const brBusy = deps.bootRepairRefusal(); if (brBusy) return brBusy; }
    try { return await lookup(deps, args); } catch (err) { return deps.bootFail(err); }
  });
  ipcMain.handle('bootdrive:driversAddFound', helpers.withJob((job, args) => addFound(deps, job, args)));
}

module.exports = {
  URLS, CACHE_DIR, CACHE_JSON, FRESH_MS, PER_MODEL_MAX, TOKEN_MS, MSG,
  register, lookup, addFound, cachePut, cacheDrop, readCache, nameFor, getMany, getOne, putToken, getToken, lookupError,
  _reset: () => { memo.clear(); tokens.clear(); lookupRunning = false; },
};
