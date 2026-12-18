'use strict';
// Storage drivers: the main-process handlers (bootdrive:drivers*) and the work behind
// them. main.js calls register(ipcMain, deps) and passes everything Electron- or
// process-specific in `deps`, so this file can be tested with stubs.
//
// Stage 3 (this file so far): getting Dell's and HP's WinPE driver packs, keeping only
// their storage drivers, and the library's status for bootdrive:list.
//
// Rules this file keeps (plan sections 1.5, 1.6, 2, 6):
// - every download is https from the makers' own hosts (drivers-net.js)
// - a pack is used only when its SHA-256 equals the maker's value AND its Authenticode is
//   Valid, Code Signing, organisation exactly the maker's; HP's also passes the tail check
// - nothing a maker ships is run: only the bundled 7za unpacks, and only into a folder
//   only administrators can write to (bootLockedDir); archives with link entries, odd
//   attributes or unsafe names are refused before anything is unpacked
// - the library changes only at the very end, by renaming finished folders into place;
//   a cancel or failure before that leaves it exactly as it was
// - logs carry codes, counts, sizes and the makers' signer names only

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./drivers');
const C = require('./drivers-catalog');
const N = require('./drivers-net');
const X = require('./xml-lite');

const MB = 1024 * 1024;
const URLS = {
  dellCatalogue: 'https://downloads.dell.com/catalog/DriverPackCatalog.cab',
  hpIndex: 'https://ftp.hp.com/pub/caps-softpaq/cmit/HP_WinPE_DriverPack.html',
};
const MAKER_NAME = { dell: 'Dell', hp: 'HP' };
const PACK_NAME = { dell: 'Dell WinPE 11 driver pack', hp: 'HP WinPE driver pack' };
// Free space the system drive needs before the first download (download + unpacked +
// headroom, measured on Dell A11 and HP 3.40: HP's SoftPaq unpacks to about 400 MB).
const SPACE = { dell: 130 * MB, hp: 560 * MB, headroom: 100 * MB };

const LOCKED_RE = /^tm-(drv|ventoy)-[0-9a-f-]{36}$/;
const LOCKED_RECORD = 'locked-temp.json';
const LOCKED_AGE_MS = 60 * 60 * 1000;
const LEFTOVER_RE = /^(Dell-WinPE|HP-WinPE|Own)\.(tmnew|tmold|tmcopy)$/i;
const INDEX_TMP_RE = /^tm-drivers\.json\.tmp-[0-9a-f]{8}$/;

function dErr(code, msg, extra) {
  const e = new Error(msg);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}
const mbText = (n) => (Math.round((Number(n) / MB) * 10) / 10).toFixed(1) + ' MB';
const mbWhole = (n) => Math.max(1, Math.round(Number(n) / MB)) + ' MB';

// ---------------------------------------------------------------------------
// Where the library is

// The storage drivers folder for this context. From a stick: <L>:\TM-Tools\Drivers\Storage
// (the TM Rescue layout, the same folder every stick gets). From a PC: <library>\Drivers.
function storageDir(ctx) {
  if (ctx && ctx.mode === 'stick' && ctx.drive && ctx.drive.root) return path.join(ctx.drive.root, ...D.STORAGE_DIR.split('\\'));   // tests
  if (ctx && ctx.mode === 'stick' && ctx.drive && /^[A-Za-z]$/.test(String(ctx.drive.letter || ''))) {
    return path.win32.join(ctx.drive.letter.toUpperCase() + ':\\', D.STORAGE_DIR);
  }
  return path.join(String((ctx && ctx.dir) || ''), 'Drivers');
}

// bootdrive:list data.drivers (no network). runningStick comes with the stick work.
async function statusFor(ctx) {
  const where = ctx && ctx.mode === 'stick' ? 'stick' : 'pc';
  if (!ctx || ctx.dirError) return Object.assign(D.driversStatus('none', null, where), { runningStick: null });
  const { state, index } = await D.readIndex(storageDir(ctx)).catch(() => ({ state: 'damaged', index: null }));
  // The stick TM Toolset runs from: its automatic loading (4.9), when it is a TM boot stick.
  const runningStick = await require('./drivers-stick').runningStick(ctx, state === 'ready' ? index : null).catch(() => null);
  return Object.assign(D.driversStatus(state, index, where), { runningStick });
}

// Leftover working folders directly under the library (a run that was cut short):
// only the fixed names, only plain folders. Also a half-written index's temp file.
async function cleanLibrary(dir) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  let n = 0;
  for (const e of entries) {
    const p = path.join(dir, e.name);
    const st = await fsp.lstat(p).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory() && LEFTOVER_RE.test(e.name)) { await fsp.rm(p, { recursive: true, force: true }).catch(() => {}); n++; }
    else if (st.isFile() && INDEX_TMP_RE.test(e.name)) { await fsp.rm(p, { force: true }).catch(() => {}); n++; }
  }
  return n;
}

// ---------------------------------------------------------------------------
// The record of locked temp folders (so only folders this app made are ever cleaned)

let recordChain = Promise.resolve();
const withRecord = (fn) => { const run = recordChain.then(fn, fn); recordChain = run.catch(() => {}); return run; };

async function readRecord(file) {
  try {
    const st = await fsp.lstat(file);
    if (!st.isFile() || st.size > 256 * 1024) return [];
    const j = JSON.parse(await fsp.readFile(file, 'utf8'));
    return Array.isArray(j && j.folders) ? j.folders.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && LOCKED_RE.test(x[0]) && Number.isFinite(x[1])) : [];
  } catch { return []; }
}
const writeRecord = (file, folders) => D.writeAtomic(file, JSON.stringify({ folders: folders.slice(-200) }) + '\n');

// Folders this running app made (main's bootLockedDir calls markLive for each). They
// may be in use by any job (a fetch, a look-up, Boot repair), so cleanLocked never
// removes them, whatever the record on disk says: that record can be written without
// administrator rights, so it is only ever trusted to make a folder look younger.
const liveLocked = new Set();
function markLive(name) { if (LOCKED_RE.test(String(name || ''))) liveLocked.add(String(name)); }

// main's bootLockedDir calls this for every folder it makes (the name only).
function recordLocked(dataDir, name, now) {
  if (!LOCKED_RE.test(String(name || ''))) return Promise.resolve();
  const file = path.join(dataDir, LOCKED_RECORD);
  return withRecord(async () => {
    const list = (await readRecord(file)).filter((x) => x[0] !== name);
    list.push([name, Number(now) || Date.now()]);
    await fsp.mkdir(dataDir, { recursive: true });
    await writeRecord(file, list);
  });
}

// Remove recorded folders older than an hour from tempRoot (%SystemRoot%\Temp). A folder
// that isn't recorded, doesn't match the name pattern, isn't a plain folder, or was made
// by this running app is never touched. Its age is the younger of the record's time and
// the folder's own last-change time (only administrators can change that), so a record
// rewritten to an old time can't get a folder removed early. fs.rm unlinks links found
// inside rather than following them.
function cleanLocked(dataDir, tempRoot, now) {
  const file = path.join(dataDir, LOCKED_RECORD);
  const t = Number(now) || Date.now();
  return withRecord(async () => {
    const list = await readRecord(file);
    if (!list.length) return { removed: 0, kept: 0 };
    const keep = []; let removed = 0;
    for (const [name, at] of list) {
      const p = path.join(tempRoot, name);
      const st = await fsp.lstat(p).catch(() => null);
      if (!st) continue;                                        // gone: forget it
      if (st.isSymbolicLink() || !st.isDirectory()) continue;   // not ours to remove: forget it
      const since = Math.max(Number(at) || 0, Number(st.mtimeMs) || 0);
      if (liveLocked.has(name) || t - since < LOCKED_AGE_MS) { keep.push([name, at]); continue; }
      await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
      if (await fsp.lstat(p).then(() => true, () => false)) keep.push([name, at]); else removed++;
    }
    await writeRecord(file, keep).catch(() => {});
    return { removed, kept: keep.length };
  });
}

// ---------------------------------------------------------------------------
// Archive listings (7za l -slt) and the checks made before anything is unpacked

// -> { header: {Key: value}, warnings: [lines], entries: [{Key: value}] }
function parseSlt(out) {
  const lines = String(out || '').split(/\r?\n/);
  const header = {}; const warnings = []; const entries = [];
  let part = 0; let cur = null;
  for (const line of lines) {
    if (part === 0) { if (/^--\s*$/.test(line)) part = 1; continue; }
    if (part === 1) {
      if (/^-{5,}\s*$/.test(line)) { part = 2; continue; }
      const m = /^(.+?) =(?: (.*))?$/.exec(line);
      if (m) { if (!(m[1] in header)) header[m[1]] = (m[2] || '').trim(); } else if (line.trim()) warnings.push(line.trim());
      continue;
    }
    if (!line.trim()) { if (cur) { entries.push(cur); cur = null; } continue; }
    const m = /^(.+?) =(?: (.*))?$/.exec(line);
    if (!m) continue;
    if (!cur) cur = {};
    if (!(m[1] in cur)) cur[m[1]] = m[2] || '';
  }
  if (cur) entries.push(cur);
  if (part !== 2) throw dErr('E7ZLIST', 'The archive listing was not in the expected form.');
  return { header, warnings, entries };
}

const WIN_ATTR_OK = new Set(['R', 'H', 'S', 'D', 'A', 'N', '.']);

// Refuse (throw) anything unsafe in a listing. opts: { root (the folder it will be
// unpacked into), maxTotal, maxEntries, type (expected archive type, e.g. 'Cab', '7z') }.
function checkListing(parsed, opts) {
  const o = opts || {};
  const { header, entries } = parsed;
  if (o.type && String(header.Type || '').toLowerCase() !== String(o.type).toLowerCase()) throw dErr('E7ZTYPE', 'The archive is not the expected kind (' + D.ascii(header.Type, 20) + ').');
  if (entries.length > (o.maxEntries || D.LIMITS.entries)) throw dErr('EBIG', 'The archive has too many files in it.');
  let total = 0;
  for (const e of entries) {
    const raw = String(e.Path || '');
    const rel = raw.replace(/\\/g, '/');
    if (!rel || !D.safeRel(rel)) throw dErr('EPATH', 'The archive holds a file with a name that is not allowed.');
    if (o.root && !D.absOk(o.root, rel)) throw dErr('ELONG', "A driver's path is too long to unpack.");
    for (const k of ['Symbolic Link', 'Hard Link', 'Link']) {
      if (String(e[k] || '').trim()) throw dErr('ELINK', 'The archive holds a link.');
    }
    for (const tok of String(e.Attributes || '').trim().split(/\s+/).filter(Boolean)) {
      if (/^[A-Z.]+$/.test(tok)) {
        for (const ch of tok) if (!WIN_ATTR_OK.has(ch)) throw dErr('ELINK', 'The archive holds an item with unexpected attributes.');
      } else if (/^[-dlbcps][-rwxsStT]{9}$/.test(tok)) {
        if (tok[0] !== '-' && tok[0] !== 'd') throw dErr('ELINK', 'The archive holds a link.');
      } else throw dErr('ELINK', 'The archive holds an item with unexpected attributes.');
    }
    const size = String(e.Size || '').trim();
    if (size && !/^\d{1,15}$/.test(size)) throw dErr('E7ZLIST', 'The archive listing was not in the expected form.');
    total += size ? Number(size) : 0;
  }
  if (total > (o.maxTotal || D.LIMITS.listedTotal)) throw dErr('EBIG', 'The archive unpacks to more than expected.');
  return { total, entries: entries.length };
}

// After unpacking: every item is a plain file or folder (no links), inside the root.
async function assertTreeInside(root) {
  const files = await D.walkFiles(root);
  for (const f of files) {
    const r = path.relative(root, f.abs);
    if (!r || r.startsWith('..') || path.isAbsolute(r)) throw dErr('ELINK', 'An unpacked file is outside its folder.');
  }
  return files;
}

// 7za's exit code 1 is a warning. It is accepted only where allowed (the makers' signed
// packs, whose signature follows the archive and was checked first) and only when the
// one warning is that data follows the archive. `out` is 7za's stdout and stderr together:
// 7-Zip prints its warnings on stdout as well as stderr, depending on the version.
const TAIL_LINE_RE = /^(WARNINGS?:?|Warnings: \d+|Archives? with Warnings(: \d+)?|There are (some )?data after the end of (the )?(archive|payload)\.?)$/i;
const BAD_LINE_RE = /error|warning|cannot|can not|can't|unsupported|unexpected|failed|crc|is not|corrupt|denied|dangerous|symbolic|unavailable|truncated|headers?\b.*\b(error|end)/i;
function tailOnlyWarning(out) {
  const lines = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.some((l) => /^There are (some )?data after the end of (the )?(archive|payload)\.?$/i.test(l))) return false;
  return lines.every((l) => TAIL_LINE_RE.test(l) || !BAD_LINE_RE.test(l));
}

// ---------------------------------------------------------------------------
// Signatures (sigcheck.ps1)

// mode 'authenticode' | 'xmldsig'. Returns Map(lower-case path -> result).
async function sigcheck(deps, job, tmp, files, mode) {
  const listFile = path.join(tmp, 'sig-' + crypto.randomBytes(4).toString('hex') + '.txt');
  await fsp.writeFile(listFile, files.join('\r\n') + '\r\n', 'utf8');
  try {
    const out = await deps.runPowerShellScript({
      scriptPath: path.join(deps.scriptDir || __dirname, 'sigcheck.ps1'),
      scriptArgs: ['-Mode', mode || 'authenticode', '-ListFile', listFile],
      timeoutMs: 600000,
      onChild: (c) => { job.child = c; },
    });
    job.child = null;
    if (!out || out.ok !== true || !Array.isArray(out.files)) throw dErr('ESIG', 'The signature check could not run.');
    const map = new Map();
    for (const r of out.files) if (r && typeof r.path === 'string') map.set(r.path.toLowerCase(), r);
    return map;
  } catch (e) {
    job.child = null;
    if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
    if (e && e.code) throw e;
    throw dErr('ESIG', 'The signature check could not run.');
  } finally {
    await fsp.rm(listFile, { force: true }).catch(() => {});
  }
}

// The organisations seen, for the log (public company names, ASCII, short).
const orgsSeen = (r) => (r && Array.isArray(r.orgs) ? r.orgs.map((o) => D.ascii(o, 40)).filter(Boolean).slice(0, 3).join('; ') : '') || 'none';

async function checkMakerSig(deps, job, tmp, file, maker, code) {
  const map = await sigcheck(deps, job, tmp, [file], 'authenticode');
  const r = map.get(file.toLowerCase());
  if (!D.signerOk(r, maker)) throw dErr(code, MAKER_NAME[maker] + "'s file wasn't signed by " + MAKER_NAME[maker] + '.', { log: 'status ' + D.ascii(r && r.status, 20) + ', eku ' + !!(r && r.ekuCodeSign) + ', orgs ' + orgsSeen(r) });
  return D.SIGNERS[maker].find((o) => r.orgs.includes(o));
}

// Every binding INF's .cat must be signed by Microsoft's hardware programme; a release
// folder whose catalogue fails is dropped. Returns { kept, catBad }.
async function checkCats(deps, job, tmp, releases) {
  const want = [];
  for (const r of releases) {
    for (const d of r.drivers.filter((x) => x.role === 'bind')) {
      const f = r.files.find((x) => (r.rel + '/' + x.rel).toLowerCase() === (d.inf.slice(0, d.inf.lastIndexOf('/')) + '/' + d.cat).toLowerCase());
      if (f) want.push({ r, abs: f.abs });
      else want.push({ r, abs: null });
    }
  }
  const paths = [...new Set(want.filter((w) => w.abs).map((w) => w.abs))];
  const map = paths.length ? await sigcheck(deps, job, tmp, paths, 'authenticode') : new Map();
  const bad = new Set();
  for (const w of want) if (!w.abs || !D.signerOk(map.get(w.abs.toLowerCase()), 'microsoft')) bad.add(w.r);
  return { kept: releases.filter((r) => !bad.has(r)), catBad: bad.size };
}

// ---------------------------------------------------------------------------
// Unpacking with the bundled 7za

// Free bytes on the drive that holds `dir`. A folder that doesn't exist yet (a first copy
// to a stick) is measured at the nearest folder above it that does.
async function freeBytes(deps, dir) {
  try {
    if (deps.freeBytes) return await deps.freeBytes(dir);
    let d = path.resolve(String(dir));
    for (let i = 0; i < 64; i++) {
      try {
        const s = await fsp.statfs(d);
        return Number(s.bavail) * Number(s.bsize);
      } catch (e) {
        const up = path.dirname(d);
        if (!e || e.code !== 'ENOENT' || up === d) return null;
        d = up;
      }
    }
    return null;
  } catch { return null; }
}
const driveOf = (p) => { const m = /^([A-Za-z]):/.exec(String(p || '')); return m ? m[1].toUpperCase() + ':' : 'the system drive'; };

function spaceError(where, need) {
  return dErr('ESPACE', "There isn't enough free space on " + driveOf(where) + ' to unpack the drivers (about ' + mbWhole(need) + ' needed). Free some space and try again.');
}

// List (with the checks) then unpack `archive` into `outDir`. opts: { type, expectType,
// filters, tailOk, code (the maker's failure code), maxTotal, maxEntries }. Returns
// { header, total }.
async function unpack(deps, job, archive, outDir, opts) {
  const o = opts || {};
  let out;
  try { out = await deps.list7z(archive, o.type ? { type: o.type } : {}); }
  catch (e) { if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.'); throw dErr(o.code || 'E7Z', 'The archive could not be opened.'); }
  if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
  const parsed = parseSlt(out);
  const sum = checkListing(parsed, { root: outDir, type: o.expectType, maxTotal: o.maxTotal, maxEntries: o.maxEntries });
  const free = await freeBytes(deps, path.dirname(outDir));
  if (free != null && free < sum.total + 50 * MB) throw spaceError(outDir, sum.total + 50 * MB);
  await fsp.mkdir(outDir, { recursive: true });
  const args = ['x', '-y'];
  if (o.type) args.push('-t' + o.type);
  args.push('-o' + outDir, archive);
  for (const f of o.filters || []) args.push(f);
  let r;
  try { r = await deps.run7zCode(args, (c) => { job.child = c; }); }
  catch (e) { job.child = null; if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.'); throw dErr(o.code || 'E7Z', 'The archive could not be unpacked.'); }
  job.child = null;
  if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
  const code = r && Number(r.code);
  if (!(code === 0 || (code === 1 && o.tailOk && tailOnlyWarning((r.stdout || '') + '\n' + (r.stderr || ''))))) throw dErr(o.code || 'E7Z', 'The archive could not be unpacked (7-Zip ' + code + ').');
  await assertTreeInside(outDir);
  return { header: parsed.header, total: sum.total };
}

// ---------------------------------------------------------------------------
// Dell and HP

const hasFolder = async (dir) => { const st = await fsp.lstat(dir).catch(() => null); return !!(st && st.isDirectory() && !st.isSymbolicLink()); };

function netCode(maker, e) {
  if (e && e.code === 'ECANCELLED') return e;
  if (e && (e.code === 'EOFFLINE' || e.code === 'EIDLE')) return dErr(maker + '-offline', e.message);
  if (e && e.code === 'ESIZE') return dErr(maker + '-size', e.message);
  if (e && e.code === 'EBIG') return dErr(maker + '-big', e.message);
  if (e && (e.code === 'EHOST' || e.code === 'EREDIRECT')) return dErr(maker + '-host', e.message);
  if (e && e.code === 'EHTTP') return dErr(maker + '-http', e.message, { status: e.status });
  return e;
}

async function download(deps, job, maker, url, dest, o) {
  try { return await N.getFile(url, dest, Object.assign({ job, fetchImpl: deps.fetchImpl }, o)); }
  catch (e) { throw netCode(maker, e); }
}
async function text(deps, job, maker, url, max) {
  try { return (await N.getText(url, { job, fetchImpl: deps.fetchImpl, maxBytes: max })).text; }
  catch (e) { throw netCode(maker, e); }
}

// Before the first pack download of a job (once each maker's list shows a pack is
// actually needed): room on the system drive for that pack and every pack still to come
// (each download plus what it unpacks to, all held until the library is saved) and some
// headroom. Each unpack is checked again against its listed size. A shortage here ends
// the whole job (`whole`), with nothing downloaded.
async function checkSpace(deps, tmp, st, maker) {
  if (st.spaceChecked) return;
  st.spaceChecked = true;
  const need = (maker === 'dell' ? SPACE.dell + SPACE.hp : SPACE.hp) + SPACE.headroom;
  const free = await freeBytes(deps, tmp);
  if (free != null && free < need) throw Object.assign(spaceError(tmp, need), { whole: true });
}

async function fetchDell(deps, job, tmp, prev, st, say) {
  say("Reading Dell's list of driver packs…", -1);
  const cab = path.join(tmp, 'DriverPackCatalog.cab');
  await download(deps, job, 'dell', URLS.dellCatalogue, cab, { maxBytes: D.LIMITS.catalogue });
  await checkMakerSig(deps, job, tmp, cab, 'dell', 'dell-catalogue-sig');
  // The look-up uses the same list as a second source of Dell model names: keep it fresh.
  if (deps.getDataDir && deps.cacheLock) await require('./drivers-find').cachePut(deps, 'DriverPackCatalog.cab', URLS.dellCatalogue, cab, false).catch(() => {});
  const dpc = path.join(tmp, 'dpc');
  await unpack(deps, job, cab, dpc, { code: 'dell-catalogue', expectType: 'Cab', tailOk: true, filters: ['DriverPackCatalog.xml'] });
  const xmlFile = path.join(dpc, 'DriverPackCatalog.xml');
  const xst = await fsp.lstat(xmlFile).catch(() => null);
  if (!xst || !xst.isFile() || xst.size > 32 * MB) throw dErr('dell-catalogue', "Dell's list of driver packs wasn't in the expected form.");
  let info;
  try { info = C.dellWinPE(X.decodeText(await fsp.readFile(xmlFile))); } catch (e) { throw dErr('dell-catalogue', (e && e.message) || "Dell's list of driver packs couldn't be read."); }
  const had = prev && prev.packs && prev.packs.dell;
  if (had && had.releaseId === info.releaseId && had.version === info.version && await hasFolder(st.libDir && path.join(st.libDir, D.PACK_DIRS.dell))) return { code: 'same', info };
  if (info.size > D.LIMITS.dellPack) throw dErr('dell-big', "Dell's pack is larger than expected.");
  await checkSpace(deps, tmp, st, 'dell');
  const file = path.join(tmp, 'dell-winpe.cab');
  const label = "Downloading Dell's WinPE driver pack";
  say(label + '…', 0);
  await download(deps, job, 'dell', info.url, file, {
    maxBytes: D.LIMITS.dellPack, exactSize: info.size,
    onBytes: (got, total) => say(label + ' · ' + Math.round(got / MB) + ' of ' + Math.round((total || info.size) / MB) + ' MB', Math.round((got / (total || info.size)) * 100)),
  });
  say("Checking Dell's signature…", -1);
  if ((await (deps.sha256File || D.sha256File)(file)) !== info.sha256) { await fsp.rm(file, { force: true }).catch(() => {}); throw dErr('dell-hash', "Dell's pack didn't match the checksum in Dell's list."); }
  const signer = await checkMakerSig(deps, job, tmp, file, 'dell', 'dell-sig').catch(async (e) => { await fsp.rm(file, { force: true }).catch(() => {}); throw e; });
  say('Taking out the storage drivers…', -1);
  const out = path.join(tmp, 'dell');
  await unpack(deps, job, file, out, { code: 'dell-7z', expectType: 'Cab', tailOk: true, filters: ['winpe\\x64\\storage\\*'] });
  const storage = path.join(out, 'winpe', 'x64', 'storage');
  if (!(await hasFolder(storage))) throw dErr('dell-empty', "No storage drivers were found in Dell's pack.");
  const sel = await D.selectReleases(storage, { prefix: D.PACK_DIRS.dell, source: 'dell' });
  const cats = await checkCats(deps, job, tmp, sel.kept);
  if (!cats.kept.length) throw dErr('dell-empty', "No storage drivers were found in Dell's pack.");
  return {
    code: 'ok', info, releases: cats.kept, dropped: sel.dropped.length, catBad: cats.catBad,
    pack: { name: info.name, version: info.version, releaseId: info.releaseId, url: info.url, sha256: info.sha256, size: info.size, catalogue: info.catalogue, signer, fetched: new Date().toISOString() },
  };
}

async function fetchHp(deps, job, tmp, prev, st, say) {
  say("Reading HP's list…", -1);
  let html = '';
  try { html = await text(deps, job, 'hp', URLS.hpIndex, D.LIMITS.html); } catch (e) { if (e && e.code === 'ECANCELLED') throw e; html = ''; st.hpIndexFailed = e && e.code; }
  const pick = C.hpPickPack(html);
  const softpaq = 'sp' + pick.sp;
  const had = prev && prev.packs && prev.packs.hp;
  const hadHp = had && await hasFolder(st.libDir && path.join(st.libDir, D.PACK_DIRS.hp));
  if (hadHp && had.softpaq === softpaq) return { code: 'same', info: pick };
  // The pin (HP's page unreadable, or listing nothing as new as the pin) never replaces a
  // pack the library already has that is at least as new: it is kept as it is.
  const hadSp = hadHp ? /^sp(\d{1,6})$/.exec(String(had.softpaq || '')) : null;
  if (pick.pinned && hadSp && Number(hadSp[1]) >= pick.sp) {
    if (st.hpIndexFailed) throw dErr('hp-index', "HP's list couldn't be read.");
    return { code: 'same', info: { version: had.version, sp: Number(hadSp[1]) } };
  }
  // The page couldn't be read and there is nothing to compare with: the pin is fetched.
  let cva;
  try { cva = C.parseCva(await text(deps, job, 'hp', C.hpSoftpaqUrl(pick.sp, 'cva'), D.LIMITS.cva), { sp: pick.sp, winpe: true }); }
  catch (e) { if (e && /^(ECANCELLED|hp-offline)$/.test(e.code)) throw e; throw dErr('hp-cva', (e && e.message) || "HP's checksum file couldn't be read."); }
  await checkSpace(deps, tmp, st, 'hp');
  const url = C.hpSoftpaqUrl(pick.sp, 'exe');
  const file = path.join(tmp, softpaq + '.exe');
  const label = "Downloading HP's WinPE driver pack";
  say(label + '…', 0);
  const got = await download(deps, job, 'hp', url, file, {
    maxBytes: D.LIMITS.hpPack,
    onBytes: (n, total) => say(label + ' · ' + Math.round(n / MB) + (total ? ' of ' + Math.round(total / MB) : '') + ' MB', total ? Math.round((n / total) * 100) : -1),
  });
  say("Checking HP's signature…", -1);
  if ((await (deps.sha256File || D.sha256File)(file)) !== cva.sha256) { await fsp.rm(file, { force: true }).catch(() => {}); throw dErr('hp-hash', "HP's pack didn't match the checksum in HP's list."); }
  const signer = await checkMakerSig(deps, job, tmp, file, 'hp', 'hp-sig').catch(async (e) => { await fsp.rm(file, { force: true }).catch(() => {}); throw e; });
  say('Taking out the storage drivers…', -1);
  // The 7z archive inside must end right before HP's signature (nothing hidden after it).
  let listing;
  try { listing = parseSlt(await deps.list7z(file, { type: '7z' })); }
  catch (e) { if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.'); throw dErr('hp-7z', "HP's pack couldn't be opened."); }
  const off = Number(listing.header.Offset); const phys = Number(listing.header['Physical Size']);
  if (!Number.isSafeInteger(off) || !Number.isSafeInteger(phys) || !/^\d+$/.test(String(listing.header.Offset || '')) || !/^\d+$/.test(String(listing.header['Physical Size'] || ''))) throw dErr('hp-tail', 'No archive offset in the listing.');
  const tail = await D.peTailFile(file, { offset: off, physicalSize: phys }).catch(() => ({ ok: false, why: 'read' }));
  if (!tail.ok) { await fsp.rm(file, { force: true }).catch(() => {}); throw dErr('hp-tail', 'tail ' + D.ascii(tail.why, 30)); }
  const out = path.join(tmp, 'hp');
  await unpack(deps, job, file, out, { code: 'hp-7z', type: '7z', expectType: '7z', tailOk: true });
  let base = null;
  for (const cand of [path.join(out, 'x64_winpe10'), ...(await fsp.readdir(out, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && /^WinPE10_/i.test(e.name)).map((e) => path.join(out, e.name, 'x64_winpe10'))]) {
    if (await hasFolder(cand)) { base = cand; break; }
  }
  if (!base) throw dErr('hp-empty', "No storage drivers were found in HP's pack.");
  const sel = await D.selectReleases(base, { prefix: D.PACK_DIRS.hp, source: 'hp', skip: ['network'] });
  const cats = await checkCats(deps, job, tmp, sel.kept);
  if (!cats.kept.length) throw dErr('hp-empty', "No storage drivers were found in HP's pack.");
  return {
    code: 'ok', info: pick, releases: cats.kept, dropped: sel.dropped.length, catBad: cats.catBad,
    pack: { name: PACK_NAME.hp, version: pick.version, softpaq, url, sha256: cva.sha256, size: got.bytes, signer, fetched: new Date().toISOString() },
  };
}

// ---------------------------------------------------------------------------
// Saving into the library

// Each folder from the drive root down to `dir` must be a plain folder or missing.
// Make the library folder, checking only the folders TM Toolset itself makes for it:
// TM-Tools\Drivers\Storage on a stick or chosen folder, Drivers in the PC's boot
// library. Anything above them (a junction, a volume mounted in a folder, a redirected
// profile) belongs to Windows or the user and is not TM Toolset's to judge.
function libraryBase(dir) {
  const abs = path.resolve(dir);
  const own = D.STORAGE_DIR.split('\\');
  const segs = abs.split(/[\\/]+/);
  const tail = segs.slice(-own.length).map((x) => x.toLowerCase());
  if (tail.join('/') === own.map((x) => x.toLowerCase()).join('/')) {
    let b = abs;
    for (let i = 0; i < own.length; i++) b = path.dirname(b);
    return b;
  }
  return path.dirname(abs);
}
async function ensurePlainDir(dir) {
  const base = libraryBase(dir);
  const abs = path.resolve(dir);
  const rel = path.relative(base, abs);
  let cur = base;
  for (const part of rel ? rel.split(/[\\/]+/) : []) {
    cur = path.join(cur, part);
    await D.plainOrMissing(cur, true);
  }
  await fsp.mkdir(abs, { recursive: true });
  await D.plainOrMissing(abs, true);
}

// Copy the chosen release folders of each fetched pack into <PackDir>.tmnew, verifying
// every file by SHA-256, then (only if not cancelled) swap them in, then write the index.
async function saveLibrary(deps, job, libDir, prev, parts, opts) {
  const o = opts || {};
  await ensurePlainDir(libDir);
  const newDirs = parts.map((p) => D.PACK_DIRS[p.maker]);
  const bytes = parts.reduce((s, p) => s + p.releases.reduce((t, r) => t + r.bytes, 0), 0);
  const keptPrev = prev ? prev.files.list.filter((x) => !newDirs.some((d) => x[0].startsWith(d + '/'))) : [];
  const total = bytes + keptPrev.reduce((s, x) => s + x[1], 0);
  if (total > D.LIMITS.library) throw dErr('EBIG', 'The storage drivers would take more room than allowed.');
  const free = await freeBytes(deps, libDir);
  if (free != null && free < bytes + 16 * MB) throw dErr('ESPACE', "There isn't enough free space on " + driveOf(libDir) + ' for the storage drivers (about ' + mbWhole(bytes + 16 * MB) + ' needed). Free some space and try again.');
  const tmnew = [];
  try {
    let done = 0;
    const list = [];
    for (const p of parts) {
      const top = D.PACK_DIRS[p.maker];
      const work = path.join(libDir, top + '.tmnew');
      await D.plainOrMissing(work, true);
      await fsp.rm(work, { recursive: true, force: true });
      await fsp.mkdir(work);
      tmnew.push(work);
      for (const r of p.releases) {
        const relName = r.rel.slice(top.length + 1);
        for (const f of r.files) {
          if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
          const finalRel = top + '/' + relName + '/' + f.rel;
          if (!D.safeRel(finalRel)) throw dErr('EPATH', 'A driver file name is not allowed.');
          if (!D.absOk(libDir, finalRel) || !D.absOk(libDir, top + '.tmnew/' + relName + '/' + f.rel)) throw dErr('ELONG', "A driver's path is too long to copy there.");
          const dest = path.join(work, ...relName.split('/'), ...f.rel.split('/'));
          await fsp.mkdir(path.dirname(dest), { recursive: true });
          const srcSha = await D.sha256File(f.abs);
          await fsp.copyFile(f.abs, dest);
          const st = await fsp.lstat(dest);
          const dstSha = await D.sha256File(dest);
          if (!st.isFile() || st.size !== f.size || dstSha !== srcSha) throw dErr('EVERIFY', 'A driver file did not copy correctly.');
          list.push([finalRel, f.size, dstSha]);
          done += f.size;
          if (o.onBytes) o.onBytes(done, bytes);
        }
      }
    }
    if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
    // From here on nothing is interrupted: swap the finished folders in. The job counts as
    // committed (a later failure says the new drivers are in place) only once the first
    // finished folder has really gone live.
    for (const p of parts) {
      const top = D.PACK_DIRS[p.maker];
      const live = path.join(libDir, top); const work = path.join(libDir, top + '.tmnew'); const old = path.join(libDir, top + '.tmold');
      await D.plainOrMissing(live, true);
      await fsp.rm(old, { recursive: true, force: true });
      const hadLive = await hasFolder(live);
      if (hadLive) await D.renameRetry(live, old, o.renameOpts);
      try { await D.renameRetry(work, live, o.renameOpts); }
      catch (e) { if (hadLive) await D.renameRetry(old, live, o.renameOpts).catch(() => {}); throw e; }
      job.driversCommitted = true;
      tmnew.splice(tmnew.indexOf(work), 1);
      await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
    }
    const replaced = new Set(parts.map((p) => p.maker));
    const drivers = (prev ? prev.drivers.filter((d) => !replaced.has(d.source)) : []);
    for (const p of parts) for (const r of p.releases) drivers.push(...r.drivers);
    const packs = Object.assign({}, prev ? prev.packs : {});
    for (const p of parts) packs[p.maker] = p.pack;
    const now = new Date().toISOString();
    const index = D.makeIndex({ by: 'TM Toolset ' + (o.version || ''), now, checked: now, packs, own: prev ? prev.own : [], drivers, list: keptPrev.concat(list) });
    await D.writeIndex(libDir, index, o.renameOpts);
    await writeExtras(libDir, index, o);
    return index;
  } finally {
    for (const w of tmnew) await fsp.rm(w, { recursive: true, force: true }).catch(() => {});
  }
}

// The read-me and .ventoyignore beside the index.
async function writeExtras(libDir, index, o) {
  const readme = D.readmeText({ layout: o.layout || 'library', packs: index.packs, own: index.own.length > 0, version: o.version, date: new Date() });
  await D.writeAtomic(path.join(libDir, D.README_FILE), readme, o.renameOpts);
  await D.writeAtomic(path.join(libDir, D.VENTOYIGNORE), '', o.renameOpts);
}

// ---------------------------------------------------------------------------
// The words for each maker's failure (2.6)

function problemText(maker, code) {
  const M = MAKER_NAME[maker];
  const c = String(code || '').replace(/^(dell|hp)-/, '');
  switch (c) {
    case 'offline': return M + "'s server couldn't be reached. Check the internet connection and try again.";
    case 'hash': return M + "'s pack didn't match the checksum in " + M + "'s list, so it was thrown away. Try again later.";
    case 'sig': return M + "'s pack wasn't signed by " + (maker === 'hp' ? 'HP Inc.' : 'Dell') + ', so it was thrown away.';
    case 'catalogue-sig': return M + "'s list of driver packs wasn't signed by Dell, so it wasn't used. Try again later.";
    case 'catalogue': return M + "'s list of driver packs couldn't be read, so its pack wasn't fetched. Try again later.";
    case 'index': return M + "'s list of driver packs couldn't be read, so the " + M + ' pack was left as it was. Try again later.';
    case 'cva': return M + "'s checksum file couldn't be read, so its pack wasn't fetched. Try again later.";
    case 'tail': return "HP's pack had unexpected data in it, so it was thrown away.";
    case '7z': return maker === 'hp' ? "HP's pack couldn't be unpacked by the 7-Zip inside TM Toolset." : "Dell's pack couldn't be unpacked by the 7-Zip inside TM Toolset.";
    case 'size': case 'big': return M + "'s pack wasn't the size " + M + "'s list gives, so it was thrown away. Try again later.";
    case 'host': return M + "'s server sent TM Toolset somewhere else, so nothing was downloaded.";
    case 'http': return M + "'s server didn't send the file. Try again later.";
    case 'space': return "There wasn't enough free space on the system drive to unpack " + M + "'s pack. Free some space and try again.";
    case 'empty': return 'No storage drivers were found in ' + M + "'s pack, so nothing was changed.";
    case 'ELINK': case 'EPATH': case 'ELONG': case 'EBIG': case 'E7ZTYPE': case 'E7ZLIST': return M + "'s pack held something TM Toolset doesn't unpack, so it was thrown away.";
    case 'ESIG': return "The signature check on " + M + "'s pack couldn't run, so it wasn't used. Try again.";
    default: return M + "'s pack couldn't be fetched (" + D.ascii(code, 30) + '). Try again later.';
  }
}

// ---------------------------------------------------------------------------
// bootdrive:driversFetch

const MSG = {
  admin: 'Getting the storage drivers needs TM Toolset to be running as administrator.',
  busy: 'Something else is still running on this tab. Wait for it to finish.',
  offline: "Dell's and HP's servers couldn't be reached. Check the internet connection and try again.",
  cancelled: 'Cancelled. The storage drivers were left as they were.',
  unreachable: "The library folder can't be reached. Check the drive is still plugged in, then try again.",
};

// The whole job, with a claimed job object. Returns the IPC result.
async function fetchPacks(deps, job, opts) {
  const fresh = !!(opts && opts.fresh);
  const say = (t, pct) => { if (!job.cancelled) deps.bootSend({ phase: 'drivers', text: t, pct: typeof pct === 'number' ? pct : -1 }); };
  let tmp = null;
  const res = { dell: null, hp: null };
  const parts = []; const logs = [];
  let catBad = 0;
  let hadLibrary = false;   // the page shows Check for newer packs (not Get the storage drivers)
  let libName = '';
  try {
    const ctx = await deps.bootContext(false);
    if (ctx.dirError) throw dErr('EUNREACH', MSG.unreachable);
    const libDir = storageDir(ctx);
    libName = path.relative(libraryBase(libDir), path.resolve(libDir)).split(/[\\/]+/).join('\\');
    const prevRead = await D.readIndex(libDir).catch(() => ({ state: 'damaged', index: null }));
    const prev = prevRead.state === 'ready' ? prevRead.index : null;
    hadLibrary = !!(prev && prev.packs && (prev.packs.dell || prev.packs.hp));
    tmp = await deps.bootLockedDir('tm-drv-');
    const st = { libDir, spaceChecked: false };
    for (const maker of ['dell', 'hp']) {
      try {
        const r = await (maker === 'dell' ? fetchDell : fetchHp)(deps, job, tmp, prev, st, say);
        res[maker] = r.code;
        if (r.code === 'ok') {
          parts.push({ maker, releases: r.releases, pack: r.pack });
          catBad += r.catBad;
          logs.push(maker + ' ' + D.ascii(r.pack.version, 12) + ' ok ' + r.releases.length + ' folders ' + mbText(r.releases.reduce((s, x) => s + x.bytes, 0)) + ', signer ' + D.ascii(r.pack.signer, 40));
        } else logs.push(maker + ' ' + D.ascii(r.info && r.info.version, 12) + ' same');
      } catch (e) {
        if (job.cancelled || (e && e.code === 'ECANCELLED')) throw dErr('ECANCELLED', 'Cancelled.');
        if (e && e.whole) throw e;
        const code = e && e.code === 'ESPACE' ? maker + '-space' : (e && typeof e.code === 'string' && /^(dell|hp)-/.test(e.code) ? e.code : maker + '-' + ((e && e.code) || 'error'));
        res[maker] = code;
        logs.push(maker + ' ' + code + (e && e.log ? ' (' + e.log + ')' : ''));
      }
    }
    if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
    let index = prev;
    const version = deps.app && typeof deps.app.getVersion === 'function' ? deps.app.getVersion() : '';
    const layout = ctx.mode === 'stick' && ctx.ventoy && ctx.ventoy.detected ? 'boot' : 'library';
    if (parts.length) {
      say('Saving the storage drivers…', 0);
      index = await saveLibrary(deps, job, libDir, prev, parts, {
        version, layout, renameOpts: deps.renameOpts,
        onBytes: (n, t) => say('Saving the storage drivers… · ' + Math.round(n / MB) + ' of ' + Math.round(t / MB) + ' MB', t ? Math.round((n / t) * 100) : -1),
      });
    } else if (prev && (res.dell === 'same' || res.hp === 'same')) {
      // Nothing new: only the "checked" time changes.
      index = Object.assign({}, prev, { checked: new Date().toISOString() });
      await D.writeIndex(libDir, index, deps.renameOpts).catch(() => {});
    }
    const status = await statusFor(ctx);
    const fetched = parts.map((p) => PACK_NAME[p.maker] + ' ' + p.pack.version);
    const problems = ['dell', 'hp'].filter((m) => res[m] !== 'ok' && res[m] !== 'same').map((m) => res[m]);
    const v7 = deps.sevenZipVersion ? await Promise.resolve(deps.sevenZipVersion()).catch(() => null) : null;
    const detail = logs.join(', ') + ', ' + catBad + ' cat dropped' + (v7 ? ', 7za ' + D.ascii(v7.text || v7, 12) : '');
    if (!parts.length && problems.length === 2) {
      deps.tmLog('bootdrive', 'drivers-fetch', 'failed', detail);
      const offline = problems.every((c) => /-offline$/.test(c));
      return { ok: false, error: offline ? MSG.offline : ['dell', 'hp'].map((m) => problemText(m, res[m])).join(' '), data: { dell: res.dell, hp: res.hp, drivers: status } };
    }
    deps.tmLog('bootdrive', 'drivers-fetch', problems.length ? 'partly' : 'ok', detail);
    const toast = fetched.length ? 'Fetched ' + D.joinAnd(fetched) + '.' : (problems.length ? '' : (res.dell === 'same' && res.hp === 'same' ? 'Both packs are up to date.' : ''));
    return { ok: true, data: { dell: res.dell, hp: res.hp, drivers: status, toast, problems: ['dell', 'hp'].filter((m) => problems.includes(res[m])).map((m) => problemText(m, res[m])) } };
  } catch (e) {
    if (!job.driversCommitted && (job.cancelled || (e && e.code === 'ECANCELLED'))) {
      deps.tmLog('bootdrive', 'drivers-fetch', 'cancelled', logs.join(', ') || '-');
      return { ok: false, cancelled: true, error: MSG.cancelled };
    }
    const code = (e && e.code) || 'error';
    deps.tmLog('bootdrive', 'drivers-fetch', 'failed', D.ascii(code, 30) + (logs.length ? ', ' + logs.join(', ') : ''));
    let msg = e && e.message ? String(e.message) : 'The storage drivers could not be fetched.';
    if (job.driversCommitted) msg = 'The new storage drivers were put in place, but their list could not be written (' + D.ascii(code, 20) + '). Press ' + (hadLibrary ? 'Check for newer packs' : 'Get the storage drivers') + ' again to finish.';
    else if (code === 'ELINK') msg = "There is a link or an unexpected item where TM Toolset's storage drivers folder (" + (libName || 'Drivers') + ') should be, so nothing was written. Move that item somewhere else, then try again.';
    else if (code === 'EVERIFY') msg = 'A driver file did not copy correctly, so the storage drivers were left as they were. The drive may be faulty: try again.';
    else if (code === 'ENOSPC') msg = 'The drive filled up while saving the storage drivers. They were left as they were. Free some space, then try again.';
    else if (/^E[A-Z]+$/.test(code) && !['ESPACE', 'EUNREACH', 'EBIG', 'ELONG', 'EPATH'].includes(code)) msg = 'The storage drivers could not be saved (' + code + '). They were left as they were. Try again.';
    return { ok: false, error: msg.slice(0, 400) };
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Your own drivers (3.9): a folder or zip chosen by the technician, or a maker's driver
// from the look-up (drivers-find.js). Each goes in Own\<id> as a whole.

const OWN_ID_RE = /^own-[0-9a-f]{8}$/;
const IMAGE_RE = /\.(iso|wim|img|vhd|vhdx|efi|vtoy)$/i;
const OWN_MSG = {
  admin: 'Adding drivers needs TM Toolset to be running as administrator.',
  removeAdmin: 'Removing drivers needs TM Toolset to be running as administrator.',
  holdsLibrary: "That folder holds the storage drivers themselves. Choose the driver's own folder.",
  notHanded: 'That folder or zip was not chosen through TM Toolset, so it was not used. Choose it again with Add a folder or zip.',
  kind: 'Choose a folder, or a .zip file.',
  image: "That folder holds a disk image or boot file, which isn't a driver. Choose the driver's own folder.",
  tooBig: "That is too big for a driver (over 200 MB or 5,000 files). Choose the driver's own folder.",
  oldZip: 'Adding a zip needs a newer 7-Zip inside TM Toolset. Unzip it and add the folder instead.',
  badZip: "That zip couldn't be opened, or holds something TM Toolset doesn't unpack. Unzip it and add the folder instead.",
  inside: 'That folder is part of the storage drivers already. Choose the driver\'s own folder.',
  noStorage: 'No storage drivers were found there, so nothing was added. A storage driver has an .inf file with its .cat file beside it.',
  catBad: "The driver's .cat file wasn't signed by Microsoft, so nothing was added.",
  damaged: 'The storage drivers need fetching again before anything can be added or removed. Press Get the storage drivers first.',
  gone: "That driver isn't in Your own drivers any more.",
  cancelled: 'Cancelled. Nothing was added.',
};

// A short title for the index and the page: printable ASCII, one line.
const ownTitle = (t, fallback) => D.ascii(t, 60) || D.ascii(fallback, 60) || 'Own driver';
const newOwnId = () => 'own-' + crypto.randomBytes(4).toString('hex');

// Walk a chosen folder with caps, so a whole drive chosen by mistake stops quickly.
// Links stop it (ELINK). Returns [{ rel, abs, size, id }]: `id` is the file's own
// identity (dev and ino as BigInt) so copyPinned can tell the same file was opened.
async function walkCapped(dir, maxFiles, maxBytes) {
  const out = []; let bytes = 0;
  const todo = [''];
  while (todo.length) {
    const rel = todo.pop();
    const abs = rel ? path.join(dir, ...rel.split('/')) : dir;
    for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      const a = path.join(abs, e.name);
      const st = await fsp.lstat(a, { bigint: true });
      if (st.isSymbolicLink()) throw dErr('ELINK', 'There is a link among the files.');
      if (st.isDirectory()) { todo.push(r); continue; }
      if (!st.isFile()) throw dErr('ELINK', 'There is an unexpected item among the files.');
      out.push({ rel: r, abs: a, size: Number(st.size), id: { dev: st.dev, ino: st.ino } });
      bytes += Number(st.size);
      if (out.length > maxFiles || bytes > maxBytes) throw dErr('EBIG', OWN_MSG.tooBig);
    }
  }
  return out;
}

// Copy a file the user chose (a place users can write to) into the locked folder,
// reading only the very file that was looked at: it is opened once, the open file's
// own identity (dev, ino, size) must equal `want` (from an lstat that saw a plain
// file), and the bytes come from that open handle. A file or folder swapped for a link
// or another file after it was looked at gives ECHANGED, never a different file's bytes.
async function copyPinned(abs, want, dest) {
  const changed = () => dErr('ECHANGED', 'The files changed while they were being copied.');
  const h = await fsp.open(abs, 'r');
  try {
    const st = await h.stat({ bigint: true });
    if (!st.isFile() || st.dev !== want.dev || st.ino !== want.ino || Number(st.size) !== want.size) throw changed();
    const out = await fsp.open(dest, 'wx');
    try {
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let pos = 0;
      for (;;) {
        const { bytesRead } = await h.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        if (pos > want.size) throw changed();
        await out.write(buf, 0, bytesRead);
      }
      if (pos !== want.size) throw changed();
    } finally { await out.close(); }
  } finally { await h.close(); }
}

// Copy the chosen releases into Own.tmnew\<id> (every file checked by SHA-256), then
// rename the finished folder into Own\<id> and write the index. A cancel before the
// rename leaves the library as it was.
async function saveOwn(deps, job, libDir, prev, entry, releases, opts) {
  const o = opts || {};
  await ensurePlainDir(libDir);
  const bytes = releases.reduce((s, r) => s + r.bytes, 0);
  const prevList = prev ? prev.files.list : [];
  if (bytes + prevList.reduce((s, x) => s + x[1], 0) > D.LIMITS.library) throw dErr('EBIG', 'The storage drivers would take more room than allowed. Remove one of your own drivers first.');
  const free = await freeBytes(deps, libDir);
  if (free != null && free < bytes + 16 * MB) throw dErr('ESPACE', "There isn't enough free space on " + driveOf(libDir) + ' for the driver (about ' + mbWhole(bytes + 16 * MB) + ' needed). Free some space and try again.');
  const ownRoot = path.join(libDir, D.OWN_DIR);
  const work = path.join(libDir, D.OWN_DIR + '.tmnew');
  await D.plainOrMissing(ownRoot, true);
  await D.plainOrMissing(work, true);
  await fsp.rm(work, { recursive: true, force: true });
  const top = D.OWN_DIR + '/' + entry.id;
  const list = [];
  try {
    await fsp.mkdir(path.join(work, entry.id), { recursive: true });
    let done = 0;
    for (const r of releases) {
      const sub = r.rel === top ? '' : r.rel.slice(top.length + 1);
      for (const f of r.files) {
        if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
        const finalRel = top + '/' + (sub ? sub + '/' : '') + f.rel;
        if (!D.safeRel(finalRel)) throw dErr('EPATH', 'A driver file name is not allowed.');
        if (!D.absOk(libDir, finalRel) || !D.absOk(libDir, D.OWN_DIR + '.tmnew/' + finalRel.slice(D.OWN_DIR.length + 1))) throw dErr('ELONG', "A driver's path is too long to copy there.");
        const dest = path.join(work, entry.id, ...(sub ? sub.split('/') : []), ...f.rel.split('/'));
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        const srcSha = await D.sha256File(f.abs);
        await fsp.copyFile(f.abs, dest);
        const st = await fsp.lstat(dest);
        const dstSha = await D.sha256File(dest);
        if (!st.isFile() || st.size !== f.size || dstSha !== srcSha) throw dErr('EVERIFY', 'A driver file did not copy correctly.');
        list.push([finalRel, f.size, dstSha]);
        done += f.size;
        if (o.onBytes) o.onBytes(done, bytes);
      }
    }
    if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
    await fsp.mkdir(ownRoot, { recursive: true });
    await D.plainOrMissing(ownRoot, true);
    const live = path.join(ownRoot, entry.id);
    if (await fsp.lstat(live).then(() => true, () => false)) throw dErr('EEXIST', 'A driver folder with that name is already there.');
    await D.renameRetry(path.join(work, entry.id), live, o.renameOpts);
    job.driversCommitted = true;
    const drivers = (prev ? prev.drivers.slice() : []);
    for (const r of releases) drivers.push(...r.drivers);
    const own = (prev ? prev.own.slice() : []).concat([entry]);
    const now = new Date().toISOString();
    const index = D.makeIndex({ by: 'TM Toolset ' + (o.version || ''), now, checked: (prev && prev.checked) || now, packs: prev ? prev.packs : {}, own, drivers, list: prevList.concat(list) });
    try { await D.writeIndex(libDir, index, o.renameOpts); }
    catch (e) { await fsp.rm(live, { recursive: true, force: true }).catch(() => {}); job.driversCommitted = false; throw e; }
    await writeExtras(libDir, index, o).catch(() => {});
    return index;
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// Take one own driver out: its folder goes to Own.tmold first, the index is written,
// then the folder is deleted (put back if the index can't be written).
async function removeOwnFrom(deps, libDir, index, id, opts) {
  const o = opts || {};
  const ownRoot = path.join(libDir, D.OWN_DIR);
  const dir = path.join(ownRoot, id);
  const rel = path.relative(libDir, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw dErr('EPATH', 'That driver folder is outside the storage drivers folder.');
  const st = await fsp.lstat(dir).catch(() => null);
  if (st && (st.isSymbolicLink() || !st.isDirectory())) throw dErr('ELINK', 'There is a link or an unexpected item where that driver folder should be, so nothing was removed.');
  await D.plainOrMissing(ownRoot, true);
  const old = path.join(libDir, D.OWN_DIR + '.tmold');
  await D.plainOrMissing(old, true);
  await fsp.rm(old, { recursive: true, force: true });
  if (st) { await fsp.mkdir(old); await D.renameRetry(dir, path.join(old, id), o.renameOpts); }
  const top = D.OWN_DIR + '/' + id + '/';
  const next = D.makeIndex({
    by: 'TM Toolset ' + (o.version || ''), now: new Date().toISOString(), checked: index.checked || undefined, packs: index.packs,
    own: index.own.filter((x) => x.id !== id), drivers: index.drivers.filter((d) => d.source !== id && !d.inf.startsWith(top)),
    list: index.files.list.filter((x) => !x[0].startsWith(top)),
  });
  try { await D.writeIndex(libDir, next, o.renameOpts); }
  catch (e) { if (st) await D.renameRetry(path.join(old, id), dir, o.renameOpts).catch(() => {}); throw e; }
  await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
  if (!next.own.length) await fsp.rmdir(ownRoot).catch(() => {});
  await writeExtras(libDir, next, o).catch(() => {});
  return next;
}

// The library for a change to Own: { ctx, libDir, prev } or throws with the page's words.
async function ownLibrary(deps) {
  const ctx = await deps.bootContext(false);
  if (ctx.dirError) throw dErr('EUNREACH', MSG.unreachable);
  const libDir = storageDir(ctx);
  const read = await D.readIndex(libDir).catch(() => ({ state: 'damaged', index: null }));
  if (read.state === 'damaged') throw dErr('EDAMAGED', OWN_MSG.damaged);
  return { ctx, libDir, prev: read.state === 'ready' ? read.index : null };
}

const versionOf = (deps) => (deps.app && typeof deps.app.getVersion === 'function' ? deps.app.getVersion() : '');
const layoutOf = (ctx) => (ctx.mode === 'stick' && ctx.ventoy && ctx.ventoy.detected ? 'boot' : 'library');

// Select, check the .cat files and save. `src` is a folder inside the locked temp.
// filter(release) may narrow the releases (the look-up keeps only the chip's IDs).
// Returns { index, entry, releases } or throws OWN_MSG words.
async function addOwnFrom(deps, job, lib, src, meta, filter) {
  const id = newOwnId();
  const sel = await D.selectOwn(src, { prefix: D.OWN_DIR + '/' + id, source: id });
  let kept = filter ? sel.kept.filter(filter) : sel.kept;
  if (!kept.length) throw dErr('ENOSTORAGE', OWN_MSG.noStorage, { dropped: sel.dropped.length, found: sel.kept.length });
  const cats = await checkCats(deps, job, path.dirname(src), kept);
  kept = cats.kept;
  if (!kept.length) throw dErr('ECATBAD', OWN_MSG.catBad);
  const entry = { id, title: ownTitle(meta.title), from: meta.from, added: new Date().toISOString(), drivers: kept.reduce((s, r) => s + r.drivers.filter((d) => d.role === 'bind').length, 0) };
  const say = (t, pct) => { if (!job.cancelled) deps.bootSend({ phase: 'drivers', text: t, pct }); };
  say('Saving the driver…', 0);
  const index = await saveOwn(deps, job, lib.libDir, lib.prev, entry, kept, {
    version: versionOf(deps), layout: layoutOf(lib.ctx), renameOpts: deps.renameOpts,
    onBytes: (n, t) => say('Saving the driver…', t ? Math.round((n / t) * 100) : -1),
  });
  return { index, entry, releases: kept, dropped: sel.dropped.length + (sel.kept.length - kept.length), catBad: cats.catBad };
}

// bootdrive:driversAddOwn with a claimed job.
async function addOwn(deps, job, args) {
  const a = args || {};
  const say = (t, pct) => { if (!job.cancelled) deps.bootSend({ phase: 'drivers', text: t, pct: typeof pct === 'number' ? pct : -1 }); };
  const p = typeof a.path === 'string' ? a.path : '';
  if (!p || !deps.bootWasHanded(p, 'drvSrc')) return { ok: false, error: OWN_MSG.notHanded };
  let tmp = null; let kind = '';
  try {
    const lib = await ownLibrary(deps);
    let real;
    try { real = await fsp.realpath(p); } catch { return { ok: false, error: "That folder or zip can't be found any more. Choose it again." }; }
    const st = await fsp.lstat(real, { bigint: true });
    const rel = path.relative(lib.libDir, real);
    if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) return { ok: false, error: OWN_MSG.inside };
    const relUp = path.relative(real, lib.libDir);
    if (st.isDirectory() && relUp && !relUp.startsWith('..') && !path.isAbsolute(relUp)) return { ok: false, error: OWN_MSG.holdsLibrary };
    tmp = await deps.bootLockedDir('tm-drv-');
    const src = path.join(tmp, 'src');
    if (st.isDirectory()) {
      kind = 'folder';
      say('Looking at the folder…', -1);
      const files = await walkCapped(real, D.LIMITS.ownFiles, D.LIMITS.own);
      if (files.some((f) => IMAGE_RE.test(f.rel))) return { ok: false, error: OWN_MSG.image };
      say('Copying the driver to check it…', 0);
      const total = files.reduce((s, f) => s + f.size, 0) || 1; let done = 0;
      for (const f of files) {
        if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
        const dest = path.join(src, ...f.rel.split('/'));
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await copyPinned(f.abs, { dev: f.id.dev, ino: f.id.ino, size: f.size }, dest);
        done += f.size;
        say('Copying the driver to check it…', Math.round((done / total) * 100));
      }
      // Each file copied must still be that same file, inside the chosen folder: a
      // folder on the way swapped for a link (and back) while it was walked or copied
      // shows as a different file or a path outside it.
      for (const f of files) {
        const now = await fsp.lstat(f.abs, { bigint: true }).catch(() => null);
        const rp = await fsp.realpath(f.abs).catch(() => '');
        const rr = rp ? path.relative(real, rp) : '';
        if (!now || now.dev !== f.id.dev || now.ino !== f.id.ino || !rr || rr.startsWith('..') || path.isAbsolute(rr)) throw dErr('ECHANGED', 'The files changed while they were being copied.');
      }
      await fsp.mkdir(src, { recursive: true });
    } else if (st.isFile() && /\.zip$/i.test(real)) {
      kind = 'zip';
      const v = deps.sevenZipVersion ? await Promise.resolve(deps.sevenZipVersion()).catch(() => null) : null;
      if (!v || !(Number(v.major) >= 25)) return { ok: false, error: OWN_MSG.oldZip };
      if (Number(st.size) > D.LIMITS.own) return { ok: false, error: OWN_MSG.tooBig };
      // Listed and unpacked from one copy in the locked folder, never where it was
      // chosen, so the zip that is checked is the zip that is unpacked.
      say('Copying the zip to check it…', -1);
      const zipCopy = path.join(tmp, 'own.zip');
      await copyPinned(real, { dev: st.dev, ino: st.ino, size: Number(st.size) }, zipCopy);
      say('Unpacking the zip…', -1);
      try { await unpack(deps, job, zipCopy, src, { code: 'own-zip', type: 'zip', expectType: 'zip', maxTotal: D.LIMITS.own, maxEntries: D.LIMITS.ownFiles }); }
      catch (e) {
        if (job.cancelled || (e && e.code === 'ECANCELLED')) throw dErr('ECANCELLED', 'Cancelled.');
        if (e && e.code === 'EBIG') return { ok: false, error: OWN_MSG.tooBig };
        if (e && e.code === 'ESPACE') return { ok: false, error: e.message };
        return { ok: false, error: OWN_MSG.badZip, code: e && e.code };
      }
      const files = await D.walkFiles(src);
      if (files.some((f) => IMAGE_RE.test(f.rel))) return { ok: false, error: OWN_MSG.image };
    } else return { ok: false, error: OWN_MSG.kind };
    say('Checking the driver…', -1);
    const r = await addOwnFrom(deps, job, lib, src, { title: ownTitle(a.title, path.basename(real).replace(/\.zip$/i, '')), from: 'own' });
    deps.tmLog('bootdrive', 'drivers-own-add', 'ok', kind + ', ' + r.releases.length + ' folders, ' + r.entry.drivers + ' drivers, ' + mbText(r.releases.reduce((s, x) => s + x.bytes, 0)) + ', ' + r.dropped + ' left out, ' + r.catBad + ' cat dropped');
    const status = await statusFor(lib.ctx);
    return { ok: true, data: { drivers: status, id: r.entry.id, toast: 'Added "' + r.entry.title + '" to Your own drivers.' + (r.dropped ? ' Folders that held no storage driver were left out.' : '') } };
  } catch (e) {
    if (!job.driversCommitted && (job.cancelled || (e && e.code === 'ECANCELLED'))) {
      deps.tmLog('bootdrive', 'drivers-own-add', 'cancelled', kind || '-');
      return { ok: false, cancelled: true, error: OWN_MSG.cancelled };
    }
    const code = (e && e.code) || 'error';
    deps.tmLog('bootdrive', 'drivers-own-add', 'failed', (kind || '-') + ', ' + D.ascii(code, 20));
    if (job.driversCommitted) return { ok: false, error: 'The driver was copied, but the list of storage drivers could not be written (' + D.ascii(code, 20) + '). Nothing was added. Try again.' };
    if (['ENOSTORAGE', 'ECATBAD', 'EDAMAGED', 'EUNREACH', 'EBIG', 'ESPACE'].includes(code)) return { ok: false, error: e.message };
    if (code === 'ELINK') return { ok: false, error: 'There is a link or shortcut folder among those files, so nothing was added. Choose the driver\'s own folder.' };
    if (code === 'EVERIFY') return { ok: false, error: 'A driver file did not copy correctly, so nothing was added. The drive may be faulty: try again.' };
    if (code === 'ECHANGED') return { ok: false, error: 'Those files changed while TM Toolset was copying them, so nothing was added. Make sure nothing else is using that folder, then try again.' };
    if (code === 'ELONG' || code === 'EPATH') return { ok: false, error: "A file name in that driver is too long or not allowed on a stick, so nothing was added." };
    if (code === 'ENOSPC') return { ok: false, error: 'The drive filled up while adding the driver. Nothing was added. Free some space, then try again.' };
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, error: "That folder couldn't be read, so nothing was added. Check it isn't open in another program." };
    return { ok: false, error: 'The driver could not be added (' + D.ascii(code, 20) + '). Nothing was changed. Try again.' };
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// bootdrive:driversRemoveOwn with a claimed job.
async function removeOwn(deps, job, args) {
  const id = args && typeof args.id === 'string' ? args.id : '';
  if (!OWN_ID_RE.test(id)) return { ok: false, error: OWN_MSG.gone };
  try {
    const lib = await ownLibrary(deps);
    if (!lib.prev || !lib.prev.own.some((x) => x.id === id)) return { ok: false, error: OWN_MSG.gone };
    const title = lib.prev.own.find((x) => x.id === id).title;
    await removeOwnFrom(deps, lib.libDir, lib.prev, id, { version: versionOf(deps), layout: layoutOf(lib.ctx), renameOpts: deps.renameOpts });
    deps.tmLog('bootdrive', 'drivers-own-remove', 'ok', '1 removed');
    return { ok: true, data: { drivers: await statusFor(lib.ctx), toast: 'Removed "' + title + '" from Your own drivers.' } };
  } catch (e) {
    const code = (e && e.code) || 'error';
    deps.tmLog('bootdrive', 'drivers-own-remove', 'failed', D.ascii(code, 20));
    if (['EDAMAGED', 'EUNREACH', 'ELINK', 'EPATH'].includes(code)) return { ok: false, error: e.message };
    return { ok: false, error: 'The driver could not be removed (' + D.ascii(code, 20) + '). It was left as it was. Check nothing has the folder open, then try again.' };
  }
}

// bootdrive:driversPickOwn: the native dialog; the path is handed for 'drvSrc' only.
async function pickOwn(deps, args) {
  const zip = !!(args && args.kind === 'zip');
  const win = deps.getWindow ? deps.getWindow() : null;
  const r = await deps.dialog.showOpenDialog(win, zip
    ? { title: 'Choose the driver zip', properties: ['openFile'], filters: [{ name: 'Zip file', extensions: ['zip'] }] }
    : { title: "Choose the driver's folder", properties: ['openDirectory'] });
  if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: true, data: null };
  const p = deps.bootHand(r.filePaths[0], 'drvSrc');
  return { ok: true, data: { path: p, name: ownTitle(path.basename(p).replace(/\.zip$/i, ''), 'Own driver'), kind: zip ? 'zip' : 'folder' } };
}

// After a job that may have changed the library: when TM Toolset runs from a TM boot stick
// whose automatic loading no longer matches the library, it is rebuilt now; the page then
// gets the status as it is after that.
async function afterChange(deps, job, res) {
  if (!res || res.ok !== true || job.cancelled) return res;
  const done = await require('./drivers-stick').rebuildRunning(deps, job);
  if (done && res.data && typeof res.data === 'object' && res.data.drivers) {
    try { res.data.drivers = await statusFor(await deps.bootContext(false)); } catch { /* keep the earlier status */ }
    if (done === 'failed' && typeof res.data.toast === 'string') res.data.toast = (res.data.toast + " This stick's automatic loading couldn't be updated: press Update next to it to try again.").trim();
    if (done === 'off' && typeof res.data.toast === 'string') res.data.toast = (res.data.toast + " This stick's automatic loading was switched off: there is no Intel VMD or AMD RAID driver among the storage drivers to load automatically.").trim();
  }
  return res;
}

function register(ipcMain, deps) {
  ipcMain.handle('bootdrive:driversFetch', async (_evt, args) => {
    { const brBusy = deps.bootRepairRefusal(); if (brBusy) return brBusy; }
    if (!deps.isElevated()) return { ok: false, error: MSG.admin };
    const job = deps.claimJob();
    if (!job) return { ok: false, error: MSG.busy };
    try {
      return await afterChange(deps, job, await fetchPacks(deps, job, { fresh: !!(args && args.fresh) }));
    } catch (err) {
      return deps.bootFail(err);
    } finally {
      deps.releaseJob(job);
    }
  });
  // A job-holding handler: Boot repair idle, admin, one job. A library change also brings
  // the running stick's automatic loading up to date in the same job (4.9).
  const withJob = (fn, adminMsg, o) => async (_evt, args) => {
    { const brBusy = deps.bootRepairRefusal(); if (brBusy) return brBusy; }
    if (!deps.isElevated()) return { ok: false, error: adminMsg || OWN_MSG.admin };
    const job = deps.claimJob();
    if (!job) return { ok: false, error: MSG.busy };
    try {
      const res = await fn(job, args);
      return o && o.noRebuild ? res : await afterChange(deps, job, res);
    } catch (err) { return deps.bootFail(err); } finally { deps.releaseJob(job); }
  };
  ipcMain.handle('bootdrive:driversPickOwn', async (_evt, args) => {
    try { return await pickOwn(deps, args); } catch (err) { return deps.bootFail(err); }
  });
  ipcMain.handle('bootdrive:driversAddOwn', withJob((job, args) => addOwn(deps, job, args)));
  ipcMain.handle('bootdrive:driversRemoveOwn', withJob((job, args) => removeOwn(deps, job, args), OWN_MSG.removeAdmin));
  require('./drivers-find').register(ipcMain, deps, { withJob });
  require('./drivers-stick').register(ipcMain, deps, { withJob: (fn, adminMsg) => withJob(fn, adminMsg, { noRebuild: true }) });
  return { statusFor, cleanLibrary, storageDir };
}

module.exports = {
  URLS, SPACE, LOCKED_RE, LOCKED_RECORD, MSG,
  register, fetchPacks, storageDir, statusFor, cleanLibrary,
  recordLocked, markLive, cleanLocked, parseSlt, checkListing, assertTreeInside, tailOnlyWarning,
  sigcheck, checkCats, unpack, saveLibrary, problemText, afterChange,
  OWN_MSG, OWN_ID_RE, walkCapped, copyPinned, ensurePlainDir, libraryBase, saveOwn, removeOwnFrom, addOwnFrom, addOwn, removeOwn, pickOwn, ownLibrary,
  checkMakerSig, download, netCode, freeBytes, dErr, mbText, versionOf, layoutOf,
};
