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
  return Object.assign(D.driversStatus(state, index, where), { runningStick: null });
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
// that isn't recorded, doesn't match the name pattern, or isn't a plain folder is never
// touched. fs.rm unlinks links found inside rather than following them.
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
      if (t - at < LOCKED_AGE_MS) { keep.push([name, at]); continue; }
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

// 7za's exit code 1 is a warning. It is accepted only where allowed and only when the one
// warning is that data follows the archive (HP's signature, already checked by peTail).
function tailOnlyWarning(stderr) {
  const lines = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => /^(WARNINGS?:?|Warnings: \d+|There are (some )?data after the end of (the )?(archive|payload)\.?)$/i.test(l));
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

async function freeBytes(deps, dir) {
  try {
    if (deps.freeBytes) return await deps.freeBytes(dir);
    const s = await fsp.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch { return null; }
}
const driveOf = (p) => { const m = /^([A-Za-z]):/.exec(String(p || '')); return m ? m[1].toUpperCase() + ':' : 'the system drive'; };

function spaceError(where, need) {
  return dErr('ESPACE', "There isn't enough free space on " + driveOf(where) + ' to unpack the drivers (about ' + mbWhole(need) + ' needed). Free some space and try again.');
}

// List (with the checks) then unpack `archive` into `outDir`. opts: { type, filters,
// tailOk, code (the maker's failure code) }. Returns the listing's header.
async function unpack(deps, job, archive, outDir, opts) {
  const o = opts || {};
  let out;
  try { out = await deps.list7z(archive, o.type ? { type: o.type } : {}); }
  catch (e) { if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.'); throw dErr(o.code || 'E7Z', 'The archive could not be opened.'); }
  if (job.cancelled) throw dErr('ECANCELLED', 'Cancelled.');
  const parsed = parseSlt(out);
  const sum = checkListing(parsed, { root: outDir, type: o.expectType });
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
  if (!(code === 0 || (code === 1 && o.tailOk && tailOnlyWarning(r.stderr)))) throw dErr(o.code || 'E7Z', 'The archive could not be unpacked (7-Zip ' + code + ').');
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
  if (e && e.code === 'EHTTP') return dErr(maker + '-http', e.message);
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

// Before the first download of a job: room on the system drive for both packs (each
// download plus what it unpacks to, both held until the library is saved) and some
// headroom. Each unpack is checked again against its listed size.
async function checkSpace(deps, tmp) {
  const need = SPACE.dell + SPACE.hp + SPACE.headroom;
  const free = await freeBytes(deps, tmp);
  if (free != null && free < need) throw spaceError(tmp, need);
}

async function fetchDell(deps, job, tmp, prev, st, say) {
  say("Reading Dell's list of driver packs…", -1);
  const cab = path.join(tmp, 'DriverPackCatalog.cab');
  await download(deps, job, 'dell', URLS.dellCatalogue, cab, { maxBytes: D.LIMITS.catalogue });
  await checkMakerSig(deps, job, tmp, cab, 'dell', 'dell-catalogue-sig');
  const dpc = path.join(tmp, 'dpc');
  await unpack(deps, job, cab, dpc, { code: 'dell-catalogue', expectType: 'Cab', filters: ['DriverPackCatalog.xml'] });
  const xmlFile = path.join(dpc, 'DriverPackCatalog.xml');
  const xst = await fsp.lstat(xmlFile).catch(() => null);
  if (!xst || !xst.isFile() || xst.size > 32 * MB) throw dErr('dell-catalogue', "Dell's list of driver packs wasn't in the expected form.");
  let info;
  try { info = C.dellWinPE(X.decodeText(await fsp.readFile(xmlFile))); } catch (e) { throw dErr('dell-catalogue', (e && e.message) || "Dell's list of driver packs couldn't be read."); }
  const had = prev && prev.packs && prev.packs.dell;
  if (had && had.releaseId === info.releaseId && had.version === info.version && await hasFolder(st.libDir && path.join(st.libDir, D.PACK_DIRS.dell))) return { code: 'same', info };
  if (info.size > D.LIMITS.dellPack) throw dErr('dell-big', "Dell's pack is larger than expected.");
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
  await unpack(deps, job, file, out, { code: 'dell-7z', expectType: 'Cab', filters: ['winpe\\x64\\storage\\*'] });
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
  if (had && had.softpaq === softpaq && await hasFolder(st.libDir && path.join(st.libDir, D.PACK_DIRS.hp))) return { code: 'same', info: pick };
  // The page couldn't be read and there is nothing to compare with: the pin is fetched.
  let cva;
  try { cva = C.parseCva(await text(deps, job, 'hp', C.hpSoftpaqUrl(pick.sp, 'cva'), D.LIMITS.cva), { sp: pick.sp, winpe: true }); }
  catch (e) { if (e && /^(ECANCELLED|hp-offline)$/.test(e.code)) throw e; throw dErr('hp-cva', (e && e.message) || "HP's checksum file couldn't be read."); }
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
async function ensurePlainDir(dir) {
  const parts = [];
  let cur = path.resolve(dir);
  while (true) { const up = path.dirname(cur); if (up === cur) break; parts.unshift(cur); cur = up; }
  for (const p of parts) await D.plainOrMissing(p, true);
  await fsp.mkdir(dir, { recursive: true });
  await D.plainOrMissing(dir, true);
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
    // From here on nothing is interrupted: swap the finished folders in.
    job.driversCommitted = true;
    for (const p of parts) {
      const top = D.PACK_DIRS[p.maker];
      const live = path.join(libDir, top); const work = path.join(libDir, top + '.tmnew'); const old = path.join(libDir, top + '.tmold');
      await D.plainOrMissing(live, true);
      await fsp.rm(old, { recursive: true, force: true });
      const hadLive = await hasFolder(live);
      if (hadLive) await D.renameRetry(live, old, o.renameOpts);
      try { await D.renameRetry(work, live, o.renameOpts); }
      catch (e) { if (hadLive) await D.renameRetry(old, live, o.renameOpts).catch(() => {}); throw e; }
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
  try {
    const ctx = await deps.bootContext(false);
    if (ctx.dirError) throw dErr('EUNREACH', MSG.unreachable);
    const libDir = storageDir(ctx);
    const prevRead = await D.readIndex(libDir).catch(() => ({ state: 'damaged', index: null }));
    const prev = prevRead.state === 'ready' ? prevRead.index : null;
    tmp = await deps.bootLockedDir('tm-drv-');
    const st = { libDir };
    await checkSpace(deps, tmp);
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
    if (job.driversCommitted) msg = 'The new storage drivers were put in place, but their list could not be written (' + D.ascii(code, 20) + '). Press Get the storage drivers again to finish.';
    else if (code === 'ELINK') msg = 'There is a link or an unexpected item where the storage drivers folder should be, so nothing was written. Delete it, then try again.';
    else if (code === 'EVERIFY') msg = 'A driver file did not copy correctly, so the storage drivers were left as they were. The drive may be faulty: try again.';
    else if (code === 'ENOSPC') msg = 'The drive filled up while saving the storage drivers. They were left as they were. Free some space, then try again.';
    else if (/^E[A-Z]+$/.test(code) && !['ESPACE', 'EUNREACH', 'EBIG', 'ELONG', 'EPATH'].includes(code)) msg = 'The storage drivers could not be saved (' + code + '). They were left as they were. Try again.';
    return { ok: false, error: msg.slice(0, 400) };
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

function register(ipcMain, deps) {
  ipcMain.handle('bootdrive:driversFetch', async (_evt, args) => {
    { const brBusy = deps.bootRepairRefusal(); if (brBusy) return brBusy; }
    if (!deps.isElevated()) return { ok: false, error: MSG.admin };
    const job = deps.claimJob();
    if (!job) return { ok: false, error: MSG.busy };
    try {
      return await fetchPacks(deps, job, { fresh: !!(args && args.fresh) });
    } catch (err) {
      return deps.bootFail(err);
    } finally {
      deps.releaseJob(job);
    }
  });
  return { statusFor, cleanLibrary, storageDir };
}

module.exports = {
  URLS, SPACE, LOCKED_RE, LOCKED_RECORD, MSG,
  register, fetchPacks, storageDir, statusFor, cleanLibrary,
  recordLocked, cleanLocked, parseSlt, checkListing, assertTreeInside, tailOnlyWarning,
  sigcheck, checkCats, unpack, saveLibrary, problemText,
};
