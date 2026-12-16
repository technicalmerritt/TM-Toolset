'use strict';

// Stick name and icon. When the packaged app runs from a USB stick, it puts an
// autorun.inf in the stick's root so File Explorer shows the stick as
// "TM Toolset" with the app's icon.
//
// This does not, and cannot, start anything. Since Windows 7 (and on XP and
// Vista with KB971029) Windows reads only the label and icon keys of an
// autorun.inf on a drive that is not a CD or DVD; open, shellexecute, shell
// verbs and action are ignored there. They are never written here: they would
// do nothing, and they are what antivirus looks for in an autorun.inf.
//   https://learn.microsoft.com/windows/win32/shell/autorun-cmds
//   https://en.wikipedia.org/wiki/Autorun.inf (Windows 7 and later)
//
// Rules:
//   - only the packaged app on Windows, only from a lettered drive that
//     Windows reports as removable (Win32_LogicalDisk DriveType 2). A network
//     path, a fixed disk or `npm start` is left alone, and Windows' own drive
//     is skipped before PowerShell is even started;
//   - no autorun.inf: one is written;
//   - one written by TM Toolset (its first line is MARKER): rewritten only
//     when its icon line no longer points at the running copy (the folder was
//     moved or renamed);
//   - anything else (someone else's file, a folder of that name, a link, a file
//     too big to be ours, one that cannot be read): never touched;
//   - written to a temp file in the root, then renamed into place;
//   - never hidden or made a system file, so it can be seen and deleted;
//   - any failure is logged once and otherwise ignored. Nothing is retried.
//
// The icon. `icon=` takes a path relative to the root. Microsoft's reference
// gives no quoting rule for it, and people report that an icon in a folder
// whose name has a space does not show (RJL Software's autorun FAQ; the
// PortableApps forum). The app's own exe is used when its path is plain
// (letters, digits, '.', '_', '-' and folders); otherwise, which is the usual
// case since the exe is called "TM Toolset.exe", the build icon is copied to
// the root as ICO_NAME and that is used. That is the layout Microsoft's own
// write-up of drive icons uses (autorun.inf and an .ico side by side in the
// root):
//   https://learn.microsoft.com/archive/blogs/robert_mcmurray/personalizing-removable-drive-icons-for-windows-explorer
//
// Encoding. What is written is plain ASCII with CRLF line ends: the label, the
// marker and the icon path are all ASCII (a path that is not falls back to
// ICO_NAME), so the bytes are the same whether Windows reads the file as ANSI
// or as UTF-8, and there is no byte-order mark to end up in front of the first
// line. A file that starts with a UTF-16 byte-order mark is still read, so an
// autorun.inf saved as Unicode by Notepad is recognised as someone else's.
//
// The log says what happened and which drive letter, never a folder name.

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const INF_NAME = 'autorun.inf';
const ICO_NAME = 'TM-Toolset.ico';
const LABEL = 'TM Toolset';
const MARKER = '; Written by TM Toolset so this USB stick shows its name and icon. Delete this file to undo.';
const MARKER_RE = /^;\s*Written by TM Toolset\b/i;
const MAX_READ = 64 * 1024;           // an autorun.inf of ours is a few hundred bytes
const ICO_MAX = 1024 * 1024;
const TMP_RE = /^(?:autorun\.inf|TM-Toolset\.ico)\.tmp-\d{1,10}-[0-9a-f]{6}$/i;
const TMP_MAX_AGE_MS = 60 * 60 * 1000;
const PLAIN_REL_RE = /^[A-Za-z0-9._-]+(?:\\[A-Za-z0-9._-]+)*\.exe$/i;
const DRIVE_FIXED = 3;
const DRIVE_REMOVABLE = 2;

const win = path.win32;

// Where the app was started from: the drive letter, and the exe that carries
// its icon. The single-file portable build unpacks itself to a temporary
// folder, so for that one the stick is PORTABLE_EXECUTABLE_DIR and the exe is
// PORTABLE_EXECUTABLE_FILE. Returns null for anything that is not a plain
// lettered path (a network share, \\?\ paths, nothing at all).
function startedFrom(env, execPath) {
  const e = env || {};
  const pdir = typeof e.PORTABLE_EXECUTABLE_DIR === 'string' ? e.PORTABLE_EXECUTABLE_DIR.trim() : '';
  const dir = pdir || win.dirname(String(execPath || ''));
  if (!/^[A-Za-z]:[\\/]/.test(dir) && !/^[A-Za-z]:$/.test(dir)) return null;
  const letter = dir[0].toUpperCase();
  let exe = '';
  if (pdir) {
    const pf = typeof e.PORTABLE_EXECUTABLE_FILE === 'string' ? e.PORTABLE_EXECUTABLE_FILE.trim() : '';
    if (pf && /^[A-Za-z]:[\\/]/.test(pf) && pf[0].toUpperCase() === letter) exe = pf;
  } else {
    exe = String(execPath || '');
  }
  return { letter, exe };
}

// The exe's path from the drive root, Windows style ('TM-Toolset\\TM Toolset.exe').
function relFromRoot(exe) {
  if (!exe) return '';
  const norm = win.normalize(exe);
  const root = win.parse(norm).root;
  if (!/^[A-Za-z]:\\$/.test(root)) return '';
  return norm.slice(root.length);
}

// The icon= value for this copy: the exe itself when its path is plain,
// otherwise the .ico copied to the root.
function iconValue(rel) {
  if (rel && rel.length <= 200 && PLAIN_REL_RE.test(rel) && !rel.split('\\').some((s) => s === '.' || s === '..')) {
    return { value: rel + ',0', ico: false };
  }
  return { value: ICO_NAME, ico: true };
}

function infText(icon) {
  return [MARKER, '[autorun]', 'label=' + LABEL, 'icon=' + icon, ''].join('\r\n');
}

// Text of an existing autorun.inf, as best it can be read.
function decode(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const sw = Buffer.from(buf.subarray(2)); if (sw.length % 2) return '';
    sw.swap16(); return sw.toString('utf16le');
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  return buf.toString('latin1');
}
function isOurs(text) {
  const first = String(text || '').split(/\r?\n/).find((l) => l.trim() !== '');
  return !!first && MARKER_RE.test(first.trim());
}
// The icon= value in the [autorun] section, or ''.
function iconOf(text) {
  let inSec = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith(';')) continue;
    const sec = /^\[([^\]]*)\]$/.exec(l);
    if (sec) { inSec = sec[1].trim().toLowerCase() === 'autorun'; continue; }
    const kv = /^icon\s*=(.*)$/i.exec(l);
    if (inSec && kv) return kv[1].trim();
  }
  return '';
}

// The entry in `dir` called `name`, whatever its case (Windows names are not
// case-sensitive; the tests run where they are). null when there is none.
async function findEntry(fs, dir, name) {
  let names;
  try { names = await fs.readdir(dir); } catch (e) { return { error: e }; }
  const hit = names.find((n) => n.toLowerCase() === name.toLowerCase());
  return hit ? { name: hit } : null;
}

const tmpName = (full) => full + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
async function writeAtomic(fs, full, data) {
  const tmp = tmpName(full);
  try {
    await fs.writeFile(tmp, data, { flag: 'wx' });
    await fs.rename(tmp, full);
  } catch (e) {
    try { await fs.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

// Temp files of ours left in the root by a write that was cut off (stick
// pulled). Only exact names of ours, only plain files, only once an hour old.
async function sweepTemps(fs, root, now) {
  let names = [];
  try { names = await fs.readdir(root); } catch { return; }
  for (const n of names) {
    if (!TMP_RE.test(n)) continue;
    const full = path.join(root, n);
    try {
      const st = await fs.lstat(full);
      if (st.isFile() && !st.isSymbolicLink() && now - st.mtimeMs > TMP_MAX_AGE_MS) await fs.rm(full, { force: true });
    } catch { /* leave it */ }
  }
}

// Make sure ICO_NAME in the root holds the app's icon. A link or a folder of
// that name is left alone (returns false).
async function ensureIco(fs, root, readIcon) {
  const icon = await readIcon();
  if (!Buffer.isBuffer(icon) || icon.length < 6 || icon.length > ICO_MAX || icon.readUInt16LE(0) !== 0 || icon.readUInt16LE(2) !== 1) {
    const e = new Error('no icon'); e.code = 'ENOICON'; throw e;
  }
  const found = await findEntry(fs, root, ICO_NAME);
  if (found && found.error) throw found.error;
  const full = path.join(root, found ? found.name : ICO_NAME);
  if (found) {
    const st = await fs.lstat(full);
    if (st.isSymbolicLink() || !st.isFile()) { const e = new Error('not a file'); e.code = 'ENOTFILE'; throw e; }
    if (st.size === icon.length) {
      const have = await fs.readFile(full);
      if (have.equals(icon)) return false;
    }
  }
  await writeAtomic(fs, full, icon);
  return true;
}

async function defaultDriveType(letter, opts) {
  // Read-only: asks Windows what kind of drive this letter is. Locale-free (a number).
  const { execFile } = require('node:child_process');
  const { powershellPath } = require('./ps-runner');
  if (!/^[A-Z]$/.test(String(letter))) return NaN;
  // No double quotes in it, so it reaches PowerShell unchanged as one argument.
  // One drive, looked up by its key, so a slow network drive elsewhere is never waited on.
  const cmd = "$ErrorActionPreference = 'Stop'; $d = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DeviceID=''" + letter + ":'''); if ($d.Count -gt 0) { [int]$d[0].DriveType } else { -1 }";
  return new Promise((resolve) => {
    execFile(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', cmd],
      { windowsHide: true, timeout: (opts && opts.timeoutMs) || 20000, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) return resolve(NaN);
        const m = /(-?\d+)\s*$/.exec(String(stdout || '').trim());
        resolve(m ? Number(m[1]) : NaN);
      });
  });
}

// deps (all optional, for tests): platform, isPackaged, env, execPath,
// driveType(letter) -> number, rootOf(letter) -> folder, fs (fs/promises),
// log(category, action, status, detail), readIcon() -> Buffer, now.
// Resolves to a short outcome word. Never throws.
async function ensure(deps) {
  const d = deps || {};
  const log = typeof d.log === 'function' ? d.log : () => {};
  const say = (status, detail) => { try { log('stick', 'name and icon', status, detail); } catch { /* ignore */ } };
  try {
    if ((d.platform || process.platform) !== 'win32') return 'not-windows';
    if (!d.isPackaged) return 'not-packaged';
    const from = startedFrom(d.env || process.env, d.execPath || process.execPath);
    if (!from) return 'not-a-drive';
    const L = from.letter;
    // Windows' own drive (an installed copy, a bench PC) is never a USB stick:
    // skip it without starting PowerShell on every launch.
    // (%windir% is C:\Windows on a normal PC; Node reads env names without case on Windows.)
    const winDir = String((d.env || process.env).windir || '').trim();
    if (/^[A-Za-z]:[\\/]/.test(winDir) && winDir[0].toUpperCase() === L) return 'windows-drive';
    const driveType = typeof d.driveType === 'function' ? d.driveType : defaultDriveType;
    let type;
    try { type = Number(await driveType(L)); } catch { type = NaN; }
    if (!Number.isFinite(type) || type < 0) { say('skipped', L + ': drive type could not be checked'); return 'type-unknown'; }
    if (type !== DRIVE_REMOVABLE) return type === DRIVE_FIXED ? 'fixed' : 'not-removable';

    const fs = d.fs || fsp;
    const root = typeof d.rootOf === 'function' ? d.rootOf(L) : L + ':\\';
    const now = Number.isFinite(d.now) ? d.now : Date.now();
    const readIcon = typeof d.readIcon === 'function' ? d.readIcon : () => fsp.readFile(path.join(__dirname, '..', 'icon.ico'));
    const want = iconValue(relFromRoot(from.exe));
    const where = L + ': ' + INF_NAME;

    try {
      await sweepTemps(fs, root, now);
      const found = await findEntry(fs, root, INF_NAME);
      if (found && found.error) throw found.error;
      const full = path.join(root, found ? found.name : INF_NAME);
      if (found) {
        const st = await fs.lstat(full);
        if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_READ) { say('skipped', where + ' is not from TM Toolset, left as it is'); return 'foreign'; }
        const text = decode(await fs.readFile(full));
        if (!isOurs(text)) { say('skipped', where + ' is not from TM Toolset, left as it is'); return 'foreign'; }
        if (iconOf(text).toLowerCase() === want.value.toLowerCase()) {
          // Ours and up to date. Put the .ico back if it went missing or is old.
          if (want.ico && await ensureIco(fs, root, readIcon)) { say('updated', L + ': ' + ICO_NAME); return 'icon-restored'; }
          return 'unchanged';
        }
        if (want.ico) await ensureIco(fs, root, readIcon);
        await writeAtomic(fs, full, Buffer.from(infText(want.value), 'ascii'));
        say('updated', where + (want.ico ? ' and ' + ICO_NAME : ''));
        return 'updated';
      }
      if (want.ico) await ensureIco(fs, root, readIcon);
      await writeAtomic(fs, full, Buffer.from(infText(want.value), 'ascii'));
      say('added', where + (want.ico ? ' and ' + ICO_NAME : ''));
      return 'written';
    } catch (e) {
      const code = e && typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code) ? e.code : 'error';
      say('not written', where + ' (' + code + ')');
      return 'failed';
    }
  } catch {
    return 'failed';
  }
}

// Once per launch, after the window is on screen and a few seconds more, so it
// never holds up start-up. Never throws.
let _scheduled = false;
function afterShow(getWin, deps, delayMs) {
  if (_scheduled) return false;
  _scheduled = true;
  const wait = Number.isFinite(delayMs) ? delayMs : 8000;
  let started = false;
  const go = () => {
    if (started) return; started = true;
    const t = setTimeout(() => { ensure(deps).catch(() => {}); }, wait);
    if (t && t.unref) t.unref();
  };
  setImmediate(() => {
    try {
      const w = typeof getWin === 'function' ? getWin() : null;
      if (w && typeof w.isVisible === 'function' && !w.isDestroyed() && !w.isVisible()) w.once('show', go);
      else go();
    } catch { go(); }
  });
  return true;
}

module.exports = { ensure, afterShow, startedFrom, relFromRoot, iconValue, infText, isOurs, iconOf, decode, INF_NAME, ICO_NAME, LABEL, MARKER, TMP_RE };
