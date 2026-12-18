'use strict';
// TM Rescue builder: the logic behind the "TM Rescue" card on the Boot drive tab.
// No Electron in here; builder-ipc.js wires it to main's helpers, and the tests
// drive it with stubs.
//
// What it does (research: PEBakery cannot be told to build, so this is "one click"):
//   1. download   PhoenixPE at ONE pinned version from its GitHub release
//   2. verify     ... and keep it only when its SHA-256 matches (fail closed)
//   3. unpack     with Windows' own tar.exe first, then 7-Zip 23 or newer
//   4. source     copy the Windows files out of a library ISO (mounted read-only,
//                 always dismounted afterwards)
//   5. settings   apply the PhoenixPE settings the owner's hand build PROVED.
//                 They live in phoenixpe-profile.json; while it says
//                 "proven": false this step does not exist and nothing can be
//                 prepared (the card says why).
//   6. extras     our own files: TM-Menu.cmd, TM-Startup.cmd and the storage
//                 drivers, staged in the build folder (where PhoenixPE takes them
//                 from is in the profile too)
//   7. build      start PEBakeryLauncher.exe and ask for the one Build click,
//                 then watch for the ISO(s)
//   8. isos       the ISO(s) finished: no longer growing
//   9. library    hash them and copy them into the library's Rescue folder
//
// Guardrails (plan doc): nothing of Windows and nobody's tools are ever shipped or
// downloaded here; tool slots are only checked for. Licence keys are never read.
// Only the build folder and the library's Rescue folder are written to.

const fsp = require('node:fs/promises');
const path = require('node:path');

// ---------------------------------------------------------------------------
// The pinned PhoenixPE. Moving to a newer one is a TM Toolset update, never
// automatic: the .7z of this release was re-uploaded once already (research).
const PHOENIX = Object.freeze({
  version: '2026.10.25',
  file: 'PhoenixPE-2026.10.25-x64.7z',
  url: 'https://github.com/PhoenixPE/PhoenixPE/releases/download/2026.10.25/PhoenixPE-2026.10.25-x64.7z',
  sha256: '80586a7f345914ce259aa730cd6d143cca24d7ae5c5703ea29ba79613a4d30ce',
  size: 272808510,
});

const BUILD_DIR_NAME = 'TM-Rescue-Build';
const NEED_BYTES = 25 * 1073741824;      // "about 25 GB"
const MIN_7Z = 23;                       // PhoenixPE's release notes: 7-Zip 23.00 or newer
const GB = 1073741824;
const gb = (n) => (n >= 100 * GB ? Math.round(n / GB) : Math.round((n / GB) * 10) / 10) + ' GB';

// ---------------------------------------------------------------------------
// The profile (phoenixpe-profile.json)

const LOG_EXT = /\.(log|txt|html?)$/i;
const SAFE_REL = /^[A-Za-z0-9 ._()+-]+(\\[A-Za-z0-9 ._()+-]+)*$/;
// A relative path inside the PhoenixPE folder: no drive, no root, no "..".
function safeRel(rel) {
  const s = String(rel || '');
  if (!s || s.length > 200 || !SAFE_REL.test(s)) return null;
  const parts = s.split('\\');
  if (parts.some((p) => p === '.' || p === '..' || /[. ]$/.test(p))) return null;
  return parts;
}

function validSetting(x) {
  if (!x || typeof x !== 'object') return false;
  if (!safeRel(x.file) || typeof x.section !== 'string' || !/^[A-Za-z0-9 _.-]{1,60}$/.test(x.section)) return false;
  if (typeof x.key !== 'string' || !/^[A-Za-z0-9 _%.-]{1,80}$/.test(x.key)) return false;
  if (typeof x.value !== 'string' || x.value.length > 400 || /[\r\n]/.test(x.value)) return false;
  if (x.kind === 'ini') return true;
  if (x.kind === 'iface') return Number.isInteger(x.field) && x.field >= 1 && x.field <= 40;
  return false;
}

// { ready, why, ...the profile } . ready only when proven AND complete.
function readProfile(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {
    proven: p.proven === true,
    phoenixpe: typeof p.phoenixpe === 'string' ? p.phoenixpe : '',
    settings: Array.isArray(p.settings) ? p.settings : [],
    variants: p.variants && typeof p.variants === 'object' ? p.variants : {},
    hook: p.hook && typeof p.hook === 'object' ? p.hook : null,
    extrasDest: typeof p.extrasDest === 'string' ? p.extrasDest : null,
    output: p.output && typeof p.output === 'object' ? p.output : null,
    log: typeof p.log === 'string' ? p.log : null,
    logScripts: typeof p.logScripts === 'string' ? p.logScripts : null,
    logFail: typeof p.logFail === 'string' ? p.logFail : null,
    // Optional: a line PEBakery writes once the ISO is finished. Without it the build
    // step waits for PEBakery to be closed before it takes the ISO.
    logDone: typeof p.logDone === 'string' ? p.logDone : null,
    ready: false, why: '',
  };
  const bad = (why) => Object.assign(out, { ready: false, why });
  if (!out.proven) return bad('waiting');
  if (out.phoenixpe !== PHOENIX.version) return bad('The saved build settings are for PhoenixPE ' + (out.phoenixpe || '(none)') + ', not ' + PHOENIX.version + '. They need checking with a hand build first.');
  const all = out.settings.concat(...['2023', '2011'].map((v) => (Array.isArray(out.variants[v]) ? out.variants[v] : [])));
  if (!all.every(validSetting)) return bad('One of the saved build settings is not in the expected form, so nothing was changed.');
  if (!out.output || !safeRel(out.output.dir) || typeof out.output.pattern !== 'string' || !/^[A-Za-z0-9_.*?-]{1,80}\.iso$/i.test(out.output.pattern)) return bad('The saved build settings do not say where PhoenixPE puts the ISO.');
  // The log is opened with Windows' default program from an elevated process, so only
  // a log or text file is ever accepted (never a .cmd or .exe).
  if (out.log && (!safeRel(out.log) || !LOG_EXT.test(out.log))) return bad('The saved build settings name the build log in an unexpected place.');
  if (out.extrasDest && !safeRel(out.extrasDest)) return bad('The saved build settings name an unexpected place for the start-up files.');
  if (out.hook && !(safeRel(out.hook.dest) && /^(TM-Startup\.cmd|TM-Menu\.cmd)$/.test(String(out.hook.from || '')))) return bad('The saved start-up setting is not in the expected form.');
  for (const k of ['logScripts', 'logFail', 'logDone']) {
    if (out[k]) { try { new RegExp(out[k]); } catch { return bad('A saved build-log pattern is not valid.'); } }
  }
  out.ready = true;
  return out;
}

// ---------------------------------------------------------------------------
// Editing PhoenixPE's text files (INI style). Research: "[Main]" has Selected=;
// "[Interface]" lines keep the value in the 1st field (lists, folders) or the 8th
// (tick-boxes, text boxes). Fields are comma-separated; quoted fields may hold commas.

function splitFields(s) {
  const out = []; let cur = ''; let q = false;
  for (const ch of String(s)) {
    if (ch === '"') { q = !q; cur += ch; continue; }
    if (ch === ',' && !q) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

// Set key=value in [section]; adds the key (or the section) when missing.
// For kind 'iface', only field n (1-based) of the existing value is replaced, and
// a missing key is an error (the control must already exist).
function applySetting(text, s, tokens) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/);
  const val = String(s.value).replace(/\{(SourceDir|BuildDir|Variant)\}/g, (m, k) => (tokens && typeof tokens[k] === 'string' ? tokens[k] : m));
  let inSec = false; let secAt = -1; let lastInSec = -1;
  for (let i = 0; i < lines.length; i++) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(lines[i]);
    if (h) { inSec = h[1].trim().toLowerCase() === s.section.toLowerCase(); if (inSec) { secAt = i; lastInSec = i; } continue; }
    if (!inSec) continue;
    if (lines[i].trim()) lastInSec = i;
    const eq = lines[i].indexOf('=');
    if (eq < 0 || lines[i].slice(0, eq).trim().toLowerCase() !== s.key.toLowerCase()) continue;
    if (s.kind === 'iface') {
      const f = splitFields(lines[i].slice(eq + 1));
      if (f.length < s.field) throw new Error('The setting ' + s.key + ' has fewer fields than expected.');
      f[s.field - 1] = val;
      lines[i] = lines[i].slice(0, eq + 1) + f.join(',');
    } else lines[i] = lines[i].slice(0, eq + 1) + val;
    return lines.join(eol);
  }
  if (s.kind === 'iface') throw new Error('The setting ' + s.key + ' was not found in ' + s.file + '.');
  if (secAt < 0) { if (lines.length && lines[lines.length - 1] !== '') lines.push(''); lines.push('[' + s.section + ']', s.key + '=' + val); }
  else lines.splice(lastInSec + 1, 0, s.key + '=' + val);
  return lines.join(eol);
}

// ---------------------------------------------------------------------------
// Readiness (frame 1a)

// "7-Zip 24.08 (x64) : Copyright" -> { major: 24, minor: 8, text: '24.08' }
function parse7zVersion(text) {
  const m = /7-Zip(?:\s*\([a-z]\))?\s+(\d+)\.(\d+)/i.exec(String(text || ''));
  return m ? { major: parseInt(m[1], 10), minor: parseInt(m[2], 10), text: m[1] + '.' + m[2] } : null;
}

// Which unpackers to try, in order: Windows' own tar first (whether it can open
// this archive is not proven yet), then 7-Zip 23 or newer.
function unpackers(found) {
  const f = found || {};
  const out = [];
  if (f.tar) out.push('tar');
  if (f.sevenZip && f.sevenZip.version && f.sevenZip.version.major >= MIN_7Z) out.push('7z');
  return out;
}

// Where the build folder goes: C:\TM-Rescue-Build when C: has room, else the
// library's own drive (a PC library only, never a stick), else C: (not enough).
function pickBuildDir(o) {
  // null (couldn't be read) stays unknown: Number(null) would be 0 GB free.
  const cFree = o && o.cFree != null ? Number(o.cFree) : NaN;
  const need = NEED_BYTES;
  const c = { dir: 'C:\\' + BUILD_DIR_NAME, drive: 'C', freeBytes: Number.isFinite(cFree) ? cFree : null, enough: cFree >= need };
  if (c.enough) return c;
  const lib = o && o.lib;
  if (lib && lib.mode === 'pc' && /^[A-Za-z]$/.test(lib.drive || '') && lib.drive.toUpperCase() !== 'C' && Number(lib.freeBytes) >= need) {
    return { dir: lib.drive.toUpperCase() + ':\\' + BUILD_DIR_NAME, drive: lib.drive.toUpperCase(), freeBytes: Number(lib.freeBytes), enough: true, fromC: c.freeBytes };
  }
  return c;
}

// PhoenixPE's source compatibility (research): which Windows 11 ISOs it builds from.
function isoGrade(build) {
  if (build === 26300) return 'recommended';
  if (build === 22631) return 'stable';
  if (build === 26100 || build === 26200) return 'experimental';
  return null;
}

// The library's Windows ISOs that can be built from, recommended first.
// entries: bootdrive.describe() results joined with their info.
function isoChoices(entries) {
  const out = [];
  for (const e of entries || []) {
    if (!e || e.unchecked || e.os !== 11 || typeof e.build !== 'string') continue;
    const m = /^(\d+)\.(\d+)$/.exec(e.build);
    if (!m) continue;
    const build = Number(m[1]);
    const grade = isoGrade(build);
    if (!grade || (e.arch && e.arch !== 'x64')) continue;
    out.push({ file: e.file, title: 'Windows 11 ' + (e.version || '') + ' (' + e.build + ')', version: e.version || '', build: e.build, grade, sizeGB: e.sizeGB, genuine: !!e.genuine });
  }
  const rank = { recommended: 0, stable: 1, experimental: 2 };
  out.sort((a, b) => rank[a.grade] - rank[b.grade] || (a.build < b.build ? 1 : -1));
  // The exact recommended build (26300.9457) before any other 26H2.
  out.sort((a, b) => (b.build === '26300.9457') - (a.build === '26300.9457'));
  return out;
}

const STICK_LIBRARY = "TM Toolset is running from a USB stick, so its installer library is on the stick, and every build kept there would show in the stick's boot menu. Build TM Rescue with TM Toolset running from this PC instead.";

const CERTS = Object.freeze({ both: ['2011', '2023'], 2023: ['2023'], 2011: ['2011'] });
const certVariants = (cert) => (CERTS[String(cert)] || CERTS.both).slice();
const certWords = (cert) => ({ both: 'both certificates', 2023: 'the 2023 certificate', 2011: 'the 2011 certificate' }[String(cert)] || 'both certificates');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMonth = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.getDate() + ' ' + MONTHS[d.getMonth()]; };

// Everything frame 1a shows, as rows. No paths except the fixed build folder name.
// i: { isos, iso (file), cert, phoenixCached, found: { tar, sevenZip }, internet,
//      space (pickBuildDir), hyperv, slots: { stick, list }, groups, profile }
function readiness(i) {
  const rows = []; const blockers = [];
  const row = (id, name, text, small, pill, extra) => { const r = Object.assign({ id, name, text, small: small || '', pill: pill || null }, extra || {}); rows.push(r); return r; };
  const choices = i.isos || [];
  const iso = choices.find((c) => c.file === i.iso) || choices[0] || null;
  if (!iso) {
    row('windows', 'Windows', 'No Windows 11 ISO it can build from', 'Add Windows 11 26H2 (26300.9457), English International, straight from Microsoft: Get the latest Windows 11 is further down this tab.', { kind: 'bad', text: 'Missing' }, { goGet: true });
    blockers.push('Add a Windows 11 ISO to the library first.');
  } else {
    const small = 'From the installer library · ' + (iso.sizeGB != null ? iso.sizeGB + ' GB' : 'size not known') + (iso.genuine ? " · matches Microsoft's checksum." : '.')
      + (iso.grade === 'experimental' ? ' PhoenixPE calls this build experimental; 26H2 (26300.9457) is the one it recommends.' : '');
    row('windows', 'Windows', iso.title, small, iso.grade === 'experimental' ? { kind: 'warn', text: 'Experimental' } : { kind: 'ok', text: 'Ready' }, { canChange: choices.length > 1, choices: choices.map((c) => ({ file: c.file, title: c.title + (c.grade === 'recommended' && c.build === '26300.9457' ? ' (recommended)' : c.grade === 'experimental' ? ' (experimental)' : '') })), chosen: iso.file });
  }
  row('phoenixpe', 'PhoenixPE', 'Version ' + PHOENIX.version,
    i.phoenixCached ? "The free builder that turns the ISO into TM Rescue. Downloaded from its maker's release page and checked against its fingerprint."
      : "The free builder that turns the ISO into TM Rescue. It is downloaded (260 MB) from its maker's release page when you press Prepare, and only used if it matches its fingerprint.",
    i.phoenixCached ? { kind: 'ok', text: 'Checked' } : { kind: 'flat', text: 'To download' });
  const f = i.found || {};
  const z = f.sevenZip && f.sevenZip.version;
  const use = unpackers(f);
  if (z && z.major >= MIN_7Z) {
    row('unpack', '7-Zip', '7-Zip ' + z.text + ' on this PC', "Needed to unpack PhoenixPE (version 23 or newer)." + (f.tar ? " Windows' own tar is tried first." : '') + " TM Toolset doesn't supply it.", { kind: 'ok', text: 'Found' });
  } else if (f.tar) {
    row('unpack', 'Unpacking', "Windows' own tar" + (z ? ' (7-Zip ' + z.text + ' is too old)' : ''), "It hasn't been proven to unpack PhoenixPE yet. If it can't, install 7-Zip 23 or newer from 7-zip.org and press Try again.", { kind: 'warn', text: 'Untested' }, { url: 'https://www.7-zip.org/' });
  } else {
    row('unpack', '7-Zip', z ? '7-Zip ' + z.text + ' is too old' : 'Not found on this PC', "Needed to unpack PhoenixPE (version 23 or newer). TM Toolset doesn't supply it: install it from 7-zip.org if it's missing.", { kind: 'bad', text: 'Missing' }, { url: 'https://www.7-zip.org/' });
    blockers.push('Install 7-Zip 23 or newer from 7-zip.org.');
  }
  const firstBuild = !(i.groups && i.groups.length);
  if (i.internet) row('internet', 'Internet', 'Connected', 'The first build needs it, to download PhoenixPE and the files it fetches while it builds.', { kind: 'ok', text: 'OK' });
  else {
    row('internet', 'Internet', 'Not connected', firstBuild || !i.phoenixCached ? 'The first build needs it, to download PhoenixPE and the files it fetches while it builds. Connect this PC, then press Check again.' : 'Later builds can work offline, from what the first build downloaded.', { kind: firstBuild || !i.phoenixCached ? 'bad' : 'warn', text: 'Offline' });
    if (firstBuild || !i.phoenixCached) blockers.push('Connect this PC to the internet.');
  }
  const sp = i.space || {};
  if (sp.freeBytes == null) {
    row('space', 'Space', 'About 25 GB needed', "The free space on C: couldn't be read.", { kind: 'warn', text: 'Not known' });
  } else {
    const small = (sp.fromC != null ? 'C: has only ' + gb(sp.fromC) + ' free, so the build folder is ' + sp.dir + ', on the library\'s drive. ' : 'The build folder is ' + sp.dir + '. ')
      + 'It can be emptied after each build, but then the next build downloads everything again.';
    row('space', 'Space', 'About 25 GB needed · ' + gb(sp.freeBytes) + ' free on ' + sp.drive + ':', sp.enough ? small : 'Free up some space on C: (or keep the installer library on a drive with 25 GB free), then press Check again.', sp.enough ? { kind: 'ok', text: 'Enough' } : { kind: 'bad', text: 'Too little' });
    if (!sp.enough) blockers.push('Free up about ' + gb(Math.max(0, NEED_BYTES - sp.freeBytes)) + ' on C:.');
  }
  const hv = i.hyperv;
  row('hyperv', 'Hyper-V', hv === 'on' ? 'On' : hv === 'off' || hv === 'absent' ? 'Off' : 'Not known',
    hv === 'on' ? 'For testing a build in a virtual PC. TM Toolset only looks: it never turns Hyper-V on or off.'
      : 'Only needed for testing a build in a virtual PC. To turn it on: Windows Features, tick Hyper-V, then restart. It needs Windows 11 Pro.',
    hv === 'on' ? { kind: 'ok', text: 'On' } : hv === 'off' || hv === 'absent' ? { kind: 'warn', text: 'Off' } : { kind: 'flat', text: 'Not known' });
  row('cert', 'Certificate', '', 'Both makes two ISOs: 2023 for newer PCs, 2011 for older PCs that won\'t start a 2023 stick.', null, { cert: CERTS[String(i.cert)] ? String(i.cert) : 'both' });

  // Tool slots
  const sl = i.slots || {};
  const list = Array.isArray(sl.list) ? sl.list : [];
  const st = sl.stick;
  const foundN = list.filter((s) => s.found).length;
  const slots = {
    head: st ? foundN + ' of ' + list.length + ' found on ' + (st.label ? st.label + ' (' + st.letter + ':)' : st.letter + ':') : 'No TM stick found',
    headKind: st && foundN === list.length ? 'ok' : 'warn',
    where: st ? (st.label ? st.label + ', ' + st.letter + ':' : st.letter + ':') : null,
    list: list.map((s) => ({ id: s.id, slot: s.slot, product: s.product, url: s.url, state: !st ? 'unknown' : s.found ? 'found' : s.wrongType ? 'wrong' : 'missing' })),
  };

  // In stick mode the library is the stick's TM-Boot folder, which Ventoy searches:
  // every build kept there would show in the stick's boot menu as a raw entry.
  if (i.libraryOnStick) blockers.push(STICK_LIBRARY);

  const p = i.profile || { ready: false, why: 'waiting' };
  let state;
  const last = (i.groups || [])[0];
  const lastText = last ? ' The last build was ' + last.name + ', made on ' + dayMonth(last.made) + '.' : '';
  if (blockers.length) state = { bold: 'Not ready yet.', text: ' ' + blockers.join(' ') + lastText };
  else if (!p.ready) state = { bold: 'Checks passed.', text: ' Everything it needs is here. Preparing turns on after the first hand build (see below).' + lastText };
  else state = { bold: 'Ready to prepare.', text: ' Everything it needs is here.' + lastText };
  return {
    rows, slots, state, blockers, canPrepare: !blockers.length && !!p.ready && !!iso,
    profile: { ready: !!p.ready, waiting: p.why === 'waiting', why: p.why === 'waiting' ? '' : p.why },
    iso: iso ? iso.file : null,
  };
}

// ---------------------------------------------------------------------------
// The pipeline

const STEP_LABELS = Object.freeze({
  download: 'Download PhoenixPE',
  verify: 'Check its fingerprint',
  unpack: 'Unpack',
  source: 'Copy Windows files from the ISO',
  settings: 'Apply the build settings',
  extras: 'Add start-up script, menu and drivers',
  build: 'Press Build in PEBakery',
});

// The steps for this run, in order. No settings step unless the profile is proven.
function planSteps(profile, variants) {
  const v = variants && variants.length ? variants : ['2011', '2023'];
  const ids = ['download', 'verify', 'unpack', 'source'];
  if (profile && profile.ready) ids.push('settings');
  ids.push('extras', 'build', 'isos', 'library');
  return ids.map((id) => ({
    id,
    label: id === 'isos' ? (v.length > 1 ? 'Make the two ISOs (' + v.slice().sort().reverse().join(' and ') + ')' : 'Make the ISO (' + v[0] + ')')
      : id === 'library' ? (v.length > 1 ? 'Check the ISOs and add them to the library' : 'Check the ISO and add it to the library')
        : STEP_LABELS[id],
  }));
}

// A path from an archive listing that would land outside the folder (zip-slip).
function unsafeEntry(name) {
  const n = String(name || '').replace(/\//g, '\\');
  if (!n) return false;
  if (/^[A-Za-z]:/.test(n) || n.startsWith('\\')) return true;
  return n.split('\\').some((p) => p === '..');
}

// The entry paths in 7-Zip's technical listing (7z l -slt <archive>). Its form:
//   7-Zip 23.01 (x64) : Copyright ...           banner
//   Listing archive: C:\...\PhoenixPE-....7z
//   --                                          the archive's own properties:
//   Path = C:\...\PhoenixPE-....7z              the archive itself, NOT an entry
//   Type = 7z
//   Physical Size = ...
//   ----------                                  then one block per entry,
//   Path = PhoenixPE-2026.10.25                 blank-line separated
//   Folder = +
//   ...
// Only the blocks after the line of dashes are entries. -ba is not used (it drops the
// header and the dashes, so the two parts could not be told apart for certain).
// null when the listing is not in that form, and the caller then refuses to unpack:
// no "--" header, no line of dashes or a second one, a header that is not a 7z
// archive, a line in an entry that is not "Key = value", or an entry block without
// exactly one Path line (a file name with a line break in it could fake one).
function sltNames(out) {
  const lines = String(out == null ? '' : out).split(/\r?\n/);
  const sep = lines.findIndex((l) => /^-{10,}\s*$/.test(l));
  if (sep < 0) return null;
  const head = lines.slice(0, sep);
  const props = head.findIndex((l) => /^--\s*$/.test(l));
  if (props < 0) return null;
  const type = head.slice(props + 1).find((l) => /^Type = /.test(l));
  if (!type || type.slice(7).trim().toLowerCase() !== '7z') return null;
  const names = [];
  let cur = null;
  for (const l of lines.slice(sep + 1).concat([''])) {
    if (/^-{2,}\s*$/.test(l)) return null;
    if (!l.trim()) {
      if (cur) { if (cur.n !== 1) return null; names.push(cur.path); cur = null; }
      continue;
    }
    if (!cur) cur = { n: 0, path: '' };
    const m = /^([A-Za-z][A-Za-z0-9 ._()/-]*?) =(?: (.*))?$/.exec(l);
    if (!m) return null;
    if (m[1] === 'Path') { cur.n++; cur.path = m[2] || ''; }
  }
  return names;
}

// The folder holding PEBakeryLauncher.exe: the unpacked folder itself or one
// folder down. Links are never followed.
async function findBase(dir, fs) {
  const F = fs || fsp;
  const has = async (d) => { try { const st = await F.lstat(path.join(d, 'PEBakeryLauncher.exe')); return st.isFile() && !st.isSymbolicLink(); } catch { return false; } };
  if (await has(dir)) return dir;
  let ents = [];
  try { ents = await F.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of ents) {
    if (!e.isDirectory() || (e.isSymbolicLink && e.isSymbolicLink())) continue;
    if (await has(path.join(dir, e.name))) return path.join(dir, e.name);
  }
  return null;
}

// What to spawn for the one click. Research: PEBakeryLauncher passes --baseDir on
// to PEBakery, which has no other switch (no build, no headless, no log).
function launchArgs(base) { return ['--baseDir', base]; }

// One look at the output folder. prev: { name, size, same } from the last look.
// An ISO counts once it is new since `since`, at least 100 MB, and the same size
// for `polls` looks in a row.
function isoWatch(prev, files, since, polls) {
  const want = (files || []).filter((f) => f && f.mtimeMs >= since - 2000).sort((a, b) => b.mtimeMs - a.mtimeMs)[0] || null;
  if (!want) return { name: null, size: 0, same: 0, appeared: false, done: false };
  const same = prev && prev.name === want.name && prev.size === want.size ? prev.same + 1 : 0;
  return { name: want.name, size: want.size, same, appeared: true, done: want.size >= 100 * 1048576 && same >= (polls || 3) };
}

// The live line while PEBakery runs: from the log when the profile says how to read it.
function logProgress(text, profile) {
  const out = { done: null, total: null, failed: null, finished: false };
  const t = String(text || '');
  if (profile && profile.logScripts) {
    const re = new RegExp(profile.logScripts, 'g');
    let m; let last = null;
    while ((m = re.exec(t))) { last = m; if (!m[0]) re.lastIndex++; }
    if (last && last[1] && last[2]) { out.done = parseInt(last[1], 10); out.total = parseInt(last[2], 10); }
  }
  if (profile && profile.logFail) {
    const m = new RegExp(profile.logFail).exec(t);
    if (m) out.failed = String(m[1] || m[0]).replace(/[^\x20-\x7E]/g, '').trim().slice(0, 80);
  }
  if (profile && profile.logDone) out.finished = new RegExp(profile.logDone).test(t);
  return out;
}

// The lines that find the TM stick and set STICK (e.g. "E:"), and RULE (which rule
// picked it, written to X:\TM-Startup.log, TM Rescue's own RAM drive, never the stick).
// A file planted on a customer's drive must not get code run in TM Rescue, so the
// rules go from strongest to weakest and stop at the first drive found:
//   1. the drive Windows PE started from, when it records one: "wpeutil UpdateBootInfo"
//      then HKLM\SYSTEM\CurrentControlSet\Control, value PEBootRamdiskSourceDrive
//      (Microsoft Learn, Wpeutil command-line options), with TM-Tools\.tm-rescue, else
//      with TM-Toolset\TM Toolset.exe on it;
//   2. a drive with the marker AND one of the labels TM sticks get (STICK_LABELS),
//      read from "vol X:". A menu stick starts from part 1 (TMRESCUE-xx) but TM-Tools
//      is on part 2 (TMDATA-xx), so rule 1 does not find it; rule 2 does;
//   3. a labelled drive with TM Toolset on it (an older stick without the marker);
//   4. only when no labelled drive was found: the marker alone, then TM Toolset alone.
// Drives are looked at D: to Z: first and C: last (C: is usually the customer's
// Windows); X: is never looked at. The marker is written by Make when TM Rescue goes
// on a stick, and by the Menu sticks card.
const LETTERS = 'D E F G H I J K L M N O P Q R S T U V W Y Z C';
const BOOT_LETTERS = 'C D E F G H I J K L M N O P Q R S T U V W Y Z';
// TMDATA-23 / TMDATA-11: a menu stick's data part (menustick.labels). TMBOOT: the
// shop's own TM stick. Ventoy: what Ventoy2Disk names a stick the Make screen makes.
const STICK_LABELS = Object.freeze(['TMDATA-23', 'TMDATA-11', 'TMBOOT', 'Ventoy']);
const STARTUP_LOG = 'X:\\TM-Startup.log';
function findStickLines() {
  const MARK = '"%%D:\\TM-Tools\\.tm-rescue"';
  const EXE = '"%%D:\\TM-Toolset\\TM Toolset.exe"';
  const labelled = 'vol %%D: 2>nul | findstr /i /l /e ' + STICK_LABELS.map((l) => '/c:" ' + l + '"').join(' ') + ' >nul';
  const pick = (rule) => '(set "STICK=%%D:" & set "RULE=' + rule + '")';
  return [
    'set "STICK="',
    'set "RULE=none"',
    'set "BOOTDRV="',
    'wpeutil UpdateBootInfo >nul 2>&1',
    'for /f "tokens=2,*" %%A in (\'reg query HKLM\\SYSTEM\\CurrentControlSet\\Control /v PEBootRamdiskSourceDrive 2^>nul ^| find /i "PEBootRamdiskSourceDrive"\') do set "BOOTDRV=%%B"',
    'if defined BOOTDRV set "BOOTDRV=!BOOTDRV:~0,1!"',
    'for %%D in (' + BOOT_LETTERS + ') do if /i "!BOOTDRV!"=="%%D" if not defined STICK if exist ' + MARK + ' ' + pick('boot drive with the marker'),
    'for %%D in (' + BOOT_LETTERS + ') do if /i "!BOOTDRV!"=="%%D" if not defined STICK if exist ' + EXE + ' ' + pick('boot drive with TM Toolset'),
    'for %%D in (' + LETTERS + ') do if not defined STICK if exist ' + MARK + ' (' + labelled + ' && ' + pick('label and marker') + ')',
    'for %%D in (' + LETTERS + ') do if not defined STICK if exist ' + EXE + ' (' + labelled + ' && ' + pick('label and TM Toolset') + ')',
    'for %%D in (' + LETTERS + ') do if not defined STICK if exist ' + MARK + ' ' + pick('marker only, no labelled drive'),
    'for %%D in (' + LETTERS + ') do if not defined STICK if exist ' + EXE + ' ' + pick('TM Toolset only, no labelled drive'),
    '>>"' + STARTUP_LOG + '" echo [%DATE% %TIME%] TM stick: !STICK! / picked by: !RULE! / boot drive: !BOOTDRV!',
  ];
}

// The fallback menu TM Rescue opens when TM Toolset hasn't started within 60 s.
// Plain ASCII, CRLF. It finds the stick (findStickLines) and starts each tool from
// the slot folders; nothing is installed or downloaded.
function menuText(slotList) {
  const list = (slotList || []).slice(0, 20);
  const L = [];
  L.push('@echo off', 'rem TM Rescue fallback menu. Written by TM Toolset; rebuilt with each TM Rescue build.', 'setlocal EnableExtensions EnableDelayedExpansion', 'title TM Rescue menu', '');
  L.push(...findStickLines(), '');
  L.push(':menu', 'cls', 'echo.', 'echo   TM Rescue', 'echo   =========', 'if not defined STICK echo   The TM stick was not found. Plug it in, then press R to look again.', 'echo.');
  list.forEach((s, n) => L.push('echo   ' + String(n + 1).padStart(2, ' ') + '. ' + ascii(s.slot) + ' - ' + ascii(s.product)));
  L.push('echo.', 'echo    T. TM Toolset', 'echo    C. Command prompt', 'echo    R. Look for the stick again', 'echo    B. Restart this PC', 'echo    S. Shut down this PC', 'echo.');
  L.push('set "PICK="', 'set /p "PICK=Type a number or letter, then press Enter: "', 'if not defined PICK goto menu');
  list.forEach((s, n) => L.push('if "!PICK!"=="' + (n + 1) + '" goto slot' + (n + 1)));
  L.push('if /i "!PICK!"=="T" goto toolset', 'if /i "!PICK!"=="C" start "" cmd.exe & goto menu', 'if /i "!PICK!"=="R" goto look', 'if /i "!PICK!"=="B" wpeutil reboot & goto menu', 'if /i "!PICK!"=="S" wpeutil shutdown & goto menu', 'goto menu', '');
  L.push(':look', ...findStickLines(), 'goto menu', '');
  L.push(':toolset', 'if not defined STICK goto nostick', 'if exist "!STICK!\\TM-Toolset\\TM Toolset.exe" (start "" "!STICK!\\TM-Toolset\\TM Toolset.exe") else (echo TM Toolset is not on the stick. & pause)', 'goto menu', '');
  list.forEach((s, n) => {
    L.push(':slot' + (n + 1), 'if not defined STICK goto nostick');
    for (const f of s.folders || []) for (const e of s.exes || []) {
      const rel = ascii(f) + '\\' + ascii(e);
      L.push('if exist "!STICK!\\TM-Tools\\' + rel + '" (start "" /d "!STICK!\\TM-Tools\\' + ascii(f) + '" "!STICK!\\TM-Tools\\' + rel + '" & goto menu)');
    }
    L.push('echo ' + ascii(s.product) + ' is not on this stick. Add it to TM-Tools\\' + ascii((s.folders || [''])[0]) + ' to use it.', 'pause', 'goto menu', '');
  });
  L.push(':nostick', 'echo The TM stick was not found. Plug it in, then press R to look again.', 'pause', 'goto menu', '');
  return L.join('\r\n');
}

// What TM Rescue runs at start-up (where it is hooked in is in the profile).
// Finds the stick (findStickLines), loads extra drivers, starts TM Toolset and opens
// the fallback menu if TM Toolset hasn't started within 60 seconds.
// The root folder of FOR /R is read before delayed expansion, so it must be
// %STICK% (expanded when that line is read, after STICK is set), never !STICK!.
function startupText() {
  return [
    '@echo off',
    'rem TM Rescue start-up. Written by TM Toolset; rebuilt with each TM Rescue build.',
    'setlocal EnableExtensions EnableDelayedExpansion',
    'wpeutil WaitForRemovableStorage >nul 2>&1',
    ...findStickLines(),
    'if not defined STICK goto menu',
    'if exist "%STICK%\\TM-Tools\\Drivers" for /r "%STICK%\\TM-Tools\\Drivers" %%I in (*.inf) do drvload "%%I" >nul 2>&1',
    'if exist "!STICK!\\TM-Toolset\\TM Toolset.exe" start "" "!STICK!\\TM-Toolset\\TM Toolset.exe"',
    'for /l %%N in (1,1,12) do (',
    '  tasklist /fi "imagename eq TM Toolset.exe" 2>nul | find /i "TM Toolset.exe" >nul && goto :eof',
    '  ping -n 6 127.0.0.1 >nul',
    ')',
    ':menu',
    'start "TM Rescue menu" cmd.exe /c "%~dp0TM-Menu.cmd"',
    '',
  ].join('\r\n');
}

function ascii(s) { return String(s || '').replace(/[^\x20-\x7E]/g, '').replace(/["%!&|<>^]/g, '').trim(); }

// ---------------------------------------------------------------------------
// Running it

class StepError extends Error {
  constructor(msg, code) { super(msg); this.code = code || 'ESTEP'; }
}
const cancelled = () => new StepError('Cancelled.', 'ECANCELLED');

// A new job. iso: { path, file, title, build, version, size }; profile: readProfile().
function newJob(o) {
  const variants = certVariants(o.cert);
  return {
    buildDir: o.buildDir, iso: o.iso, cert: o.cert, variants, profile: o.profile, storageDir: o.storageDir || null,
    slots: o.slots || [], steps: planSteps(o.profile, variants).map((s) => Object.assign(s, { state: 'wait', secs: null, note: '' })),
    phase: 'running', startedAt: null, endedAt: null, cancelled: false, error: null, result: null,
    live: null, click: null, child: null, abort: null, pebakery: null, base: null, mounting: false, out: {},
    title: '',
  };
}

const dirs = (job) => ({
  downloads: path.join(job.buildDir, 'Downloads'),
  phoenix: path.join(job.buildDir, 'PhoenixPE'),
  source: path.join(job.buildDir, 'Source'),
  extras: path.join(job.buildDir, 'TM-Extras'),
  out: path.join(job.buildDir, 'Out'),
});

// Refuse a link (or a file) where one of our folders goes.
async function plainDir(p, fs) {
  const st = await fs.lstat(p).catch((e) => { if (e && e.code === 'ENOENT') return null; throw e; });
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) throw new StepError('There is a link or an unexpected file in the build folder where ' + path.basename(p) + ' should be. Delete it, then press Try again.', 'ELINK');
}
async function freshDir(p, fs) {
  await plainDir(p, fs);
  await fs.rm(p, { recursive: true, force: true });
  await fs.mkdir(p, { recursive: true });
}
async function readJson(p, fs) { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } }

// Run one program and wait. deps.spawn is node's spawn (or a stub).
// stdout is kept up to about maxOut characters (8 MB unless given); past that nothing more is
// kept and the result says truncated: true, so a caller that must see every line (an
// archive listing for the zip-slip check) can refuse a listing that was cut short.
const RUN_OUT_MAX = 8 * 1048576;
const LIST_OUT_MAX = 64 * 1048576;
function runProg(job, deps, exe, args, opts) {
  const o = Object.assign({}, opts || {});
  const maxOut = Number.isSafeInteger(o.maxOut) && o.maxOut > 0 ? o.maxOut : RUN_OUT_MAX;
  delete o.maxOut;
  return new Promise((resolve) => {
    let child;
    try { child = deps.spawn(exe, args, Object.assign({ windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false }, o)); }
    catch (e) { resolve({ code: -1, out: '', err: String((e && e.message) || e), truncated: false }); return; }
    job.child = child;
    let out = ''; let err = ''; let truncated = false;
    if (child.stdout) child.stdout.on('data', (d) => { if (truncated) return; const t = String(d); if (out.length + t.length > maxOut) truncated = true; else out += t; });
    if (child.stderr) child.stderr.on('data', (d) => { if (err.length < 65536) err += d; });
    child.on('error', (e) => { job.child = null; resolve({ code: -1, out, err: String((e && e.code) || e), truncated }); });
    child.on('close', (code) => { job.child = null; resolve({ code, out, err, truncated }); });
  });
}

const IMPL = {
  async download(job, deps) {
    const fs = deps.fs; const d = dirs(job);
    await plainDir(job.buildDir, fs);
    await fs.mkdir(d.downloads, { recursive: true });
    await plainDir(d.downloads, fs);
    const dest = path.join(d.downloads, PHOENIX.file);
    job.out.archive = dest;
    // Already here and still matching: nothing to download.
    const have = await fs.lstat(dest).catch(() => null);
    if (have && have.isFile() && !have.isSymbolicLink() && have.size === PHOENIX.size && await deps.sha256File(dest) === PHOENIX.sha256) {
      job.out.cached = true;
      return 'Already downloaded';
    }
    await fs.rm(dest, { force: true });
    const part = dest + '.download';
    await fs.rm(part, { force: true });
    const ac = new AbortController();
    job.abort = () => ac.abort();
    let fh = null; let got = 0;
    try {
      const res = await deps.fetch(PHOENIX.url, { redirect: 'follow', signal: ac.signal, headers: { 'User-Agent': 'TM-Toolset', Accept: 'application/octet-stream' } });
      if (!res || !res.ok || !res.body) throw new StepError("PhoenixPE couldn't be downloaded (the release page answered " + (res ? res.status : 'nothing') + '). Check the internet connection, then press Try again.', 'EDOWNLOAD');
      const total = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0) || PHOENIX.size;
      fh = await fs.open(part, 'w');
      for await (const chunk of res.body) {
        if (job.cancelled) throw cancelled();
        got += chunk.length;
        if (got > PHOENIX.size) throw new StepError('The PhoenixPE download was bigger than expected, so it was thrown away. Try again later.', 'EVERIFY');
        await fh.write(Buffer.from(chunk));
        job.live = { text: 'Downloading PhoenixPE · ' + Math.round(got / 1048576) + ' of ' + Math.round(total / 1048576) + ' MB', done: got, total };
      }
    } catch (e) {
      if (fh) { await fh.close().catch(() => {}); fh = null; }
      await fs.rm(part, { force: true }).catch(() => {});
      if (job.cancelled) throw cancelled();
      if (e instanceof StepError) throw e;
      throw new StepError("PhoenixPE couldn't be downloaded" + (e && e.code ? ' (' + e.code + ')' : '') + '. Check the internet connection, then press Try again.', 'EDOWNLOAD');
    } finally {
      job.abort = null;
      if (fh) await fh.close().catch(() => {});
      job.live = null;
    }
    job.out.part = part;
    return '';
  },

  // Fail closed: the download is only kept when size and SHA-256 both match.
  async verify(job, deps) {
    const fs = deps.fs;
    if (job.out.cached) return 'Matches';
    const part = job.out.part;
    const st = await fs.lstat(part).catch(() => null);
    const hash = st && st.isFile() ? await deps.sha256File(part) : null;
    if (!st || st.size !== PHOENIX.size || hash !== PHOENIX.sha256) {
      await fs.rm(part, { force: true }).catch(() => {});
      throw new StepError('The PhoenixPE download failed its fingerprint check, so it was thrown away and not used. Try again later. If it keeps failing, the release may have changed: TM Toolset needs an update before it can use it.', 'EVERIFY');
    }
    await fs.rename(part, job.out.archive);
    return '';
  },

  async unpack(job, deps) {
    const fs = deps.fs; const d = dirs(job);
    const mark = path.join(d.phoenix, '.tm-unpacked.json');
    const m = await readJson(mark, fs);
    if (m && m.version === PHOENIX.version && m.sha256 === PHOENIX.sha256) {
      const base = await findBase(d.phoenix, fs);
      if (base) { job.base = base; return 'Already unpacked'; }
    }
    const order = unpackers(deps.found);
    if (!order.length) throw new StepError("PhoenixPE can't be unpacked: neither Windows' tar nor 7-Zip 23 or newer is on this PC. Install 7-Zip from 7-zip.org, then press Try again.", 'ENOUNPACK');
    let lastErr = '';
    for (const how of order) {
      if (job.cancelled) throw cancelled();
      await freshDir(d.phoenix, fs);
      const exe = how === 'tar' ? deps.found.tar : deps.found.sevenZip.path;
      // List first: an archive with a path that would land outside the folder is refused.
      const ls = await runProg(job, deps, exe, how === 'tar' ? ['-tf', job.out.archive] : ['l', '-slt', job.out.archive], { maxOut: LIST_OUT_MAX });
      if (job.cancelled) throw cancelled();
      if (ls.code !== 0) { lastErr = how + ' could not read the archive (' + ls.code + ')'; continue; }
      // A listing cut short could end on a whole line and hide entries: never unpacked.
      if (ls.truncated) { lastErr = how + "'s list of the archive was too long to check"; continue; }
      // 7-Zip: only the entries after the header (the header names the archive itself).
      const names = how === 'tar' ? ls.out.split(/\r?\n/).filter(Boolean) : sltNames(ls.out);
      if (!names) { lastErr = how + "'s list of the archive was not in the expected form"; continue; }
      if (!names.length) { lastErr = how + ' listed nothing'; continue; }
      if (names.some(unsafeEntry)) throw new StepError('The PhoenixPE archive has a file that would be unpacked outside its folder, so it was not unpacked. Nothing else was changed.', 'EZIPSLIP');
      const x = await runProg(job, deps, exe, how === 'tar' ? ['-xf', job.out.archive, '-C', d.phoenix] : ['x', job.out.archive, '-o' + d.phoenix, '-y']);
      if (job.cancelled) throw cancelled();
      if (x.code !== 0) { lastErr = how + ' stopped (' + x.code + ')'; continue; }
      const base = await findBase(d.phoenix, fs);
      if (!base) { lastErr = how + ' unpacked it, but PEBakeryLauncher.exe was not in it'; continue; }
      job.base = base;
      await fs.writeFile(mark, JSON.stringify({ version: PHOENIX.version, sha256: PHOENIX.sha256, with: how }) + '\n');
      return how === 'tar' ? "With Windows' tar" : 'With 7-Zip';
    }
    throw new StepError("PhoenixPE couldn't be unpacked (" + lastErr + '). ' + (order.includes('7z') ? 'Press Try again. If it fails again, add the log to Feedback & Fixes.' : 'Install 7-Zip 23 or newer from 7-zip.org, then press Try again.'), 'EUNPACK');
  },

  async source(job, deps) {
    const fs = deps.fs; const d = dirs(job);
    const mark = path.join(d.source, '.tm-source.json');
    const m = await readJson(mark, fs);
    if (m && m.file === job.iso.file && m.size === job.iso.size) return 'Already copied';
    await freshDir(d.source, fs);
    job.mounting = true;
    let r;
    try {
      r = await deps.runPs({ script: 'source.ps1', env: { TM_RSC_ISO: job.iso.path, TM_RSC_DEST: d.source }, onChild: (c) => { job.child = c; }, timeoutMs: 45 * 60000 });
    } finally {
      job.child = null;
      // Always released, even when the copy failed or was cancelled.
      await deps.dismount(job.iso.path).catch(() => {});
      job.mounting = false;
    }
    if (job.cancelled) throw cancelled();
    if (!r || !r.ok) throw new StepError('The Windows files couldn\'t be copied from ' + job.iso.file + (r && r.error ? ': ' + String(r.error).slice(0, 160) : '') + '. Check the ISO opens in Explorer, then press Try again.', 'ESOURCE');
    for (const rel of [['sources', 'boot.wim']]) {
      const st = await fs.lstat(path.join(d.source, ...rel)).catch(() => null);
      if (!st || !st.isFile()) throw new StepError('The ISO has no sources\\boot.wim, so PhoenixPE can\'t build from it. Use a Windows 11 ISO straight from Microsoft.', 'ESOURCE');
    }
    const wim = await fs.lstat(path.join(d.source, 'sources', 'install.wim')).catch(() => null);
    const esd = await fs.lstat(path.join(d.source, 'sources', 'install.esd')).catch(() => null);
    if (!(wim && wim.isFile()) && !(esd && esd.isFile())) throw new StepError('The ISO has no install.wim or install.esd, so PhoenixPE can\'t build from it. Use a Windows 11 ISO straight from Microsoft.', 'ESOURCE');
    await fs.writeFile(mark, JSON.stringify({ file: job.iso.file, size: job.iso.size }) + '\n');
    return '';
  },

  // Only reached when the profile is proven (planSteps leaves it out otherwise).
  async settings(job, deps) {
    await applyFor(job, deps, job.variants[0]);
    return '';
  },

  async extras(job, deps) {
    const fs = deps.fs; const d = dirs(job);
    await freshDir(d.extras, fs);
    await fs.writeFile(path.join(d.extras, 'TM-Menu.cmd'), menuText(job.slots), 'latin1');
    await fs.writeFile(path.join(d.extras, 'TM-Startup.cmd'), startupText(), 'latin1');
    let drivers = 0;
    if (job.storageDir) {
      const st = await fs.lstat(job.storageDir).catch(() => null);
      if (st && st.isDirectory() && !st.isSymbolicLink()) drivers = await copyPlain(job.storageDir, path.join(d.extras, 'Drivers', 'Storage'), fs, job);
    }
    const p = job.profile || {};
    if (p.ready && p.extrasDest && job.base) {
      const dest = path.join(job.base, ...safeRel(p.extrasDest));
      await freshDir(dest, fs);
      await copyPlain(d.extras, dest, fs, job);
    }
    if (p.ready && p.hook && job.base) {
      const dest = path.join(job.base, ...safeRel(p.hook.dest));
      await plainDir(path.dirname(dest), fs);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const st = await fs.lstat(dest).catch(() => null);
      if (st && (st.isSymbolicLink() || !st.isFile())) throw new StepError('There is a link where the start-up file goes in the build folder. Delete it, then press Try again.', 'ELINK');
      await fs.copyFile(path.join(d.extras, p.hook.from), dest);
    }
    return drivers ? drivers + ' driver files' : 'No storage drivers in the library';
  },

  // Start PEBakery for each variant, wait for its ISO, and move it aside.
  async build(job, deps) {
    const fs = deps.fs; const d = dirs(job);
    await fs.mkdir(d.out, { recursive: true });
    const p = job.profile || {};
    const outDir = p.output ? path.join(job.base, ...safeRel(p.output.dir)) : null;
    const rx = p.output ? new RegExp('^' + p.output.pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
    for (let vi = 0; vi < job.variants.length; vi++) {
      const variant = job.variants[vi];
      job.variantNow = variant;
      if (vi > 0) {
        // PEBakery reads the settings when it starts: wait for the first one to be closed.
        while ((await deps.findProcs(job.base)).length) {
          if (job.cancelled) throw cancelled();
          job.click = { title: 'Close PEBakery', text: 'The ' + job.variants[vi - 1] + ' ISO is made. Close PEBakery, and TM Toolset sets up the ' + variant + ' build and opens it again for one more Build click.' };
          await deps.sleep(deps.pollMs);
        }
        await applyFor(job, deps, variant);
      }
      const since = deps.now();
      const child = deps.spawn(path.join(job.base, 'PEBakeryLauncher.exe'), launchArgs(job.base), { cwd: job.base, detached: true, stdio: 'ignore', shell: false, windowsHide: false });
      if (child && typeof child.on === 'function') child.on('error', () => {});
      if (child && typeof child.unref === 'function') child.unref();
      job.click = { title: 'Press Build in PEBakery', text: (job.variants.length > 1 ? 'Build ' + (vi + 1) + ' of ' + job.variants.length + ' (' + variant + '). ' : '') + "PEBakery is open, but it can't be told to build by itself, so press its Build button once. TM Toolset watches the build and carries on when it finishes. If PEBakery shows a message box, read it and press OK: the build waits until you do." };
      let w = { name: null, size: 0, same: 0 };
      let goneFor = 0; let seen = false;
      // The ISO only counts as finished once it stopped growing AND nothing holds it
      // open while PEBakery is still running (finishedOpen), and then either the
      // profile's "finished" line is in this build's log or PEBakery has been closed.
      // A stable size alone is never enough: oscdimg can pause (antivirus, a busy
      // disk), and a crash leaves a cut-short ISO that no longer grows.
      let finishedOpen = false;
      for (;;) {
        if (job.cancelled) throw cancelled();
        await deps.sleep(deps.pollMs);
        if (job.cancelled) throw cancelled();
        const procs = await deps.findProcs(job.base);
        const open = procs.length > 0;
        if (open) { job.pebakery = procs[0].pid; seen = true; goneFor = 0; } else goneFor++;
        let files = [];
        if (outDir) files = (await listFiles(outDir, fs)).filter((f) => rx.test(f.name));
        w = isoWatch(w, files, since, 3);
        let prog = { done: null, total: null, failed: null, finished: false };
        if (p.log) {
          const lg = await tail(path.join(job.base, ...safeRel(p.log)), fs);
          prog = logProgress(lg.text, p);
          // A "finished" line only counts from a log written during this build.
          if (prog.finished && !(lg.mtimeMs >= since - 2000)) prog.finished = false;
        }
        if (prog.failed) throw new StepError("The build stopped at script '" + prog.failed + "'. Open the build log to see why, or add it to Feedback & Fixes so it can be looked at.", 'EBUILD');
        const label = job.variants.length > 1 ? ' the ' + variant + ' ISO' : '';
        // Nothing may still be writing to it (oscdimg keeps it open while it works).
        const free = w.done ? await isFree(deps, path.join(outDir, w.name)) : false;
        if (!w.done) finishedOpen = false;
        else if (open && free) finishedOpen = true;
        if (w.appeared) {
          if (vi === job.variants.length - 1) markDone(job, 'build', deps.now());
          job.click = finishedOpen && open && !prog.finished
            ? { title: 'Close PEBakery', text: 'The' + (label || ' ISO') + ' looks finished. Close PEBakery, and TM Toolset checks the ISO and carries on.' }
            : null;
          job.live = { text: (finishedOpen ? 'Finished' : 'Making') + (label || ' the ISO') + (finishedOpen ? ' · ' : '… ') + Math.round(w.size / 1048576) + ' MB written', done: null, total: null };
        } else {
          // The page adds the time so far.
          job.live = { text: 'Building' + (label ? label : '') + '…' + (prog.total ? ' ' + prog.done + ' of ' + prog.total + ' scripts' : ''), done: prog.done, total: prog.total };
        }
        if (finishedOpen && w.done && free && (prog.finished || (seen && goneFor >= 2))) break;
        // Two looks in a row, so one slow process check is not taken for "closed".
        if (seen && goneFor >= 2) {
          if (w.appeared) throw new StepError('PEBakery was closed before the ISO was finished, so it was not used. Press Try again to build it again.', 'EBUILD');
          throw new StepError('PEBakery was closed before the ISO was made. Press Try again to open it again.', 'EBUILD');
        }
        if (!seen && goneFor >= 24) throw new StepError("PEBakery didn't open. Antivirus may have blocked it: check its quarantine, then press Try again.", 'EBUILD');
        if (deps.now() - since > 4 * 3600000) throw new StepError('The build has been running for over four hours, so TM Toolset stopped watching it. Check PEBakery, then press Try again.', 'EBUILD');
      }
      job.click = null;
      // Move it aside so the next build can't overwrite it. Out is in the same build
      // folder, so this is a rename on one drive. Never a copy: a file that can't be
      // moved may still be held open by whatever is writing it.
      const dest = path.join(d.out, variant + '.iso');
      await fs.rm(dest, { force: true });
      let moved = false; let lastCode = '';
      for (let t = 0; t < 6 && !moved; t++) {
        if (t) { if (job.cancelled) throw cancelled(); await deps.sleep(deps.pollMs); }
        try { await fs.rename(path.join(outDir, w.name), dest); moved = true; } catch (e) { lastCode = (e && e.code) || 'error'; }
      }
      if (!moved) throw new StepError('The finished ISO couldn\'t be moved aside (' + String(lastCode).slice(0, 20) + '). Something may still be using it: close PEBakery, then press Try again.', 'EISO');
      job.out[variant] = dest;
      job.live = null;
    }
    job.click = null;
    job.pebakery = null;
    return '';
  },

  // The ISOs are complete by the time build() returns; this step only checks them.
  async isos(job, deps) {
    for (const v of job.variants) {
      const st = await deps.fs.lstat(job.out[v] || '').catch(() => null);
      if (!st || !st.isFile() || st.size < 100 * 1048576) throw new StepError('The ' + v + ' ISO is missing or too small to be TM Rescue. Open the build log to see why.', 'EISO');
    }
    return '';
  },

  // All of the build's ISOs go in, or none: when a copy or the record fails (or the
  // job is cancelled), the ISOs this job already copied are taken out again, so no
  // unrecorded ISO is left hidden in the library using up the month's name.
  async library(job, deps) {
    // The library chosen when Prepare started may have gone (drive unplugged, its
    // letter now another drive's): main checks it again before anything is written.
    if (deps.libraryCheck) await deps.libraryCheck();
    const existing = await deps.libraryNames();
    const names = require('./builds').isoNames(new Date(deps.now()), job.variants, existing);
    const recs = []; const copied = [];
    try {
      for (let i = 0; i < job.variants.length; i++) {
        if (job.cancelled) throw cancelled();
        const v = job.variants[i];
        const r = await deps.copyToLibrary(job.out[v], names[i], job);
        copied.push(names[i]);
        if (job.cancelled) throw cancelled();
        recs.push({ file: names[i], variant: v, size: r.size, sha256: r.sha256, made: new Date(deps.now()).toISOString(), windowsBuild: job.iso.build, windowsVersion: job.iso.version, phoenixpe: PHOENIX.version });
      }
      await deps.record(recs);
    } catch (e) {
      for (const n of copied) { try { await deps.removeFromLibrary(n); } catch { /* left for the next tidy */ } }
      throw e;
    }
    job.result = { name: require('./builds').parseFile(names[0]).name, isos: recs };
    return '';
  },
};

async function applyFor(job, deps, variant) {
  const p = job.profile;
  if (!p || !p.ready) throw new StepError('The build settings are not proven yet, so nothing was changed.', 'EPROFILE');
  const list = p.settings.concat(Array.isArray(p.variants[variant]) ? p.variants[variant] : []);
  const tokens = { SourceDir: dirs(job).source, BuildDir: job.buildDir, Variant: variant };
  const byFile = new Map();
  for (const s of list) { if (!byFile.has(s.file)) byFile.set(s.file, []); byFile.get(s.file).push(s); }
  for (const [rel, items] of byFile) {
    const f = path.join(job.base, ...safeRel(rel));
    const st = await deps.fs.lstat(f).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) throw new StepError('PhoenixPE\'s file ' + rel + ' was not found, so the build settings could not be applied. The pinned PhoenixPE may have changed.', 'EPROFILE');
    let text = await deps.fs.readFile(f, 'utf8');
    for (const s of items) text = applySetting(text, s, tokens);
    await deps.fs.writeFile(f, text, 'utf8');
  }
}

async function listFiles(dir, fs) {
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const st = await fs.lstat(path.join(dir, n)).catch(() => null);
    if (st && st.isFile() && !st.isSymbolicLink()) out.push({ name: n, size: st.size, mtimeMs: st.mtimeMs });
  }
  return out;
}

// The end of the build log, and when it was last written: { text, mtimeMs }.
async function tail(file, fs) {
  let fh = null;
  try {
    const st = await fs.lstat(file);
    if (!st.isFile() || st.isSymbolicLink()) return { text: '', mtimeMs: 0 };
    fh = await fs.open(file, 'r');
    const n = Math.min(st.size, 256 * 1024);
    const buf = Buffer.alloc(n);
    await fh.read(buf, 0, n, st.size - n);
    return { text: buf.toString('utf8'), mtimeMs: st.mtimeMs };
  } catch { return { text: '', mtimeMs: 0 }; } finally { if (fh) await fh.close().catch(() => {}); }
}

// Can the file be opened with nobody else holding it? deps.isFree is main's check
// (an exclusive open on Windows); without one (tests), the answer is yes.
async function isFree(deps, file) {
  if (typeof deps.isFree !== 'function') return true;
  try { return (await deps.isFree(file)) === true; } catch { return false; }
}

// Copy a folder; links anywhere are skipped, never followed. Returns files copied.
async function copyPlain(src, dest, fs, job) {
  await fs.mkdir(dest, { recursive: true });
  let n = 0;
  for (const e of await fs.readdir(src, { withFileTypes: true })) {
    if (job && job.cancelled) throw cancelled();
    if (e.isSymbolicLink()) continue;
    const s = path.join(src, e.name); const d = path.join(dest, e.name);
    if (e.isDirectory()) n += await copyPlain(s, d, fs, job);
    else if (e.isFile()) { await fs.copyFile(s, d); n++; }
  }
  return n;
}

// The build step is done once the last ISO starts to appear; making it is the next step.
function markDone(job, id, now) {
  const i = job.steps.findIndex((x) => x.id === id);
  const s = job.steps[i];
  if (!s || s.state !== 'now') return;
  s.state = 'done'; s.secs = Math.max(0, Math.round((now - (s.t0 || now)) / 1000));
  const next = job.steps[i + 1];
  if (next && next.state === 'wait') { next.state = 'now'; next.t0 = now; }
}

// Run the steps in order. Never throws; the job says how it ended.
async function runPipeline(job, deps, impl) {
  const I = impl || IMPL;
  job.startedAt = deps.now();
  job.phase = 'running';
  for (const s of job.steps) {
    if (s.state === 'done') continue;
    if (job.cancelled) break;
    if (s.state !== 'now') s.t0 = deps.now();
    s.state = 'now';
    if (deps.onChange) deps.onChange(job);
    try {
      const note = await I[s.id](job, deps);
      const early = s.state === 'done';   // build: marked done when the ISO appeared
      s.state = 'done';
      if (!early) s.secs = Math.max(0, Math.round((deps.now() - s.t0) / 1000));
      s.note = typeof note === 'string' ? note : '';
      if (deps.log) deps.log(s.id, 'ok');
    } catch (e) {
      s.secs = Math.max(0, Math.round((deps.now() - s.t0) / 1000));
      const lv = job.live;
      job.live = null; job.click = null;
      // A step the failed one had already moved on to (build marks the ISO step as
      // started when the ISO appears) goes back to waiting.
      for (const o of job.steps) if (o !== s && o.state === 'now') { o.state = 'wait'; o.t0 = undefined; }
      if (job.cancelled || (e && e.code === 'ECANCELLED')) { s.state = 'wait'; job.phase = 'cancelled'; job.endedAt = deps.now(); if (deps.log) deps.log(s.id, 'cancelled'); return job; }
      s.state = 'fail';
      if (s.id === 'build') s.label = 'Build in PEBakery' + (lv && lv.total ? ': stopped at ' + lv.done + ' of ' + lv.total : ': stopped');
      job.phase = 'failed';
      job.error = { step: s.id, label: s.label, text: e instanceof StepError ? e.message : 'Something went wrong in this step' + (e && e.code ? ' (' + String(e.code).slice(0, 20) + ')' : '') + '. Press Try again. If it happens again, add the log to Feedback & Fixes.', code: (e && e.code) || 'error' };
      job.endedAt = deps.now();
      if (deps.log) deps.log(s.id, 'failed', String(job.error.code).slice(0, 20));
      return job;
    }
  }
  job.live = null; job.click = null;
  job.endedAt = deps.now();
  job.phase = job.cancelled ? 'cancelled' : 'done';
  if (deps.onChange) deps.onChange(job);
  return job;
}

// Cancel: stop only what this job started. The build folder is kept.
async function cancel(job, deps) {
  if (!job || job.phase !== 'running') return false;
  job.cancelled = true;
  try { if (job.abort) job.abort(); } catch { /* ignore */ }
  try { if (job.child && deps.killTree) deps.killTree(job.child); } catch { /* ignore */ }
  if (job.pebakery && job.base) { try { await deps.stopProc(job.pebakery, job.base); } catch { /* ignore */ } }
  else if (job.base && job.steps.some((s) => s.id === 'build' && s.state === 'now')) {
    // Started but not seen yet: stop any PEBakery running from OUR folder only.
    for (const p of await deps.findProcs(job.base).catch(() => [])) { try { await deps.stopProc(p.pid, job.base); } catch { /* ignore */ } }
  }
  if (job.mounting && deps.dismount) await deps.dismount(job.iso.path).catch(() => {});
  return true;
}

// What the renderer is given: no paths.
function view(job) {
  if (!job) return { phase: 'idle' };
  const r = job.result;
  return {
    phase: job.phase, title: job.title,
    steps: job.steps.map((s) => ({ id: s.id, label: s.label, state: s.state, secs: s.secs, note: s.note })),
    live: job.live ? { text: job.live.text, done: job.live.done, total: job.live.total } : null,
    click: job.click ? { title: job.click.title, text: job.click.text } : null,
    elapsed: job.startedAt ? Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000) : 0,
    error: job.error ? { step: job.error.step, label: job.error.label, text: job.error.text } : null,
    canShow: !!job.pebakery,
    canLog: !!(job.profile && job.profile.log && job.base),
    result: r ? { name: r.name, minutes: Math.max(1, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 60000)), isos: r.isos.map((x) => ({ file: x.file, variant: x.variant, size: x.size, made: x.made, windowsBuild: x.windowsBuild, windowsVersion: x.windowsVersion, phoenixpe: x.phoenixpe, sha: x.sha256.slice(0, 4) + '…' + x.sha256.slice(-4) })) } : null,
  };
}

module.exports = {
  PHOENIX, BUILD_DIR_NAME, NEED_BYTES, MIN_7Z, STEP_LABELS, STICK_LIBRARY,
  safeRel, validSetting, readProfile, splitFields, applySetting,
  parse7zVersion, unpackers, pickBuildDir, isoGrade, isoChoices, certVariants, certWords, readiness,
  planSteps, unsafeEntry, sltNames, runProg, RUN_OUT_MAX, LIST_OUT_MAX, findBase, launchArgs, isoWatch, logProgress, menuText, startupText, findStickLines, STICK_LABELS, STARTUP_LOG, LOG_EXT,
  StepError, newJob, runPipeline, cancel, view, IMPL, dirs,
};
