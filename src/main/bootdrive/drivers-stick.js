'use strict';
// Storage drivers on sticks and in folders (plan section 4, with the OWNER CHANGE of 18 Dec):
//
// - copyDriversTo: the library's drivers into <root>\TM-Tools\Drivers\Storage on a stick or
//   in a chosen folder, checked file by file against the library's index
// - buildInjection / setAutoLoad: the automatic-loading archive and Windows Setup template
//   in <stick>\ventoy, written in an order that never leaves ventoy.json naming a missing file
// - the running stick's automatic loading, the stick card's drivers state, and the
//   bootdrive:driversTargets / driversPickFolder / driversCopy / driversAutoLoad handlers
//
// Nothing is ever written or deleted outside <root>\TM-Tools\Drivers\Storage (and, for
// automatic loading on a TM boot stick, the two fixed files in <stick>\ventoy plus its
// ventoy.json and marker). Other TM-Tools folders belong to the owner's portable tools.
// Inside Storage, folders are only removed by the fixed patterns below.

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./drivers');
const S = require('./stick');
const Z = require('./zip-writer');

const MB = 1024 * 1024;
const STORAGE_PARTS = D.STORAGE_DIR.split('\\');          // ['TM-Tools', 'Drivers', 'Storage']
const TOP_RE = /^(Dell-WinPE|HP-WinPE|Own\/own-[0-9a-f]{8})$/;
const ZIP_NAME = path.posix.basename(S.DRIVERS_ZIP);        // TM-storage-drivers.zip
const XML_NAME = path.posix.basename(S.DRIVERS_XML);        // TM-storage-drivers.xml

const I = () => require('./drivers-ipc');                   // lazy: drivers-ipc requires this file

function sErr(code, msg, extra) {
  const e = new Error(msg);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}
const mbWhole = (n) => Math.max(1, Math.round(Number(n) / MB)) + ' MB';
const cancelled = () => sErr('ECANCELLED', 'Cancelled.');
const inside = (base, p) => { const r = path.relative(base, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
const topOf = (rel) => { const p = rel.split('/'); return p[0] === D.OWN_DIR && p.length > 2 ? p[0] + '/' + p[1] : p[0]; };
const lstatOrNull = (p) => fsp.lstat(p).catch((e) => { if (e && e.code === 'ENOENT') return null; throw e; });

// <root>\TM-Tools\Drivers\Storage
const storageUnder = (root) => path.join(root, ...STORAGE_PARTS);
// The two automatic-loading files on a stick.
const zipOn = (root) => path.join(root, ...S.DRIVERS_ZIP.split('/').filter(Boolean));
const xmlOn = (root) => path.join(root, ...S.DRIVERS_XML.split('/').filter(Boolean));
const markerOn = (root) => path.join(root, 'ventoy', S.MARKER);

// Every folder from root down to <root>\TM-Tools\Drivers\Storage must be a plain folder or
// missing (never a link). With make: the missing ones are created, one level at a time.
async function storageChain(root, make) {
  const st = await lstatOrNull(root);
  if (!st || !st.isDirectory()) throw sErr('EGONE', 'The drive or folder is not there any more.');
  let cur = root;
  for (const part of STORAGE_PARTS) {
    cur = path.join(cur, part);
    await D.plainOrMissing(cur, true);
    if (make && !(await lstatOrNull(cur))) await fsp.mkdir(cur);
  }
  return cur;
}

// ---------------------------------------------------------------------------
// The marker (<stick>\ventoy\tm-bootdrive.json) and ventoy.json's drivers entries

async function readMarkerAt(root) {
  try {
    const st = await fsp.lstat(markerOn(root));
    if (!st.isFile() || st.size > 64 * 1024) return null;
    const m = JSON.parse(await fsp.readFile(markerOn(root), 'utf8'));
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch { return null; }
}

async function writeMarkerAt(root, change, opts) {
  const m = Object.assign({}, (await readMarkerAt(root)) || {}, change);
  for (const k of Object.keys(m)) if (m[k] === undefined) delete m[k];
  await D.plainOrMissing(path.join(root, 'ventoy'), true);
  await D.writeAtomic(markerOn(root), JSON.stringify(m, null, 2) + '\n', opts);
  return m;
}

// ventoy.json gets the injection/auto_install entries only while the marker asks for them
// AND both files are on the stick as plain files (4.2, S11).
async function menuDriversFlag(root) {
  const m = await readMarkerAt(root);
  return !!(m && m.autoLoad === true) && await S.driversFilesPresent(root);
}

// ---------------------------------------------------------------------------
// The library, as the stick code needs it

// { state, index, dir } for this context's library.
async function libraryOf(deps, ctx) {
  const c = ctx || await deps.bootContext(false);
  if (c.dirError) return { state: 'none', index: null, dir: null, ctx: c };
  const dir = I().storageDir(c);
  const r = await D.readIndex(dir).catch(() => ({ state: 'damaged', index: null }));
  return { state: r.state, index: r.index, dir, ctx: c };
}

// The automatic-loading set's identity: the tree hash of its exact file list.
function injectHash(index) {
  try { const set = D.injectionSet(index); return set.files.length ? D.treeHash(set.files) : null; } catch { return null; }
}

// ---------------------------------------------------------------------------
// Checking the library before it is copied anywhere

// Every top folder of the library is walked with lstat (a link anywhere refuses), and every
// listed file must be there as a plain file of the listed size.
async function checkSource(src) {
  const list = src.index.files.list;
  const tops = [...new Set(list.map((x) => topOf(x[0])))];
  const seen = new Map();
  for (const top of tops) {
    const base = path.join(src.dir, ...top.split('/'));
    let files;
    try { files = await D.walkFiles(base); }
    catch (e) { throw sErr('ESOURCE', e && e.code === 'ELINK' ? 'There is a link among the storage drivers in the library.' : 'A folder in the storage drivers is missing: ' + top); }
    for (const f of files) seen.set((top + '/' + f.rel).toLowerCase(), f.size);
  }
  for (const [rel, size] of list) {
    if (seen.get(rel.toLowerCase()) !== size) throw sErr('ESOURCE', 'A file in the storage drivers is missing or has changed: ' + rel);
  }
  return tops;
}

// The .cat of every binding INF in `drivers` must hash as listed and be signed by
// Microsoft's hardware programme (S8). `base` is the folder the rel paths are under.
async function checkCatsAt(deps, job, tmp, base, index, drivers) {
  const want = new Map();
  for (const d of drivers.filter((x) => x.role === 'bind')) {
    const rel = d.inf.slice(0, d.inf.lastIndexOf('/')) + '/' + d.cat;
    want.set(rel.toLowerCase(), rel);
  }
  if (!want.size) return 0;
  const byRel = new Map(index.files.list.map((x) => [x[0].toLowerCase(), x]));
  const files = [];
  for (const rel of want.values()) {
    const row = byRel.get(rel.toLowerCase());
    if (!row) throw sErr('ECATBAD', 'A driver catalogue is not in the list.');
    const abs = path.join(base, ...row[0].split('/'));
    if ((await D.sha256File(abs)) !== row[2]) throw sErr('ECATBAD', 'A driver catalogue has changed.');
    files.push(abs);
  }
  const map = await I().sigcheck(deps, job, tmp, files, 'authenticode');
  for (const f of files) if (!D.signerOk(map.get(f.toLowerCase()), 'microsoft')) throw sErr('ECATBAD', 'A driver catalogue is not signed by Microsoft.');
  return files.length;
}

// ---------------------------------------------------------------------------
// copyDriversTo (4.5)

// Copy `src` ({ dir, index } of the library) into <root>\TM-Tools\Drivers\Storage.
// opts: { layout: 'boot' (a TM boot stick: whole top folders replaced, old TM folders
// removed by pattern) | 'plain' (add-only), tmp (locked folder for the signature check),
// version, onBytes(done, total), renameOpts, step(name) (tests: stop part-way) }.
// Returns { where, copied, skipped, keptOld, removed, bytes }.
async function copyDriversTo(deps, job, src, root, opts) {
  const o = opts || {};
  const layout = o.layout === 'boot' ? 'boot' : 'plain';
  const step = async (n) => { if (o.step) await o.step(n); };
  const index = src.index;
  const list = index.files.list;
  const libTops = await checkSource(src);
  const dest = await storageChain(root, false);
  for (const [rel] of list) {
    const top = topOf(rel);
    const work = top.startsWith(D.OWN_DIR + '/') ? D.OWN_DIR + '.tmcopy/' + rel.slice(D.OWN_DIR.length + 1) : top + '.tmcopy' + rel.slice(top.length);
    if (!D.absOk(dest, rel) || (layout === 'boot' && !D.absOk(dest, work))) throw sErr('ELONG', "A driver's path is too long to copy there.");
  }
  if (o.tmp) await checkCatsAt(deps, job, o.tmp, src.dir, index, index.drivers);
  if (job.cancelled) throw cancelled();

  // What is there now.
  const prevRead = await D.readIndex(dest).catch(() => ({ state: 'damaged', index: null }));
  const prev = prevRead.state === 'ready' ? prevRead.index : null;
  const prevListed = new Set(prev ? prev.files.list.map((x) => x[0].toLowerCase()) : []);
  const hasFile = async (name) => { const st = await lstatOrNull(path.join(dest, name)); if (st && (st.isSymbolicLink() || !st.isFile())) throw sErr('ELINK', 'There is a link or an unexpected item where ' + name + ' should be.'); return !!st; };
  const hasIndex = await hasFile(D.INDEX_FILE);
  const hasReadme = await hasFile(D.README_FILE);
  await hasFile(D.VENTOYIGNORE);

  // Per file: missing, same or different. Links on the way refuse the whole copy.
  const state = new Map();           // rel -> 'same' | 'missing' | 'diff'
  const dirOk = new Set();
  const checkDirs = async (rel) => {
    const parts = rel.split('/').slice(0, -1);
    let cur = dest; let key = '';
    for (const p of parts) {
      cur = path.join(cur, p); key = key ? key + '/' + p : p;
      if (dirOk.has(key)) continue;
      const st = await lstatOrNull(cur);
      if (st && (st.isSymbolicLink() || !st.isDirectory())) throw sErr('ELINK', 'There is a link or an unexpected item among the driver folders: ' + key);
      dirOk.add(key);
      if (!st) return false;
    }
    return true;
  };
  for (const [rel, size, sha] of list) {
    if (job.cancelled) throw cancelled();
    const dirThere = await checkDirs(rel);
    const st = dirThere ? await lstatOrNull(path.join(dest, ...rel.split('/'))) : null;
    if (st && (st.isSymbolicLink() || !st.isFile())) throw sErr('ELINK', 'There is a link or an unexpected item where a driver file should be: ' + rel);
    if (!st) state.set(rel, 'missing');
    else if (st.size === size && (await D.sha256File(path.join(dest, ...rel.split('/')))) === sha) state.set(rel, 'same');
    else state.set(rel, 'diff');
  }

  let plan;
  if (layout === 'plain') {
    // Add-only. A file that differs is replaced only when TM Toolset's own index there
    // lists it; anything else means the folder is not TM Toolset's: nothing is written.
    const foreign = [...state].some(([rel, s]) => s === 'diff' && !prevListed.has(rel.toLowerCase())) || ((hasIndex || hasReadme) && !prev);
    if (foreign) throw sErr('EFOREIGN', "There's already a storage drivers folder there that TM Toolset didn't make.");
    const files = list.filter((x) => state.get(x[0]) !== 'same');
    const libReleases = new Set(index.drivers.map((d) => d.release));
    let keptOld = 0;
    for (const r of prev ? [...new Set(prev.drivers.map((d) => d.release))] : []) {
      if (libReleases.has(r)) continue;
      const st = await lstatOrNull(path.join(dest, ...r.split('/'))).catch(() => null);
      if (st && st.isDirectory() && !st.isSymbolicLink()) keptOld++;
    }
    plan = { files, keptOld, replace: [], remove: [] };
  } else {
    // TM Toolset's own folder: a top folder whose files differ (or has extra files) is
    // replaced whole. Old TM folders go only by the fixed pattern rule (S9).
    // Only a top folder that the stick's own valid TM index lists is ever replaced. One
    // that is there but not listed (made by hand, by another tool, or with no index at
    // all) is never deleted: if it holds only the library's own files (a first copy
    // that stopped part-way) the missing ones are added; a file in it that differs, or
    // any other file, means it isn't TM Toolset's, and nothing is written.
    const prevTopSet = new Set(prev ? prev.files.list.map((x) => topOf(x[0]).toLowerCase()) : []);
    const foreignTop = () => sErr('EFOREIGN', "There's already a storage drivers folder there that TM Toolset didn't make.");
    const replace = [];
    const add = [];
    for (const top of libTops) {
      const rows = list.filter((x) => topOf(x[0]) === top);
      const liveAbs = path.join(dest, ...top.split('/'));
      const liveSt = await lstatOrNull(liveAbs);
      if (liveSt && !prevTopSet.has(top.toLowerCase())) {
        if (liveSt.isSymbolicLink() || !liveSt.isDirectory()) throw sErr('ELINK', 'There is a link or an unexpected item among the driver folders: ' + top);
        if (rows.some((x) => state.get(x[0]) === 'diff')) throw foreignTop();
        const mine = new Set(rows.map((x) => x[0].slice(top.length + 1).toLowerCase()));
        const there = await D.walkFiles(liveAbs);
        if (there.some((f) => !mine.has(f.rel.toLowerCase()) && !/\.tmpart-[0-9a-f]+$/i.test(f.rel))) throw foreignTop();
        add.push(...rows.filter((x) => state.get(x[0]) === 'missing'));
        continue;
      }
      let differs = rows.some((x) => state.get(x[0]) !== 'same');
      if (!differs) {
        const there = await D.walkFiles(path.join(dest, ...top.split('/'))).catch((e) => { if (e && e.code === 'ELINK') throw e; return []; });
        differs = there.length !== rows.length;
      }
      if (differs) replace.push(top);
    }
    const remove = [];
    const prevTops = prev ? [...new Set(prev.files.list.map((x) => topOf(x[0])))] : [];
    for (const top of prevTops) {
      if (libTops.includes(top) || !TOP_RE.test(top)) continue;
      const abs = path.join(dest, ...top.split('/'));
      if (!inside(dest, abs)) continue;
      const st = await lstatOrNull(abs).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
      remove.push(top);
    }
    plan = { files: list.filter((x) => replace.includes(topOf(x[0]))).concat(add), keptOld: 0, replace, add, remove };
  }

  const bytes = plan.files.reduce((s, x) => s + x[1], 0);
  const free = await I().freeBytes(deps, dest || root);
  if (free != null && bytes && free < bytes + 16 * MB) throw sErr('ESPACE', 'There isn\'t enough free space for the storage drivers (about ' + mbWhole(bytes + 16 * MB) + ' needed).', { need: bytes + 16 * MB });
  if (job.cancelled) throw cancelled();
  await step('planned');

  // From here on, files are written.
  await storageChain(root, true);
  await I().cleanLibrary(dest);
  let done = 0;
  const copyOne = async (row, to) => {
    if (job.cancelled) throw cancelled();
    const [rel, size, sha] = row;
    const from = path.join(src.dir, ...rel.split('/'));
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await D.plainOrMissing(to, false);
    await fsp.copyFile(from, to);
    const st = await fsp.lstat(to);
    if (!st.isFile() || st.size !== size || (await D.sha256File(to)) !== sha) {
      // The library's own file changed since it was listed, or the drive wrote it wrongly.
      const srcSha = await D.sha256File(from).catch(() => null);
      if (srcSha !== sha) throw sErr('ESOURCE', 'A file in the storage drivers has changed: ' + rel);
      throw sErr('EVERIFY', 'A driver file did not copy correctly: ' + rel);
    }
    done += size;
    if (o.onBytes) o.onBytes(done, bytes);
  };
  const working = [];
  try {
    // Add-only files (all of the plain layout; a boot-layout folder TM Toolset didn't
    // make): each written beside its name and renamed into place.
    for (const row of layout === 'plain' ? plan.files : plan.add) {
      const to = path.join(dest, ...row[0].split('/'));
      const part = to + '.tmpart-' + crypto.randomBytes(4).toString('hex');
      working.push(part);
      await copyOne(row, part);
      await D.renameRetry(part, to, o.renameOpts);
      working.pop();
      await step('file');
    }
    if (layout !== 'plain') {
      for (const top of plan.replace) {
        const own = top.startsWith(D.OWN_DIR + '/');
        const id = own ? top.slice(D.OWN_DIR.length + 1) : '';
        const workRoot = path.join(dest, own ? D.OWN_DIR + '.tmcopy' : top + '.tmcopy');
        const work = own ? path.join(workRoot, id) : workRoot;
        const live = path.join(dest, ...top.split('/'));
        const oldRoot = path.join(dest, own ? D.OWN_DIR + '.tmold' : top + '.tmold');
        const old = own ? path.join(oldRoot, id) : oldRoot;
        for (const p of [workRoot, oldRoot, live]) await D.plainOrMissing(p, true);
        await fsp.rm(work, { recursive: true, force: true });
        working.push(workRoot);
        for (const row of list.filter((x) => topOf(x[0]) === top)) {
          await copyOne(row, path.join(work, ...row[0].slice(top.length + 1).split('/')));
        }
        if (job.cancelled) throw cancelled();
        await step('copied ' + top);
        // Swap: the finished copy in, the old one out (put back if the swap fails).
        if (own) { await D.plainOrMissing(path.join(dest, D.OWN_DIR), true); await fsp.mkdir(path.join(dest, D.OWN_DIR), { recursive: true }); }
        await fsp.rm(old, { recursive: true, force: true });
        const hadLive = !!(await lstatOrNull(live));
        if (hadLive) { await fsp.mkdir(path.dirname(old), { recursive: true }); await D.renameRetry(live, old, o.renameOpts); }
        try { await D.renameRetry(work, live, o.renameOpts); }
        catch (e) { if (hadLive) await D.renameRetry(old, live, o.renameOpts).catch(() => {}); throw e; }
        await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
        if (own) await fsp.rmdir(oldRoot).catch(() => {});
        await fsp.rmdir(workRoot).catch(() => {});
        working.pop();
        await step('swapped ' + top);
      }
      for (const top of plan.remove) {
        if (job.cancelled) throw cancelled();
        const abs = path.join(dest, ...top.split('/'));
        const st = await lstatOrNull(abs);
        if (!st || st.isSymbolicLink() || !st.isDirectory() || !inside(dest, abs)) continue;
        await fsp.rm(abs, { recursive: true, force: true });
        await step('removed ' + top);
      }
      const ownDir = path.join(dest, D.OWN_DIR);
      const ost = await lstatOrNull(ownDir);
      if (ost && ost.isDirectory() && !ost.isSymbolicLink()) await fsp.rmdir(ownDir).catch(() => {});   // only when empty
    }
    if (job.cancelled) throw cancelled();
    // The read-me, .ventoyignore (harmless) and the library's own index, then every listed
    // file is read back and compared (1.5): extra files never fail the check.
    const readme = D.readmeText({ layout, packs: index.packs, own: index.own.length > 0, version: o.version, date: new Date() });
    await D.writeAtomic(path.join(dest, D.README_FILE), readme, o.renameOpts);
    await D.writeAtomic(path.join(dest, D.VENTOYIGNORE), '', o.renameOpts);
    await step('readme');
    await D.writeIndex(dest, index, o.renameOpts);
    await step('index');
    for (const [rel, size, sha] of list) {
      if (job.cancelled) throw cancelled();
      const p = path.join(dest, ...rel.split('/'));
      const st = await fsp.lstat(p).catch(() => null);
      if (!st || !st.isFile() || st.size !== size || (await D.sha256File(p)) !== sha) throw sErr('EVERIFY', 'A driver file on the drive is not the same as the library\'s: ' + rel);
    }
  } finally {
    for (const w of working) await fsp.rm(w, { recursive: true, force: true }).catch(() => {});
  }
  return { where: dest, copied: plan.files.length, skipped: list.length - plan.files.length, keptOld: plan.keptOld, removed: plan.remove.length, bytes };
}

// ---------------------------------------------------------------------------
// The automatic-loading archive and template (4.3, 4.4)

// Built from a copy in the locked folder `tmp`: the chosen files are copied there and
// compared with the index's list, the binding INFs' .cat files are checked on that copy,
// and the zip is written from it. Returns { zip, xml, hash, files, bytes, dropped }.
async function buildInjection(deps, job, src, tmp, opts) {
  const o = opts || {};
  const set = D.injectionSet(src.index);
  if (!set.files.length) throw sErr('EEMPTY', 'The storage drivers have no Intel VMD or AMD RAID driver to load automatically.');
  await checkSource(src);     // no links anywhere in the library, every listed file there
  const base = path.join(tmp, 'inject');
  await fsp.mkdir(base, { recursive: true });
  let done = 0;
  for (const [rel, size, sha] of set.files) {
    if (job.cancelled) throw cancelled();
    const from = path.join(src.dir, ...rel.split('/'));
    const st = await fsp.lstat(from).catch(() => null);
    if (!st || !st.isFile()) throw sErr('ESOURCE', 'A file in the storage drivers is missing: ' + rel);
    const to = path.join(base, ...rel.split('/'));
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
    const t = await fsp.lstat(to);
    if (t.size !== size || (await D.sha256File(to)) !== sha) throw sErr((await D.sha256File(from).catch(() => null)) !== sha ? 'ESOURCE' : 'EVERIFY', 'A driver file is not the same as the library\'s list: ' + rel);
    done += size;
    if (o.onBytes) o.onBytes(done, set.bytes);
  }
  const chosen = new Set(set.releases);
  await checkCatsAt(deps, job, tmp, base, src.index, src.index.drivers.filter((d) => chosen.has(d.release) && (d.family === 'vmd' || d.family === 'amd')));
  if (job.cancelled) throw cancelled();
  const zip = path.join(tmp, ZIP_NAME);
  const xml = path.join(tmp, XML_NAME);
  await fsp.rm(zip, { force: true });
  await Z.writeZip(zip, set.files.map((x) => ({ name: D.STORAGE_REL + '/' + x[0], file: path.join(base, ...x[0].split('/')) })), { job });
  await fsp.writeFile(xml, D.templateXml(set.dirs), 'utf8');
  return { zip, xml, hash: D.treeHash(set.files), files: set.files.length, bytes: set.bytes, dropped: set.dropped };
}

// Copy a finished file onto the stick under a working name, read it back, then rename it
// over the old one (retrying while Defender holds it).
async function placeFile(from, to, renameOpts) {
  const part = to + '.tmcopy';
  await D.plainOrMissing(to, false);
  await D.plainOrMissing(part, false);
  await fsp.rm(part, { force: true });
  try {
    const want = await D.sha256File(from);
    await fsp.copyFile(from, part);
    if ((await D.sha256File(part)) !== want) throw sErr('EVERIFY', 'A file did not copy correctly to the stick.');
    await D.renameRetry(part, to, renameOpts);
  } finally { await fsp.rm(part, { force: true }).catch(() => {}); }
}

// Plain files only, exact names. A link or folder in their place is left alone.
async function removePlain(p) {
  const st = await lstatOrNull(p).catch(() => null);
  if (st && st.isFile() && !st.isSymbolicLink()) await fsp.rm(p, { force: true });
}

// 4.8: switch automatic loading on (or rebuild it) or off on a TM boot stick.
// opts: { src ({ dir, index }) when on, tmp (locked folder) when on, writeMenu(root),
// renameOpts, step(name) }.
// On:  archive and template written (working name, read back, rename) -> marker
//      autoLoad true -> ventoy.json rewritten.
// Off: marker autoLoad false -> ventoy.json rewritten -> the two files deleted.
// Stopping after any step never leaves ventoy.json naming a file that isn't there.
async function setAutoLoad(deps, job, root, on, opts) {
  const o = opts || {};
  const step = async (n) => { if (o.step) await o.step(n); };
  const vdir = path.join(root, 'ventoy');
  await D.plainOrMissing(vdir, true);
  if (!(await lstatOrNull(vdir))) throw sErr('ENOTOURS', 'This stick has no ventoy folder.');
  await D.plainOrMissing(path.join(vdir, 'ventoy.json'), false);
  if (on) {
    const inj = await buildInjection(deps, job, o.src, o.tmp, { onBytes: o.onBytes });
    await step('built');
    const sdir = path.join(vdir, 'script');
    await D.plainOrMissing(sdir, true);
    await fsp.mkdir(sdir, { recursive: true });
    if (job.cancelled) throw cancelled();
    await placeFile(inj.zip, zipOn(root), o.renameOpts);
    await step('zip');
    await placeFile(inj.xml, xmlOn(root), o.renameOpts);
    await step('xml');
    await writeMarkerAt(root, { autoLoad: true, autoLoadSet: inj.hash }, o.renameOpts);
    await step('marker');
    await o.writeMenu(root);
    await step('menu');
    return { on: true, files: inj.files, bytes: inj.bytes, dropped: inj.dropped };
  }
  await writeMarkerAt(root, { autoLoad: false, autoLoadSet: undefined }, o.renameOpts);
  await step('marker');
  await o.writeMenu(root);
  await step('menu');
  await removePlain(zipOn(root));
  await step('zip');
  await removePlain(xmlOn(root));
  await removePlain(zipOn(root) + '.tmcopy');
  await removePlain(xmlOn(root) + '.tmcopy');
  await step('xml');
  return { on: false };
}

// The automatic-loading state of a stick: { autoLoad, zip: 'ok'|'old'|'missing' }.
async function autoLoadState(root, libHash) {
  const m = await readMarkerAt(root);
  const autoLoad = !!(m && m.autoLoad === true);
  if (!autoLoad) return { autoLoad, zip: 'ok' };
  if (!(await S.driversFilesPresent(root))) return { autoLoad, zip: 'missing' };
  return { autoLoad, zip: libHash && m.autoLoadSet === libHash ? 'ok' : 'old' };
}

// ---------------------------------------------------------------------------
// The stick TM Toolset runs from (4.9)

const rootOf = (ctx) => (ctx && ctx.drive ? (ctx.drive.root || (/^[A-Za-z]$/.test(String(ctx.drive.letter || '')) ? ctx.drive.letter.toUpperCase() + ':\\' : null)) : null);
const runningOurs = (ctx) => !!(ctx && ctx.mode === 'stick' && ctx.ventoy && ctx.ventoy.detected && rootOf(ctx));

// statusFor's runningStick: null unless running from a TM boot stick.
async function runningStick(ctx, index) {
  if (!runningOurs(ctx)) return null;
  const root = rootOf(ctx);
  const m = await readMarkerAt(root);
  if (!m) return null;
  const a = await autoLoadState(root, index ? injectHash(index) : null);
  return { autoLoad: a.autoLoad, zip: a.zip, injectable: !!(index && injectHash(index)) };
}

// After a library change in the same job: when the running stick asks for automatic
// loading and its archive no longer matches the library, it is rebuilt. A failure leaves
// the library change in place (the section then says the stick needs updating).
async function rebuildRunning(deps, job) {
  try {
    const ctx = await deps.bootContext(false);
    if (!runningOurs(ctx) || ctx.dirError) return null;
    const root = rootOf(ctx);
    const lib = await libraryOf(deps, ctx);
    if (lib.state !== 'ready') return null;
    const libHash = injectHash(lib.index);
    const a = await autoLoadState(root, libHash);
    if (!a.autoLoad || a.zip === 'ok') return null;
    if (!libHash) {
      // Nothing left to load automatically (no Intel VMD or AMD RAID driver in the
      // library): rebuilding can never work, so automatic loading is switched off.
      deps.bootSend({ phase: 'drivers', text: "Switching this stick's automatic loading off…", pct: -1 });
      await setAutoLoad(deps, job, root, false, { writeMenu: deps.bootStickMenuWrite, renameOpts: deps.renameOpts });
      deps.tmLog('bootdrive', 'drivers-autoload', 'ok', 'running stick off, nothing to load');
      return 'off';
    }
    deps.bootSend({ phase: 'drivers', text: "Updating this stick's automatic loading…", pct: -1 });
    let tmp = null;
    try {
      tmp = await deps.bootLockedDir('tm-drv-');
      await setAutoLoad(deps, job, root, true, { src: lib, tmp, writeMenu: deps.bootStickMenuWrite, renameOpts: deps.renameOpts });
      deps.tmLog('bootdrive', 'drivers-autoload', 'ok', 'running stick rebuilt');
      return 'ok';
    } finally { if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
  } catch (e) {
    deps.tmLog('bootdrive', 'drivers-autoload', 'failed', 'running stick, ' + D.ascii((e && e.code) || 'error', 20));
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// Sticks (bootStickExtras) and copy targets

// x.drivers for a Ventoy stick's card: { state: 'none'|'old'|'same'|'unknown', damaged,
// autoLoad, autoLoadOld }. lib = libraryInfo().
async function stickState(root, lib) {
  const r = await D.readIndex(storageUnder(root)).catch(() => ({ state: 'damaged', index: null }));
  let state;
  if (r.state === 'none') state = 'none';
  else if (r.state !== 'ready') state = 'unknown';
  else if (!lib || lib.state !== 'ready') state = 'unknown';
  else state = r.index.files.tree === lib.tree ? 'same' : 'old';
  const a = await autoLoadState(root, lib && lib.injectHash);
  return { state, damaged: r.state === 'damaged', autoLoad: a.autoLoad, autoLoadOld: a.autoLoad && a.zip !== 'ok' && !!(lib && lib.injectHash) };
}

async function libraryInfo(deps, ctx) {
  const lib = await libraryOf(deps, ctx);
  if (lib.state !== 'ready') return { state: lib.state, tree: null, injectHash: null, bytes: 0 };
  return { state: 'ready', tree: lib.index.files.tree, injectHash: injectHash(lib.index), bytes: lib.index.files.bytes };
}

const gbFree = (n) => (n == null ? '' : ', ' + Math.max(0, Math.round((Number(n) / 1073741824) * 10) / 10) + ' GB free');

// bootdrive:driversTargets: plugged-in sticks the drivers may be copied to, by key.
async function targets(deps) {
  const { ctx, sticks, appDisk, reserved } = await deps.bootSticks();
  const lib = await libraryOf(deps, ctx);
  const out = [];
  for (const s of sticks) {
    const t = S.fileTarget(s.disk, appDisk, reserved);
    if (!t.ok) continue;
    const boot = !!(s.info.ours && s.disk.ventoy);
    const name = D.ascii(s.info.label || s.info.model || 'USB drive', 40) || 'USB drive';
    out.push({
      key: s.info.key, kind: boot ? 'boot' : 'plain',
      title: name + ' (' + t.letter + ':)' + gbFree(t.freeBytes), freeBytes: t.freeBytes,
      note: boot ? 'A TM boot stick. The drivers go in TM-Tools\\Drivers\\Storage.' : 'An ordinary USB stick. Its files stay as they are.',
    });
  }
  return { bytes: lib.state === 'ready' ? lib.index.files.bytes : 0, ready: lib.state === 'ready', targets: out };
}

// A chosen folder (already a real path): every rule re-checked (S15). rules: { local(p),
// isSystemRoot(p), avoid: [folders the copy may not go into or around] }.
function folderProblem(real, rules) {
  const r = rules || {};
  if (!r.local(real)) return 'Choose a folder on one of this PC\'s drives. Network folders are not used.';
  if (r.isSystemRoot(real)) return 'Choose a folder, not the whole Windows drive.';
  // The chosen folder may not be one of these or inside one, and the drivers folder made in
  // it may not hold one (a copy only ever adds files, but nothing of TM Toolset's own or
  // Windows' is ever put at risk by a copy).
  const dest = storageUnder(rootForFolder(real));
  for (const a of (r.avoid || []).filter(Boolean)) {
    const ab = path.resolve(a);
    if (path.relative(ab, real) === '' || inside(ab, real) || path.relative(ab, dest) === '' || inside(dest, ab)) return "Choose a folder away from TM Toolset's own folders, its installer library and Windows' folders.";
  }
  return null;
}

// The root a chosen folder stands for: <chosen>\TM-Tools\Drivers\Storage, unless the chosen
// folder is already TM-Tools, TM-Tools\Drivers or TM-Tools\Drivers\Storage.
function rootForFolder(real) {
  const parts = STORAGE_PARTS.map((s) => s.toLowerCase());
  let p = real;
  for (let n = parts.length; n >= 1; n--) {
    const tail = []; let q = p;
    for (let i = 0; i < n; i++) { tail.unshift(path.basename(q).toLowerCase()); q = path.dirname(q); }
    if (tail.join('/') === parts.slice(0, n).join('/') && q !== p) return q;
  }
  return p;
}

// ---------------------------------------------------------------------------
// The handlers

const MSG = {
  admin: 'Copying the storage drivers needs TM Toolset to be running as administrator.',
  notReady: "The storage drivers aren't ready yet. Press Get the storage drivers first.",
  damaged: 'The storage drivers need fetching again before they can be copied. Press Get the storage drivers first.',
  gone: 'That stick is no longer plugged in. Plug it back in and try again.',
  notHanded: 'That folder was not chosen through TM Toolset, so nothing was copied. Choose it again.',
  folderGone: "That folder can't be found any more. Choose it again.",
  autoAdmin: 'Changing automatic loading needs TM Toolset to be running as administrator.',
  notStick: 'Automatic loading can only be changed on the TM boot stick TM Toolset is running from.',
};

function copyError(e, where, layout) {
  const code = (e && e.code) || 'error';
  const on = where ? ' on ' + where : '';
  switch (code) {
    case 'EFOREIGN': return "There's already a TM-Tools\\Drivers\\Storage folder" + on + " that TM Toolset didn't make, so the storage drivers weren't copied. Rename or move it, then try again.";
    case 'ELINK': return 'There is a link or an unexpected item where the storage drivers go' + on + ', so it was left alone. Delete it, then try again.';
    case 'ESPACE': return "There isn't enough free space" + on + ' for the storage drivers (about ' + mbWhole(e.need || 0) + ' needed). Free some space and try again.';
    case 'ENOSPC': return 'The drive filled up while copying the storage drivers. Free some space, then copy again to finish.';
    case 'ELONG': return "A driver's path is too long to copy there. Choose a folder nearer the top of the drive.";
    case 'EVERIFY': return 'A driver file did not copy correctly' + on + '. The drive may be faulty: try again, or use another one.';
    case 'ESOURCE': return "The storage drivers in the library have changed since they were fetched, so they weren't copied. Press Check for newer packs to fetch them again.";
    case 'ECATBAD': return "A storage driver's catalogue isn't signed by Microsoft any more, so the storage drivers weren't copied. Press Check for newer packs to fetch the drivers again.";
    case 'ESIG': return "The signature check on the storage drivers couldn't run, so the storage drivers weren't copied. Try again.";
    case 'EGONE': return 'The drive or folder is not there any more. Check it is plugged in, then try again.';
    case 'ECANCELLED': return layout === 'boot' ? 'Stopped. The storage drivers on the stick may be part-updated: press Update storage drivers again to finish.' : 'Stopped. Files already copied were left in place: copy again to finish.';
    case 'EACCES': case 'EPERM': return "TM Toolset couldn't write" + on + '. Check the drive isn\'t write-protected or open in another program, then try again.';
    default: return 'The storage drivers could not be copied (' + D.ascii(code, 20) + '). Try again.';
  }
}

// bootdrive:driversCopy { key } | { folder } with a claimed job.
async function copyJob(deps, job, args) {
  const a = args || {};
  const say = (t, pct) => { if (!job.cancelled) deps.bootSend({ phase: 'drivers', text: t, pct: typeof pct === 'number' ? pct : -1 }); };
  let tmp = null; let where = ''; let layout = 'plain'; let kind = a.folder ? 'folder' : 'stick';
  try {
    const ctx = await deps.bootContext(false);
    const lib = await libraryOf(deps, ctx);
    if (lib.state === 'damaged') return { ok: false, error: MSG.damaged };
    if (lib.state !== 'ready') return { ok: false, error: MSG.notReady };
    let root; let stickRoot = null;
    if (typeof a.folder === 'string' && a.folder) {
      if (!deps.bootWasHanded(a.folder, 'drvDest')) return { ok: false, error: MSG.notHanded };
      let real;
      try { real = await fsp.realpath(a.folder); } catch { return { ok: false, error: MSG.folderGone }; }
      const st = await fsp.stat(real).catch(() => null);
      if (!st || !st.isDirectory()) return { ok: false, error: MSG.folderGone };
      const rules = deps.folderRules ? deps.folderRules() : null;
      const why = rules ? folderProblem(real, Object.assign({}, rules, { avoid: (rules.avoid || []).concat([lib.dir, ctx.dir]) })) : 'Folders cannot be checked here.';
      if (why) return { ok: false, error: why };
      root = rootForFolder(real);
      where = root;
    } else {
      const key = String(a.key || '');
      const { sticks, appDisk, reserved } = await deps.bootSticks();
      const s = sticks.find((x) => x.info.key === key);
      if (!s) return { ok: false, error: MSG.gone };
      const t = S.fileTarget(s.disk, appDisk, reserved);
      if (!t.ok) return { ok: false, error: "That stick can't be used. " + t.why };
      root = deps.driveRoot ? deps.driveRoot(t.letter) : t.letter + ':\\';
      where = t.letter + ':';
      if (s.info.ours && s.disk.ventoy) { layout = 'boot'; stickRoot = root; }
    }
    const libReal = await fsp.realpath(lib.dir).catch(() => lib.dir);
    const destWould = storageUnder(root);
    if (path.relative(libReal, destWould) === '' || inside(libReal, destWould) || inside(destWould, libReal)) return { ok: false, error: 'That is where the storage drivers are kept already. Choose another stick or folder.' };
    tmp = await deps.bootLockedDir('tm-drv-');
    say('Checking the storage drivers…', -1);
    const total = lib.index.files.bytes;
    const r = await copyDriversTo(deps, job, lib, root, {
      layout, tmp, version: I().versionOf(deps), renameOpts: deps.renameOpts,
      onBytes: (n, t) => say('Copying the storage drivers · ' + Math.round(n / MB) + ' of ' + Math.max(1, Math.round((t || total) / MB)) + ' MB', t ? Math.round((n / t) * 100) : -1),
    });
    let auto = null;
    if (stickRoot) {
      const m = await readMarkerAt(stickRoot);
      if (m && m.autoLoad === true) {
        const off = !injectHash(lib.index);   // nothing left to load automatically
        say(off ? 'Switching automatic loading off…' : 'Updating the automatic loading…', -1);
        try {
          if (off) { await setAutoLoad(deps, job, stickRoot, false, { writeMenu: deps.bootStickMenuWrite, renameOpts: deps.renameOpts }); auto = 'off'; }
          else { await setAutoLoad(deps, job, stickRoot, true, { src: lib, tmp, writeMenu: deps.bootStickMenuWrite, renameOpts: deps.renameOpts }); auto = 'ok'; }
        } catch (e) { if (job.cancelled || (e && e.code === 'ECANCELLED')) throw e; auto = 'failed'; deps.tmLog('bootdrive', 'drivers-autoload', 'failed', D.ascii((e && e.code) || 'error', 20)); }
      }
    }
    deps.tmLog('bootdrive', 'drivers-copy', 'ok', kind + ' ' + layout + ', ' + r.copied + ' copied, ' + r.skipped + ' already there, ' + r.keptOld + ' old kept, ' + r.removed + ' old removed' + (auto ? ', autoload ' + auto : ''));
    const shown = r.where;
    let toast = 'The storage drivers were copied to ' + shown + '.';
    if (!r.copied && !r.removed) toast = 'The storage drivers in ' + shown + ' were already up to date.';
    if (r.keptOld) toast += ' ' + (r.keptOld === 1 ? '1 older driver folder was' : r.keptOld + ' older driver folders were') + ' kept.';
    if (auto === 'failed') toast += " The stick's automatic loading couldn't be updated: press Update storage drivers on its card to try again.";
    if (auto === 'off') toast += " The stick's automatic loading was switched off: there is no Intel VMD or AMD RAID driver among the storage drivers to load automatically.";
    return { ok: true, data: { where: shown, copied: r.copied, skipped: r.skipped, keptOld: r.keptOld, removed: r.removed, bytes: r.bytes, autoLoad: auto, toast, autoFailed: auto === 'failed' } };
  } catch (e) {
    const code = (e && e.code) || 'error';
    if (job.cancelled || code === 'ECANCELLED') {
      deps.tmLog('bootdrive', 'drivers-copy', 'cancelled', kind + ' ' + layout);
      return { ok: false, cancelled: true, error: copyError({ code: 'ECANCELLED' }, where, layout) };
    }
    deps.tmLog('bootdrive', 'drivers-copy', 'failed', kind + ' ' + layout + ', ' + D.ascii(code, 20));
    return { ok: false, error: copyError(e, where, layout) };
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// bootdrive:driversAutoLoad { on } with a claimed job: the running TM boot stick only.
async function autoLoadJob(deps, job, args) {
  const on = !!(args && args.on === true);
  let tmp = null;
  try {
    const ctx = await deps.bootContext(false);
    if (!runningOurs(ctx) || ctx.dirError) return { ok: false, error: MSG.notStick };
    const root = rootOf(ctx);
    if (!(await readMarkerAt(root))) return { ok: false, error: MSG.notStick };
    const lib = await libraryOf(deps, ctx);
    if (on && lib.state !== 'ready') return { ok: false, error: lib.state === 'damaged' ? MSG.damaged : MSG.notReady };
    deps.bootSend({ phase: 'drivers', text: on ? 'Setting up automatic loading on this stick…' : 'Switching automatic loading off on this stick…', pct: -1 });
    if (on) tmp = await deps.bootLockedDir('tm-drv-');
    await setAutoLoad(deps, job, root, on, { src: lib, tmp, writeMenu: deps.bootStickMenuWrite, renameOpts: deps.renameOpts });
    deps.tmLog('bootdrive', 'drivers-autoload', 'ok', on ? 'on' : 'off');
    return { ok: true, data: { drivers: await I().statusFor(ctx), toast: on
      ? "This stick now offers the storage drivers when Windows Setup starts. Choose the TM-storage-drivers line in Ventoy's question to use them."
      : 'Automatic loading is off on this stick. The drivers are still in TM-Tools\\Drivers\\Storage for Load driver.' } };
  } catch (e) {
    const code = (e && e.code) || 'error';
    if (job.cancelled || code === 'ECANCELLED') return { ok: false, cancelled: true, error: 'Cancelled. Automatic loading was left as it was.' };
    deps.tmLog('bootdrive', 'drivers-autoload', 'failed', D.ascii(code, 20));
    if (code === 'EEMPTY') return { ok: false, error: e.message };
    if (code === 'ECATBAD' || code === 'ESOURCE' || code === 'ESIG' || code === 'ELINK' || code === 'EVERIFY') return { ok: false, error: copyError(e, 'this stick', 'boot').replace("so the storage drivers weren't copied", 'so automatic loading was left as it was').replace("so they weren't copied", 'so automatic loading was left as it was') };
    return { ok: false, error: 'Automatic loading could not be changed (' + D.ascii(code, 20) + '). Try again.' };
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// bootdrive:driversPickFolder: the native folder dialog; handed for 'drvDest' only (S15).
async function pickFolder(deps) {
  const win = deps.getWindow ? deps.getWindow() : null;
  const r = await deps.dialog.showOpenDialog(win, { title: 'Choose where the TM-Tools folder goes', properties: ['openDirectory', 'createDirectory'] });
  if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: true, data: null };
  return { ok: true, data: deps.bootHand(r.filePaths[0], 'drvDest') };
}

function register(ipcMain, deps, helpers) {
  const withJob = helpers.withJob;
  ipcMain.handle('bootdrive:driversTargets', async () => {
    try { return { ok: true, data: await targets(deps) }; } catch (err) { return deps.bootFail(err); }
  });
  ipcMain.handle('bootdrive:driversPickFolder', async () => {
    try { return await pickFolder(deps); } catch (err) { return deps.bootFail(err); }
  });
  ipcMain.handle('bootdrive:driversCopy', withJob((job, args) => copyJob(deps, job, args), MSG.admin));
  ipcMain.handle('bootdrive:driversAutoLoad', withJob((job, args) => autoLoadJob(deps, job, args), MSG.autoAdmin));
}

module.exports = {
  TOP_RE, STORAGE_PARTS, MSG, storageUnder, zipOn, xmlOn, markerOn, storageChain, topOf,
  readMarkerAt, writeMarkerAt, menuDriversFlag, libraryOf, libraryInfo, injectHash, checkSource, checkCatsAt,
  copyDriversTo, buildInjection, placeFile, setAutoLoad, autoLoadState, runningStick, rebuildRunning, rootOf,
  stickState, targets, folderProblem, rootForFolder, copyError, copyJob, autoLoadJob, pickFolder, register,
};
