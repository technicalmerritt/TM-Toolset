'use strict';

// Boot drive: the Windows installers (ISOs) kept on the USB stick, or in a library
// folder when the app runs from a PC. This file holds the logic with no Electron
// in it, so it can be tested with plain Node:
//   - what Microsoft says is current (release information page, checksum tables)
//   - the manifest that remembers what each ISO is (bootdrive.json next to the ISOs)
//   - the tags and "gotchas" shown for each installer
// The IPC handlers that call into it live in main.js.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const RELEASE_URLS = {
  win11: 'https://learn.microsoft.com/en-us/windows/release-health/windows11-release-information',
  win10: 'https://learn.microsoft.com/en-us/windows/release-health/release-information',
};
const HASH_URLS = {
  win11: 'https://www.microsoft.com/en-gb/software-download/windows11',
  win10: 'https://www.microsoft.com/en-gb/software-download/windows10ISO',
};
const DOWNLOAD_PAGE = { win11: HASH_URLS.win11, win10: 'https://www.microsoft.com/en-gb/software-download/windows10' };

// What each build number is, for when Microsoft's page can't be reached. `end` is the
// end of updates for Home and Pro. The page overrides these when it loads.
const KNOWN = [
  { os: 10, build: 19045, version: '22H2', end: '2025-10-14', final: true },
  { os: 10, build: 19044, version: '21H2', end: '2023-06-13' },
  { os: 11, build: 22000, version: '21H2', end: '2023-10-10' },
  { os: 11, build: 22621, version: '22H2', end: '2024-10-08' },
  { os: 11, build: 22631, version: '23H2', end: '2025-11-11' },
  { os: 11, build: 26100, version: '24H2', end: '2026-10-13' },
  { os: 11, build: 26200, version: '25H2', end: '2027-10-12' },
  { os: 11, build: 28000, version: '26H1', end: '2028-03-14', newDevicesOnly: true },
  { os: 11, build: 26300, version: '26H2', end: '2028-10-10' },
];

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// ---------- Microsoft's pages ----------

// The release information page as markdown: one summary row per version, then a
// history table per version ("**Version 26H2 (OS build 26300)**").
function parseReleaseInfo(md, os) {
  const out = { os, versions: [], history: {} };
  const lines = String(md || '').split(/\r?\n/);
  let hist = null;
  for (const line of lines) {
    const h = /^\*\*Version\s+(\w+)\s+\(OS build\s+(\d+)\)\*\*/.exec(line.trim());
    if (h) { hist = h[2]; out.history[hist] = out.history[hist] || []; continue; }
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length >= 8 && /^\d{2}H\d/.test(cells[0]) && /General Availability/i.test(cells[1])) {
      const latest = /^(\d+)\.(\d+)$/.exec(cells[7]);
      if (!latest) continue;
      out.versions.push({
        version: cells[0].replace(/\^.*$/, ''),
        available: isDate(cells[2]) ? cells[2] : null,
        homeProEnd: isDate(cells[3]) ? cells[3] : (/end of updates/i.test(cells[3]) ? 'ended' : null),
        latestDate: isDate(cells[6]) ? cells[6] : null,
        build: Number(latest[1]),
        latestUbr: Number(latest[2]),
      });
    } else if (hist && cells.length >= 4) {
      const b = /^(\d+)\.(\d+)$/.exec(cells[3]);
      if (b && isDate(cells[2]) && Number(b[1]) === Number(hist)) out.history[hist].push({ ubr: Number(b[2]), date: cells[2] });
    }
  }
  return out;
}

// The "Verify your download" tables: <tr><td>English International  64-bit</td><td>HASH</td></tr>
function parseHashTable(html) {
  const out = [];
  const re = /<tr>\s*<td>([^<]{2,80})<\/td>\s*<td>\s*([0-9A-Fa-f]{64})\s*<\/td>\s*<\/tr>/g;
  let m;
  while ((m = re.exec(String(html || '')))) out.push({ label: m[1].replace(/\s+/g, ' ').trim(), sha256: m[2].toLowerCase() });
  return out;
}

async function fetchText(url, accept) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctl.signal, headers: { 'User-Agent': 'TM-Toolset/1.0', Accept: accept || 'text/html' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally { clearTimeout(t); }
}

// Microsoft's current picture, cached in memory and in <dataDir>\bootdrive-cache.json so
// the tab still makes sense offline. Each part fails on its own.
let _ms = null;
async function loadMicrosoft(cacheFile, fresh) {
  const maxAge = 6 * 3600 * 1000;
  if (!_ms) {
    try { _ms = JSON.parse(await fsp.readFile(cacheFile, 'utf8')); } catch { _ms = null; }
  }
  // A good picture is kept for 6 hours. After a try that failed (wholly or partly),
  // wait 10 minutes before trying again, unless a fresh check was asked for.
  if (_ms && !fresh) {
    const bad = !!(_ms.errors && _ms.errors.length);
    const held = bad ? Date.now() - (_ms.triedAt || 0) < 10 * 60 * 1000 : Date.now() - (_ms.fetchedAt || 0) < maxAge;
    if (held) return _ms;
  }
  const next = { fetchedAt: Date.now(), releases: {}, hashes: {}, errors: [] };
  await Promise.all(['win11', 'win10'].map(async (k) => {
    try {
      const r = parseReleaseInfo(await fetchText(RELEASE_URLS[k], 'text/markdown'), k === 'win11' ? 11 : 10);
      if (!r.versions.length) throw new Error('no versions found');
      next.releases[k] = r;
    } catch (e) { next.errors.push(k + ' release list: ' + ((e && e.message) || e)); if (_ms && _ms.releases && _ms.releases[k]) next.releases[k] = _ms.releases[k]; }
    try {
      const h = parseHashTable(await fetchText(HASH_URLS[k]));
      if (!h.length) throw new Error('no checksums found');
      next.hashes[k] = h;
    } catch (e) { next.errors.push(k + ' checksums: ' + ((e && e.message) || e)); if (_ms && _ms.hashes && _ms.hashes[k]) next.hashes[k] = _ms.hashes[k]; }
  }));
  // Nothing new at all (offline): keep the old picture and its date, but say so.
  // Nothing is written to the cache file, so a later start still has the last good one.
  if (next.errors.length === 4) {
    _ms = Object.assign({ fetchedAt: 0, releases: {}, hashes: {} }, _ms || {}, { errors: next.errors, triedAt: Date.now() });
    return _ms;
  }
  next.triedAt = Date.now();
  _ms = next;
  try { await fsp.writeFile(cacheFile, JSON.stringify(_ms)); } catch { /* cache is optional */ }
  return _ms;
}

// ---------- What an ISO is ----------

// Everything known about a build number: static table first, Microsoft's page on top.
function releaseFor(build, ms) {
  const known = KNOWN.find((k) => k.build === build) || null;
  const os = known ? known.os : build >= 22000 ? 11 : 10;
  const rel = { os, build, version: known ? known.version : null, end: known ? known.end : null, final: !!(known && known.final), newDevicesOnly: !!(known && known.newDevicesOnly), latestUbr: null, latestDate: null, history: [] };
  const src = ms && ms.releases && ms.releases[os === 11 ? 'win11' : 'win10'];
  if (src) {
    const v = arr(src.versions).find((x) => x.build === build);
    if (v) {
      rel.version = v.version || rel.version;
      if (v.homeProEnd === 'ended') rel.ended = true; else if (v.homeProEnd) rel.end = v.homeProEnd;
      rel.latestUbr = v.latestUbr; rel.latestDate = v.latestDate; rel.listed = true;
    }
    rel.history = arr(src.history && src.history[String(build)]);
  }
  return rel;
}

// The newest Windows 11 release that existing PCs can use.
function newestWin11(ms) {
  const src = ms && ms.releases && ms.releases.win11;
  const list = arr(src && src.versions).filter((v) => v.available && !(KNOWN.find((k) => k.build === v.build) || {}).newDevicesOnly);
  list.sort((a, b) => (a.available < b.available ? 1 : -1));
  return list[0] || null;
}

// One line of facts from inspect.ps1's image list.
function summarise(info) {
  const images = arr(info && info.images).filter((i) => i && i.build);
  if (!images.length) return null;
  const first = images[0];
  const editions = [];
  for (const i of images) {
    const e = /^Core/i.test(i.edition) ? 'Home' : /^Professional/i.test(i.edition) ? 'Pro' : /^Education/i.test(i.edition) ? 'Education' : /^Enterprise/i.test(i.edition) ? 'Enterprise' : null;
    if (e && !editions.includes(e)) editions.push(e);
  }
  return { build: Number(first.build), ubr: Number(first.ubr) || 0, lang: String(first.lang || ''), arch: String(first.arch || ''), editions, images: images.length, imageFile: String(info.imageFile || ''), bypassNroFile: info.bypassNroFile === true ? true : info.bypassNroFile === false ? false : null };
}

function isoFileName(sum, rel) {
  const os = 'Windows' + rel.os;
  const ver = rel.version || 'build';
  const safe = (s) => String(s).replace(/[^A-Za-z0-9.-]+/g, '');
  return [os, safe(ver), sum.build + '.' + sum.ubr, safe(sum.lang || 'xx'), safe(sum.arch || 'x64')].join('_') + '.iso';
}

const LANG_NAMES = { 'en-GB': 'English (UK)', 'en-US': 'English (US)' };
const monthYear = (iso) => { const d = new Date(iso + 'T00:00:00Z'); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }); };
const dayMonthYear = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };

// ---------- Tags and gotchas for one installer ----------
// Text may contain `code` spans in backticks; the renderer turns those into <code>.

function describe(entry, ms, ctx, now) {
  now = now || Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const sizeGB = entry.size ? Math.round((entry.size / 1073741824) * 10) / 10 : null;
  const added = entry.added && !isNaN(Date.parse(entry.added)) ? String(entry.added) : null;
  const base = { file: entry.file, sizeGB, added };
  const raw = entry.info;
  const sum = raw && Number(raw.build) > 0
    ? { build: Number(raw.build), ubr: Number(raw.ubr) || 0, lang: String(raw.lang || ''), arch: String(raw.arch || ''), editions: arr(raw.editions).map(String), bypassNroFile: raw.bypassNroFile === true ? true : raw.bypassNroFile === false ? false : null }
    : null;
  if (!sum) {
    return Object.assign(base, {
      title: entry.file, meta: [sizeGB != null ? sizeGB + ' GB' : null].filter(Boolean).join(' · '), stripe: 'grey',
      tags: [{ kind: 'ghost', text: 'Not checked yet' }], gotchas: [], unchecked: true,
    });
  }
  const rel = releaseFor(sum.build, ms);
  const newest = newestWin11(ms);
  const title = 'Windows ' + rel.os + (rel.version ? ', version ' + rel.version : '');
  const ownName = /^Windows1[01]_/.test(entry.file) ? null : entry.file;   // a file the technician named themselves
  const meta = [ownName, 'Build ' + sum.build + '.' + sum.ubr, LANG_NAMES[sum.lang] || sum.lang, sum.arch === 'x64' ? '64-bit' : sum.arch, sum.editions.length ? (sum.editions.length > 1 ? sum.editions.slice(0, -1).join(', ') + ' and ' + sum.editions[sum.editions.length - 1] : sum.editions[0]) : null, sizeGB != null ? sizeGB + ' GB' : null, added ? 'added ' + dayMonthYear(added) : null].filter(Boolean).join(' · ');

  // Every Home and Pro version of Windows 10 was out of support by 14 Oct 2025.
  const ended = rel.ended || (rel.end && rel.end <= today) || (rel.os === 10 && today >= '2025-10-14');
  const isNewest = !!(newest && newest.build === sum.build);
  const tags = [];
  const gotchas = [];
  let stripe = 'ok';

  // Support
  if (ended) {
    tags.push({ kind: 'bad', text: rel.os === 10 ? (rel.end ? 'Out of support since ' + monthYear(rel.end) : 'Out of support') : 'Out of support for Home and Pro' });
    stripe = 'red';
  } else if (isNewest) tags.push({ kind: 'ok', text: 'Current release' });
  else if (rel.end) tags.push({ kind: 'ok', text: 'Supported until ' + monthYear(rel.end) });
  else tags.push({ kind: 'ghost', text: 'Support dates not known' });

  // Genuine
  // Compare the stored checksum with Microsoft's list as it is now; when the list
  // can't be reached, fall back to what was found when the ISO was added.
  const ev = entry.verified;
  let v = ev && typeof ev === 'object' ? { checked: ev.checked === true || ev.match === true, match: ev.match === true } : null;
  const x64 = !sum.arch || sum.arch === 'x64';
  if (x64 && typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(entry.sha256)) {
    const now2 = matchChecksum(entry.sha256, ms, rel.os);
    if (now2.checked) v = now2.match ? now2 : (v && v.match ? { checked: true, match: false, was: true } : now2);
  }
  // Only the 64-bit (x64) checksum lists are read, so other ISOs can't be compared.
  if (!x64) tags.push({ kind: 'ghost', text: "Checksum can't be checked for " + sum.arch + ' ISOs' });
  else if (v && v.match) tags.push({ kind: 'ok', text: "Genuine: matches Microsoft's checksum" });
  else if (v && v.was) tags.push({ kind: 'ghost', text: "Genuine when added; Microsoft has a newer download now" });
  else if (v && v.checked) tags.push({ kind: 'ghost', text: "Not on Microsoft's current checksum list" });
  else tags.push({ kind: 'ghost', text: 'Checksum not checked' });

  // How far behind the latest updates
  let canGetNewer = false;
  if (!ended && rel.latestUbr != null && sum.ubr < rel.latestUbr) {
    const made = arr(rel.history).find((h) => h.ubr === sum.ubr);
    let text = 'Updates have come out since this ISO was made';
    if (made && rel.latestDate) {
      const months = Math.round((Date.parse(rel.latestDate) - Date.parse(made.date)) / (30.44 * 86400000));
      if (months >= 1) text = 'About ' + months + (months === 1 ? ' month' : ' months') + ' of updates behind';
    }
    // An ISO that matches Microsoft's checksum list is the one they hand out today, so
    // there is nothing newer to fetch: Windows Update brings it up to date after install.
    if (v && v.match) tags.push({ kind: 'ghost', text: text + ' (Windows Update catches up after install)' });
    else {
      tags.push({ kind: 'fix', text });
      if (stripe === 'ok') stripe = 'amber';
      canGetNewer = rel.os === 11 && isNewest && x64;
    }
  }
  // Older means its support ends sooner than the newest release's (build numbers are
  // not in release order: 26H1 is 28000, 26H2 is 26300).
  const newestRel = newest ? releaseFor(newest.build, ms) : null;
  const older = rel.os === 11 && newestRel && !isNewest && !rel.newDevicesOnly && (ended || !!(rel.end && newestRel.end && rel.end < newestRel.end));
  if (older) tags.push({ kind: 'ghost', text: "No longer on Microsoft's download page" });
  if (rel.final) tags.push({ kind: 'ghost', text: 'Final version: nothing newer to get' });

  // Gotchas
  if (ended) {
    gotchas.push({ key: 'Support', mark: { kind: 'bad', text: 'No security updates' }, text: rel.os === 10
      ? 'unless the customer pays for Extended Security Updates. Tell them before you install it.'
      : 'for Home and Pro on this version. Use a newer release unless there is a reason not to.' });
  }
  if (rel.os === 11) {
    const bench = arr(entry.bench).slice(-1)[0] || null;
    const ventoy = ctx && ctx.ventoy && ctx.ventoy.detected ? ' Ventoy also sets the same switch by default before setup starts.' : '';
    let g;
    if (bench && bench.result === 'works') g = { mark: { kind: 'ok', text: 'Works offline.' }, text: 'Unplug the network, press Shift+F10 and type `OOBE\\BYPASSNRO`.' };
    else if (bench && bench.result === 'fails') g = { mark: { kind: 'bad', text: "Doesn't work on this build." }, text: '`OOBE\\BYPASSNRO` failed when it was tested. On Pro, try "Domain join instead"; otherwise sign in with a Microsoft account and switch to a local account afterwards.' };
    else if (sum.bypassNroFile === true) g = { mark: { kind: 'warn', text: 'Check first.' }, text: 'The `OOBE\\BYPASSNRO` script is in this ISO, but Microsoft has been closing this route, so it may not work. Unplug the network, press Shift+F10 and type it.' + ventoy };
    else if (sum.bypassNroFile === false) g = { mark: { kind: 'warn', text: 'Check first.' }, text: 'The `OOBE\\BYPASSNRO` script is not in this ISO, so typing it will fail.' + (ventoy || ' On Pro, try "Domain join instead".') };
    else g = { mark: { kind: 'warn', text: 'Check first.' }, text: "TM Toolset couldn't look inside this ISO for the `OOBE\\BYPASSNRO` script. Microsoft has been closing this route, so test it before you rely on it." + ventoy };
    g.key = 'Local account';
    g.bench = bench ? { result: bench.result, text: 'Tested ' + dayMonthYear(bench.date) + (bench.edition ? ' · ' + bench.edition : '') } : { result: null, text: 'Not bench-tested' };
    g.canBench = true;
    gotchas.push(g);
    if (!bench && stripe === 'ok') stripe = 'amber';
    gotchas.push({ key: 'Hardware', text: sum.build >= 26100
      ? "Needs TPM 2.0, Secure Boot and a CPU with SSE4.2 (roughly 2009 on). Older CPUs won't start it at all, and there's no workaround."
      : 'Needs TPM 2.0, Secure Boot and a CPU on the Windows 11 supported list.' });
    if (sum.lang && sum.lang !== 'en-GB') gotchas.push({ key: 'Language', mark: { kind: 'warn', text: (LANG_NAMES[sum.lang] || sum.lang) + ', not UK English.' }, text: 'Setup will default to that language, keyboard and region. For UK customers get the English International ISO instead.' });
    if (sum.build >= 26100) gotchas.push({ key: 'Encryption', text: 'Device encryption (BitLocker) turns on by itself when the customer signs in with a Microsoft account. Make sure they know where the recovery key is.' });
  } else {
    gotchas.push({ key: 'Local account', mark: { kind: 'ok', text: 'No problem.' }, text: 'Unplug the network and setup offers an offline account.' });
  }
  return Object.assign(base, { title, meta, stripe, tags, gotchas, canGetNewer, os: rel.os, version: rel.version, build: sum.build + '.' + sum.ubr });
}

// What the "Get the latest Windows 11" card says.
function latestCard(ms) {
  const n = newestWin11(ms);
  if (!n) return { known: false, url: DOWNLOAD_PAGE.win11 };
  return { known: true, version: n.version, build: n.build + '.' + n.latestUbr, latestDate: n.latestDate, url: DOWNLOAD_PAGE.win11, checkedAt: ms.fetchedAt || null };
}

// ---------- Manifest (bootdrive.json next to the ISOs) ----------

const isoDir = (bootDir) => path.join(bootDir, 'Windows');
const manifestPath = (bootDir) => path.join(bootDir, 'bootdrive.json');
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._() -]{0,120}\.iso$/i;

async function readManifest(bootDir) {
  try {
    const j = JSON.parse(await fsp.readFile(manifestPath(bootDir), 'utf8'));
    if (j && typeof j === 'object' && j.items && typeof j.items === 'object') return j;
  } catch { /* none yet, or unreadable: start again */ }
  return { version: 1, items: {} };
}

async function writeManifest(bootDir, m) {
  await fsp.mkdir(bootDir, { recursive: true });
  const tmp = manifestPath(bootDir) + '.' + process.pid + '.' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(m, null, 2));
  await fsp.rename(tmp, manifestPath(bootDir));
}

// The ISOs actually in the folder, joined to what the manifest remembers about them.
// A file whose size has changed since it was checked is treated as not checked.
async function listEntries(bootDir) {
  const m = await readManifest(bootDir);
  let names = [];
  try { names = (await fsp.readdir(isoDir(bootDir))).filter((n) => /\.iso$/i.test(n)); } catch { names = []; }
  const out = [];
  for (const name of names.sort()) {
    let st; try { st = await fsp.stat(path.join(isoDir(bootDir), name)); } catch { continue; }
    if (!st.isFile()) continue;
    const rec = m.items[name];
    if (rec && rec.size === st.size) out.push(Object.assign({}, rec, { file: name, size: st.size }));
    else out.push({ file: name, size: st.size, added: st.mtime.toISOString() });
  }
  return out;
}

// ---------- Copy with a checksum, progress and cancel ----------

// The app's own suffix for a copy in progress. Not ".part": browsers use that for
// unfinished downloads, and those must never be tidied away.
const PART = '.tmcopy';

// Reads `src` once: hashes it and, when `dest` is given, writes it to dest + '.tmcopy'
// and renames at the end. `state.cancelled` stops it and removes the part file.
async function hashAndCopy(src, dest, state, onProgress) {
  const total = (await fsp.stat(src)).size;
  const hash = crypto.createHash('sha256');
  const part = dest ? dest + PART : null;
  if (part) await fsp.mkdir(path.dirname(dest), { recursive: true });
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  let rd = null; let wr = null;
  let done = 0; let last = 0; let failed = true;
  try {
    rd = await fsp.open(src, 'r');
    if (part) wr = await fsp.open(part, 'w');
    for (;;) {
      if (state && state.cancelled) throw new Error('Cancelled.');
      const { bytesRead } = await rd.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      hash.update(chunk);
      if (wr) await wr.write(chunk, 0, bytesRead, null);
      done += bytesRead;
      if (onProgress && Date.now() - last > 250) { last = Date.now(); onProgress(done, total); }
    }
    if (wr) await wr.sync();
    failed = false;
  } finally {
    if (rd) await rd.close().catch(() => {});
    if (wr) await wr.close().catch(() => {});
    if (failed && part) await fsp.rm(part, { force: true }).catch(() => {});
  }
  if (part) await fsp.rename(part, dest);
  if (onProgress) onProgress(total, total);
  return { sha256: hash.digest('hex'), size: total };
}

// Part files left behind when a copy was cut short (app closed, stick pulled). Only
// call this while no copy is running.
async function cleanParts(bootDir) {
  let names = [];
  try { names = await fsp.readdir(isoDir(bootDir)); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    if (!/\.iso\.tmcopy$/i.test(name)) continue;
    try { await fsp.rm(path.join(isoDir(bootDir), name), { force: true }); n++; } catch { /* still in use: leave it */ }
  }
  return n;
}

// Is this folder acceptable as a library folder? Not a whole drive, and nothing
// inside Windows' own folders.
function libraryDirProblem(dir) {
  const given = String(dir || '');
  // A plain drive-letter path only: no network paths, no \\?\ forms, no relative paths.
  if (!/^[A-Za-z]:\\/.test(given)) return 'Choose a folder on one of this PC\'s drives.';
  if (given.split(/[\\/]/).some((seg) => /[. ]$/.test(seg))) return 'Choose a folder whose name does not end in a dot or a space.';
  let p = path.resolve(given);
  // Expand short (8.3) names and links on the part of the path that already exists.
  try {
    let head = p; const tail = [];
    while (!fs.existsSync(head) && path.dirname(head) !== head) { tail.unshift(path.basename(head)); head = path.dirname(head); }
    p = path.join(fs.realpathSync.native(head), ...tail);
  } catch { /* compare the path as given */ }
  if (!/^[A-Za-z]:\\/.test(p)) return 'Choose a folder on one of this PC\'s drives.';
  if (path.parse(p).root.toLowerCase() === p.toLowerCase()) return 'Choose a folder, not a whole drive.';
  const low = p.toLowerCase() + path.sep;
  const banned = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData].filter(Boolean)
    .concat(path.parse(p).root + 'Windows');
  if (banned.some((b) => low.startsWith(path.resolve(b).toLowerCase() + path.sep))) return "Choose a folder outside Windows' own folders.";
  return null;
}

// `checked` is only true when the list for this ISO's own Windows version was loaded.
function matchChecksum(sha256, ms, os) {
  const lists = (ms && ms.hashes) || {};
  const have = arr(lists[os === 10 ? 'win10' : 'win11']).length > 0;
  for (const k of Object.keys(lists)) {
    const hit = arr(lists[k]).find((h) => h.sha256 === String(sha256).toLowerCase());
    if (hit) return { checked: true, match: true, label: hit.label, list: k };
  }
  return { checked: have, match: false };
}

// ISOs in the Downloads folder that have finished downloading (no browser part file
// beside them) and aren't already in the library by name and size.
async function findDownloads(downloadsDir, known) {
  const out = [];
  let names = [];
  try { names = await fsp.readdir(downloadsDir); } catch { return out; }
  const lower = new Set(names.map((n) => n.toLowerCase()));
  for (const n of names) {
    if (!/\.iso$/i.test(n)) continue;
    if (lower.has(n.toLowerCase() + '.part') || lower.has(n.toLowerCase() + '.crdownload')) continue;
    let st; try { st = await fsp.stat(path.join(downloadsDir, n)); } catch { continue; }
    if (!st.isFile() || st.size < 600 * 1024 * 1024) continue;
    if (arr(known).some((k) => k.srcSize === st.size || k.size === st.size)) continue;
    out.push({ path: path.join(downloadsDir, n), name: n, size: st.size, sizeGB: Math.round((st.size / 1073741824) * 10) / 10, modified: st.mtime.toISOString() });
  }
  out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
  return out;
}

module.exports = {
  DOWNLOAD_PAGE, SAFE_FILE, parseReleaseInfo, parseHashTable, loadMicrosoft, releaseFor, newestWin11, summarise, isoFileName,
  describe, latestCard, isoDir, manifestPath, readManifest, writeManifest, listEntries, hashAndCopy, matchChecksum, findDownloads, cleanParts, libraryDirProblem,
};
