'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { runPowerShellScript, powershellPath, activeCount: psActiveCount, killTree } = require('./ps-runner');
const scanner = require('./scanner/scan');
const inform = require('./inform/inform');
const gpu = require('./gpu/gpu');
const actions = require('./actions');
const settings = require('./settings');
const backupNas = require('./backup/backup-nas');
const backupRegister = require('./backup/backup-register');
const syncro = require('./syncro');
const quoteCheck = require('./quote-check');
const syncroAgent = require('./syncro-agent');
const syncroAgentSave = require('./syncro-agent-save');
const emsisoft = require('./emsisoft');
const startup = require('./startup/startup');
const drives = require('./drives/drives');
const bootdrive = require('./bootdrive/bootdrive');
const bootStick = require('./bootdrive/stick');
const bootTools = require('./bootdrive/tools');
const bootDrivers = require('./bootdrive/drivers-ipc');
const bootDriversStick = require('./bootdrive/drivers-stick');
const ventoyTheme = require('./bootdrive/ventoy-theme');
const bootLogo = require('./bootdrive/logo-png');
const rescueBuilds = require('./rescue/builds');
const rescueSlots = require('./rescue/slots');
const news = require('./news/news');
const driverpacks = require('./drivers/driverpacks');
const licensing = require('./license/verify');
const themeClean = require('./theme-clean');
const idevice = require('./idevice/idevice');
const netspeed = require('./net/speed');
const biosparse = require('./bios/parse');
const biosanalyze = require('./bios/analyze');
const biosdiff = require('./bios/diff');

let mainWindow = null;
let packChild = null;        // current aria2/7za child for the network-pack fetch
let packCancelled = false;
let serialSelectCb = null;   // pending Web Serial port-selection callback

// Full path to a Windows system program. Always use this rather than a bare
// name such as 'net': Node on Windows looks in the current folder before PATH,
// and this app runs as administrator, so a bare name could run a planted copy.
function sys32(file) {
  return path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', file);
}

// Is this process running as administrator? Asked of the process itself first:
// `whoami /groups` lists its integrity level, and High (S-1-16-12288) or System
// (S-1-16-16384) means elevated. That works in Safe Mode and while the Server
// service is stopped, where `net session` (kept as the fallback: it succeeds
// only when elevated) fails. A process's elevation never changes while it
// runs, so a "yes" is remembered. A "no" is checked again next time.
let _elevated = false;
function isElevated() {
  if (process.platform !== 'win32') return true;
  if (_elevated) return true;
  try {
    const out = execFileSync(sys32('whoami.exe'), ['/groups'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15000 });
    if (/S-1-16-(12288|16384)(?!\d)/.test(String(out))) { _elevated = true; return true; }
  } catch { /* whoami could not run: try the other check */ }
  try {
    execFileSync(sys32('net.exe'), ['session'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
    _elevated = true;
  } catch { /* not elevated, or the check could not run */ }
  return _elevated;
}

// Is something running that closing the app or installing an update would cut
// short? A PowerShell script, a driverpack download, or a boot-stick job.
let isBootBusy = () => false;   // set once the boot drive handlers are registered
let isBootRepairBusy = () => false;   // set once the boot repair handlers are registered
let bootRepairBusyKind = () => '';     // 'repair', 'check' (Check this Windows) or 'drivers' (loading storage drivers) while busy
let isRestoreBusy = () => false;      // set once Restore files is registered (true from its first check, before PowerShell starts)
// Scam recovery: while a scam job is open on this PC, every Syncro write is refused (scam-ipc.js gateForPc).
// null means go ahead; otherwise the refusal to return as it is. Set once the scam handlers are registered.
let scamGate = async () => null;
let isScamBusy = () => false;
// The last Recent Problems and Crash Analysis results, for Ask Claude (memory only).
const askPages = require('./ask/pages').create();
// PC monitor in the header (monitor:*). Registered with the other handlers, started once the
// window is on screen. pcMonitor.askSnapshot() is main's own copy of its readings for Ask Claude.
// If a monitor file is ever missing, the app still starts, with no chip in the header.
let pcMonitor = { register() {}, attachWindow() {}, shutdown() {}, askSnapshot() { return null; } };
try { pcMonitor = require('./monitor'); } catch { /* the app starts without the monitor */ }
// Low-spec PC (lowspec:*). The same rule: a missing file must not stop the app starting.
let lowSpec = { register() {}, shutdown() {} };
try { lowSpec = require('./lowspec'); } catch { /* the app starts without Low-spec PC */ }
let placeBootFixLauncher = async () => ({ ok: false });   // set with them: TM-BootFix.cmd next to the exe
// A boot repair gives a customer drive's boot partition a temporary letter and
// writes to it: a backup, an image, a partition change or a stick erase must not
// run at the same time (boot repair refuses to start while any of those runs).
// Check this Windows only reads, but it copies hives from the customer drive and
// loads them: the same jobs wait for it.
const BOOT_REPAIR_RUNNING_MSG = 'A boot repair is running. Wait for it to finish, then try again.';
const WIN_CHECK_RUNNING_MSG = 'A Windows check is running on the Boot repair screen. Wait for it to finish, or stop it there, then try again.';
const DRIVERS_LOADING_MSG = 'Boot repair is loading storage drivers. Wait for it to finish, then try again.';
const bootRepairRefusal = () => {
  try {
    if (!isBootRepairBusy()) return null;
    let kind = '';
    try { kind = bootRepairBusyKind(); } catch { kind = ''; }
    return { ok: false, refused: true, error: kind === 'check' ? WIN_CHECK_RUNNING_MSG : kind === 'drivers' ? DRIVERS_LOADING_MSG : BOOT_REPAIR_RUNNING_MSG };
  } catch { return null; }
};
let _updateBusy = false;        // an update is being downloaded or copied over the app
function jobsRunning() {
  try { return psActiveCount() > 0 || !!packChild || !!isBootBusy() || !!isBootRepairBusy() || !!isRestoreBusy() || !!isScamBusy() || _updateBusy; } catch { return false; }
}
// The same, leaving out boot repair itself: what a boot repair checks before it starts,
// and again after its confirm dialog (by then its own busy flag is set).
function otherJobsRunning() {
  try { return psActiveCount() > 0 || !!packChild || !!isBootBusy() || !!isRestoreBusy() || _updateBusy || loadTestRunning(); } catch { return true; }
}
// The 3-minute load test (Thermals): a repair does not start during one, as a
// thermal trip would cut the repair off half way through writing boot files.
function loadTestRunning() { try { return require('./thermal/load').isRunning(); } catch { return false; } }
const JOB_RUNNING_MSG = 'A job is still running. Wait for it to finish, then try again.';

// For handlers that would otherwise reject: a failure comes back as
// { ok: false, error } (or as null for the few that answer with a bare path,
// so a page that expects a path never shows an error object in a text box).
function safeError(e) {
  const code = e && typeof e.code === 'string' ? e.code : '';
  if (/^E[A-Z]+$/.test(code)) return 'A file could not be read or saved (' + code + '). Check the drive TM Toolset runs from is still plugged in, then try again.';
  return (e && e.message) || String(e);
}
function safe(fn, bare) {
  return async (...a) => {
    try { return await fn(...a); }
    catch (e) {
      if (!bare) return { ok: false, error: safeError(e) };
      try { tmLog('app', 'file chooser', 'failed', (e && e.code) || 'error'); } catch { /* ignore */ }
      return null;
    }
  };
}

// Relaunch this app elevated via UAC. SYNCHRONOUS: blocks until the user answers
// the UAC prompt. Returns true if elevation was accepted (an elevated copy is
// now starting), or false if the user cancelled / it failed (stay non-elevated).
// Called before we take the single-instance lock, so the elevated copy can take
// the lock cleanly. The '--tm-elevated' arg marks the relaunched copy so it
// never tries to elevate again (belt-and-braces against a loop).
// The Start-Process command that relaunches this app elevated. When run unpackaged
// (`npm start`), execPath is the bare electron.exe, so the app folder has to be
// passed too or the elevated copy opens Electron's empty default window. It goes
// as an absolute path because an elevated process starts in System32.
function elevatedStartCommand(extraArgs) {
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const args = [];
  if (!app.isPackaged) args.push('"' + app.getAppPath() + '"');
  args.push(...extraArgs);
  return `Start-Process -FilePath ${q(process.execPath)}` + (args.length ? ` -ArgumentList ${args.map(q).join(',')}` : '') + ' -Verb RunAs';
}
// PowerShell's -EncodedCommand takes base64 of UTF-16LE: no quoting survives cmd.exe untouched otherwise.
const psEncoded = (cmd) => Buffer.from(cmd, 'utf16le').toString('base64');

function relaunchElevatedSync() {
  try {
    execFileSync(
      powershellPath(),
      ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', psEncoded(elevatedStartCommand(['--tm-elevated']))],
      { windowsHide: true, stdio: 'ignore', timeout: 120000 }
    );
    return true;
  } catch {
    return false;
  }
}

// Portable data dir: prefer a folder NEXT TO the executable (so a USB stick
// carries the tool list + downloaded tools with it); fall back to userData when
// the app folder isn't writable (e.g. installed under Program Files).
let _dataDir = null;
function getDataDir() {
  if (_dataDir) return _dataDir;
  const candidates = [];
  try { candidates.push(path.join(path.dirname(process.execPath), 'TM-Toolset-Data')); } catch { /* ignore */ }
  try { candidates.push(app.getPath('userData')); } catch { /* ignore */ }
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.writetest');
      fs.writeFileSync(probe, 'x');
      fs.unlinkSync(probe);
      _dataDir = dir;
      return dir;
    } catch { /* not writable, try next */ }
  }
  _dataDir = app.getPath('userData');
  return _dataDir;
}
function getToolkitDir() {
  const d = path.join(getDataDir(), 'Tools');
  try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ }
  return d;
}
function getConfigPath() {
  return path.join(getDataDir(), 'tools.json');
}

// Direct-download sources for recommended tools we can reliably fetch.
const TOOL_DL = {
  autoruns: { dl: 'https://live.sysinternals.com/Autoruns64.exe', file: 'Autoruns64.exe' },
  procexp: { dl: 'https://live.sysinternals.com/procexp64.exe', file: 'procexp64.exe' },
  procmon: { dl: 'https://live.sysinternals.com/Procmon64.exe', file: 'Procmon64.exe' },
  rufus: { gh: 'pbatard/rufus', match: '^rufus-[0-9.]+\\.exe$' },
  // CrystalDiskInfo and CrystalDiskMark are not here: their "latest" link is a
  // zip from a mirror, not a program, so they are added from the official site.
};

// The network helpers below each carry their own time limit (written out in
// each, so every function stands on its own). A request given a limit with
// AbortSignal.timeout() fails with the name TimeoutError when it runs out.
async function resolveDownload(id) {
  const t = TOOL_DL[id];
  if (!t) throw new Error('No direct download configured for this tool.');
  if (t.dl) return { url: t.dl, file: t.file || (id + '.exe') };
  if (t.gh) {
    let j;
    try {
      const res = await fetch('https://api.github.com/repos/' + t.gh + '/releases/latest', {
        headers: { 'User-Agent': 'TM-Toolset', 'Accept': 'application/vnd.github+json' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error('GitHub API returned ' + res.status);
      j = await res.json();
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error('GitHub did not answer within 20 seconds, so the download did not start. Check the internet connection and try again.');
      throw e;
    }
    const re = new RegExp(t.match, 'i');
    const asset = (j.assets || []).find((a) => re.test(a.name));
    if (!asset) throw new Error('No matching download in the latest release.');
    return { url: asset.browser_download_url, file: asset.name };
  }
  throw new Error('No direct download available.');
}

// File name for a downloaded Emsisoft installer. The name is decoded first and
// only then reduced to its last part, so an encoded slash or backslash cannot
// smuggle in a folder. Anything unusual falls back to a fixed name.
function emsisoftFileName(pathname) {
  let name = '';
  try { name = decodeURIComponent(String(pathname || '')); } catch { name = ''; }
  name = name.replace(/\\/g, '/').split('/').pop() || '';
  return /^[A-Za-z0-9][A-Za-z0-9._() -]{0,79}\.(exe|msi)$/i.test(name) && !/\.\./.test(name) ? name : 'EmsisoftInstaller.exe';
}

// Follow redirects by hand so every hop can be checked: https only, at most
// five hops. Used where the file is saved to disk from a link the renderer
// passed in.
async function fetchHttpsOnly(url, signal) {
  let next = String(url);
  for (let hop = 0; hop < 6; hop++) {
    let u; try { u = new URL(next); } catch { throw new Error('The download link is not valid.'); }
    if (u.protocol !== 'https:') throw new Error('The download was refused because it is not a secure (https) link.');
    const res = await fetch(u.href, { redirect: 'manual', headers: { 'User-Agent': 'TM-Toolset/1.0' }, signal });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('Download failed (the server redirected nowhere).');
      next = new URL(loc, u).href;
      continue;
    }
    return res;
  }
  throw new Error('Download failed (too many redirects).');
}

// Every file the app downloads is saved through here. The request is stopped
// if nothing arrives for a minute. The file is written under a working name
// and only moved into place once it is whole, so a failed download never
// leaves half a file behind (or replaces a good older copy with one). A write
// error (stick full or pulled out) comes back as a plain message rather than
// crashing the app, and the size is checked against what the server promised.
const DOWNLOAD_IDLE_MS = 60000;
async function saveDownload(getResponse, destPath, onProgress) {
  const ac = new AbortController();
  const part = destPath + '.download';
  let idle = null; let stalled = false; let received = 0;
  let writing = false;   // the working file may exist
  let drive = false;     // the failure came from the drive, not the connection
  const kick = () => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; ac.abort(); }, DOWNLOAD_IDLE_MS); };
  const onDrive = async (work) => { try { return await work(); } catch (e) { drive = true; throw e; } };
  try {
    kick();
    const res = await getResponse(ac.signal);
    if (!res.ok || !res.body) throw new Error('Download failed (HTTP ' + res.status + ').');
    // A compressed reply is unpacked on the way in, so its length is not the file's.
    const total = res.headers.get('content-encoding') ? 0 : (Number(res.headers.get('content-length')) || 0);
    await onDrive(() => fsp.mkdir(path.dirname(destPath), { recursive: true }));
    writing = true;
    const count = new Transform({
      transform(chunk, _enc, cb) {
        kick();
        received += chunk.length;
        try { if (onProgress) onProgress(total ? Math.round((received / total) * 100) : -1, received, total); } catch { /* progress is best-effort */ }
        cb(null, chunk);
      },
    });
    // When the connection fails the write stream is closed with that same
    // error, so only an error of its own counts as the drive's.
    const body = Readable.fromWeb(res.body);
    let netErr = null;
    body.on('error', (e) => { netErr = e; });
    const out = fs.createWriteStream(part);
    out.on('error', (e) => { if (e !== netErr && !ac.signal.aborted) drive = true; });
    await pipeline(body, count, out, { signal: ac.signal });
    if (total && received !== total) { const e = new Error('short'); e.short = total; throw e; }
    await onDrive(() => fsp.rename(part, destPath));
    return { bytes: received };
  } catch (e) {
    if (writing) await fsp.rm(part, { force: true }).catch(() => {});
    const code = (e && typeof e.code === 'string' && e.code) || (e && e.cause && typeof e.cause.code === 'string' && e.cause.code) || '';
    if (stalled) throw new Error('The download stopped: nothing arrived for a minute. Check the internet connection and try again.');
    if (e && e.short) throw new Error('The download was cut short (' + received + ' of ' + e.short + ' bytes arrived). Check the internet connection and try again.');
    if (drive && code === 'ENOSPC') throw new Error('The download stopped because the drive is full. Free some space and try again.');
    if (drive) throw new Error('The download could not be saved' + (code ? ' (' + code + ')' : '') + '. Check the drive is still plugged in and try again.');
    if (code || e instanceof TypeError) throw new Error('The download could not be completed' + (code ? ' (' + code + ')' : '') + '. Check the internet connection and try again.');
    throw e;
  } finally {
    clearTimeout(idle);
  }
}

async function downloadToFile(url, destPath, onProgress, opts) {
  return saveDownload((signal) => ((opts && opts.httpsOnly)
    ? fetchHttpsOnly(url, signal)
    : fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'TM-Toolset/1.0' }, signal })), destPath, onProgress);
}

// A downloaded tool is run as administrator later, so it is only kept when it
// came over https all the way, is complete and really is a Windows program. It
// is fetched to a ".part" file first, so a failed download never replaces or
// damages a copy that already works.
const NOT_A_PROGRAM_MSG = 'The download was not a Windows program (the site sent something else, such as a web page or a zip file), so it was not kept. Open the official website, download it yourself, then use "Add a downloaded file".';
async function downloadProgram(url, destPath, onProgress) {
  const part = destPath + '.part';
  try {
    await downloadToFile(url, part, onProgress, { httpsOnly: true });
    const size = (await fsp.stat(part)).size;
    const head = Buffer.alloc(2);
    const fd = await fsp.open(part, 'r');
    try { await fd.read(head, 0, 2, 0); } finally { await fd.close(); }
    if (size < 10240 || head[0] !== 0x4D || head[1] !== 0x5A) throw new Error(NOT_A_PROGRAM_MSG);
    const sha256 = await sha256File(part);
    try { await fsp.rename(part, destPath); } catch (e) {
      // Windows will not replace a program that is running.
      if (fs.existsSync(destPath)) throw new Error('The new copy could not replace the one already there, probably because that program is open. Close it and try again. The existing copy was not changed.');
      throw e;
    }
    return { bytes: size, sha256 };
  } catch (err) {
    try { await fsp.unlink(part); } catch { /* nothing to tidy up */ }
    throw err;
  }
}

// Salvage the first complete top-level JSON object from a string, ignoring any
// trailing junk. Lets us recover a config that an older build corrupted by
// racing writes (which produced "{...}{...}" or a half-written tail).
function recoverFirstJson(raw) {
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') { if (depth === 0) start = i; depth++; }
    else if (c === '}') { depth--; if (depth === 0 && start >= 0) { try { return JSON.parse(raw.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}

async function readConfig() {
  let raw;
  try {
    raw = await fsp.readFile(getConfigPath(), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { tools: [] };
    throw err;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // Corrupted file (older build's concurrent-write race). Back it up, then
    // recover the first valid object so licence/settings survive if possible.
    // The copy holds the same keys as tools.json, so there is only ever one
    // (a new one replaces the last) and it is removed after CORRUPT_KEEP_DAYS.
    try { await fsp.writeFile(getConfigPath() + '.corrupt', raw); } catch { /* ignore */ }
    // Also tidy cut-off writes and any dated copies older versions left behind.
    require('./stale-files').sweep(getConfigPath()).catch(() => {});
    data = recoverFirstJson(raw);
    if (data && typeof data === 'object') {
      // Write the recovered copy back only while the file still holds the
      // damaged text we read, so a save made in the meantime is never undone.
      const recovered = data;
      try {
        await withConfigLock(async () => {
          let now = null;
          try { now = await fsp.readFile(getConfigPath(), 'utf8'); } catch { /* gone: leave it */ }
          if (now === raw) await writeConfig(recovered);
        });
      } catch { /* ignore */ }
    }
    else data = { tools: [] };
  }
  if (!data || typeof data !== 'object') return { tools: [] };
  if (!Array.isArray(data.tools)) data.tools = [];
  return data;
}

// The shop name from Branding settings, or '' when none is set.
async function brandName() {
  try {
    const cfg = await readConfig();
    return String((cfg && cfg.theme && cfg.theme.brand) || '').trim();
  } catch {
    return '';
  }
}

// ---- Default name and folder for a saved export ----
// Exports default to the Documents folder of the PC being worked on, not the USB
// stick, so one customer's machine details do not build up beside another's. The
// name carries the date and time, and the ticket number when one is loaded (digits
// only, checked here). The customer's name never goes in a file name.
function exportStamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
function exportDefaultPath(base, ext, ticket) {
  const t = /^\d{1,10}$/.test(String(ticket == null ? '' : ticket)) ? '-Ticket-' + String(ticket) : '';
  const name = `${base}${t}-${exportStamp(new Date())}.${ext}`;
  try {
    return path.join(app.getPath('documents'), name);
  } catch {
    return name;
  }
}
// The customer report's Save as HTML uses this handler; only these base names
// are used, whatever the page asks for. (TM-Health-Passport is kept only so an
// old caller still gets a safe name.)
function reportBaseName(asked) {
  const s = String(asked == null ? '' : asked);
  return ['Service-Report', 'TM-Health-Passport', 'TM-Toolset-Report'].find((n) => s === n || s.startsWith(n + '-')) || 'TM-Toolset-Report';
}

// Damaged-settings copies (tools.json.corrupt, and the dated ones older
// versions wrote) hold API keys, so they are not kept for ever.
const CORRUPT_KEEP_DAYS = 30;
function pruneCorruptConfigs() {
  try {
    const file = getConfigPath();
    const dir = path.dirname(file); const base = path.basename(file) + '.corrupt';
    for (const n of fs.readdirSync(dir)) {
      if (!n.startsWith(base)) continue;
      const f = path.join(dir, n);
      try { const st = fs.lstatSync(f); if (st.isFile() && Date.now() - st.mtimeMs > CORRUPT_KEEP_DAYS * 86400000) fs.unlinkSync(f); } catch { /* try again next start */ }
    }
  } catch { /* nothing to tidy */ }
}

// Serialized atomic writes with a unique temp name, so concurrent callers can
// never clobber each other's temp file (the bug that corrupted tools.json).
// One piece of work on tools.json at a time. Work that is already inside the
// queue (a write made from within updateConfig, say) runs straight away, so
// it can never end up waiting for itself.
let _cfgWriteChain = Promise.resolve();
const _cfgHeld = new AsyncLocalStorage();
function withConfigLock(fn) {
  if (_cfgHeld.getStore()) return Promise.resolve().then(fn);
  const run = () => _cfgHeld.run(true, fn);
  const p = _cfgWriteChain.then(run, run);
  _cfgWriteChain = p.then(() => {}, () => {});
  return p;
}
async function writeConfig(config) {
  return withConfigLock(async () => {
    const file = getConfigPath();
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(config, null, 2), 'utf8');
    await fsp.rename(tmp, file);
  });
}
// Change the settings file safely: the read, the change and the write happen
// as one step, so two handlers saving at the same moment cannot drop each
// other's change. `change(cfg)` edits cfg in place; what it returns is passed
// back. Nothing is written when cfg comes out the same as it went in.
async function updateConfig(change) {
  return withConfigLock(async () => {
    const cfg = await readConfig();
    const before = JSON.stringify(cfg);
    const out = await change(cfg);
    if (JSON.stringify(cfg) !== before) await writeConfig(cfg);
    return out;
  });
}

// Let the Syncro settings store persist into the portable tools.json (so
// credentials travel on the USB stick) using the serialized atomic writer.
// Its save functions each read, change and write the file, so they run one at
// a time through the same queue.
settings.configure({
  readConfig, writeConfig, exclusive: withConfigLock,
  // Removing the Claude key: no write can be under way here (the lock is held),
  // so every copy and cut-off temporary file beside tools.json can go.
  clearCopies: () => require('./stale-files').sweep(getConfigPath(), { all: true }),
});

// Syncro agent installer link. Only the ACCOUNT-WIDE installer link is ever
// kept: a per-customer link bakes in its own customer and ignores --customerid,
// which is how PCs were once enrolled to the wrong customer. Any per-customer
// link left over from older versions (legacy `url`, entries in `links`, or
// `lastUrl`) is dropped here; `_removed` (not saved) says how many were.
function isPerCustomerLink(url) {
  try { return !!syncroAgent.linkCustomer(url); } catch { return true; } // undecidable ⇒ refuse
}
function usableAgentLink(url) {
  if (!url || typeof url !== 'string') return false;
  const p = syncroAgent.parseInstallerLink(url);
  return !!(p.ok && !p.customerId && !isPerCustomerLink(url));
}
function getAgentStore(cfg) {
  const a = (cfg.syncroAgent && typeof cfg.syncroAgent === 'object') ? cfg.syncroAgent : {};
  if (!a.links || typeof a.links !== 'object') a.links = {};
  let removed = 0;
  if (a.url) {
    if (usableAgentLink(a.url)) { if (!a.links.generic) a.links.generic = a.url; } else removed++;
    delete a.url;
  }
  for (const k of Object.keys(a.links)) {
    if (k !== 'generic' || !usableAgentLink(a.links[k])) { delete a.links[k]; removed++; }
  }
  if (a.lastUrl && !usableAgentLink(a.lastUrl)) removed++;
  a.lastUrl = a.links.generic || null;
  delete a.template; // only ever derived from per-customer links; unused
  Object.defineProperty(a, '_removed', { value: removed, enumerable: false, configurable: true });
  return a;
}
// Read the store and, if old per-customer links were dropped, save that at once.
// The read, the clean-up and the write happen inside the config lock, so a
// save made at the same moment (a new link, say) is never lost. Nothing is
// written unless old links were actually dropped.
async function loadAgentStore() {
  const out = await updateConfig((cfg) => {
    const probe = getAgentStore(JSON.parse(JSON.stringify(cfg)));
    if (!probe._removed) return { cfg, a: probe };
    const a = getAgentStore(cfg);
    cfg.syncroAgent = a;
    return { cfg, a };
  });
  if (out.a._removed) tmLog('syncro-agent', 'removed old installer link(s)', out.a._removed + ' per-customer or invalid link(s) removed', '');
  return out;
}
// The one link installs use: the account-wide link, re-checked every time.
function pickAgentLink(a) {
  const url = (a && a.links && a.links.generic) || '';
  return usableAgentLink(url) ? url : null;
}

// Point the Apple-device tool runner at the portable data dir, so installed
// libimobiledevice tools live on the USB stick and travel with it.
idevice.configure({ dataDir: getDataDir() });
// Apple device connect watcher (idevice:watch). Kept at module level so the
// window's 'closed' handler can stop it too.
let _idevTimer = null;
let _idevLast = null;
let _idevBusy = false;
function stopIdeviceWatch() {
  if (_idevTimer) { clearInterval(_idevTimer); _idevTimer = null; }
}

// ---- Driver library location (stored in the portable config) ----
async function getDriverLib() {
  try {
    const cfg = await readConfig();
    if (cfg.driverLibrary && typeof cfg.driverLibrary === 'string') return cfg.driverLibrary;
  } catch { /* ignore */ }
  return path.join(getDataDir(), 'DriverLibrary');
}

// ---- Licensing (offline signed keys + machine id + trial) ----
const TRIAL_DAYS = 14;
let _machineId = null;
function getMachineId() {
  if (_machineId) return _machineId;
  let base = '';
  try {
    const out = execFileSync(sys32('reg.exe'), ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { windowsHide: true }).toString();
    const m = /MachineGuid\s+REG_SZ\s+([\w-]+)/i.exec(out);
    if (m) base = m[1];
  } catch { /* ignore */ }
  if (!base) {
    try {
      const os = require('node:os');
      const ifs = os.networkInterfaces();
      let mac = '';
      for (const k of Object.keys(ifs)) { for (const ni of ifs[k]) { if (ni.mac && ni.mac !== '00:00:00:00:00:00' && !ni.internal) { mac = ni.mac; break; } } if (mac) break; }
      base = os.hostname() + '|' + mac;
    } catch { base = 'unknown-host'; }
  }
  const h = crypto.createHash('sha256').update('TMTS1|' + base).digest('hex').slice(0, 20).toUpperCase();
  _machineId = h.replace(/(.{5})(?=.)/g, '$1-');
  return _machineId;
}
// The licensee's e-mail never goes to the renderer in full: the screen only
// needs enough to recognise which licence is active.
function maskEmail(e) {
  const m = /^([^@\s])[^@\s]*@([^@\s]+)$/.exec(String(e || '').trim());
  return m ? m[1] + '***@' + m[2] : '';
}
async function licenseStatus() {
  const mid = getMachineId();
  const cfg = await readConfig();
  const lic = cfg.license ? licensing.verifyLicense(cfg.license) : null;
  if (lic) {
    if (lic.expires && Date.now() > Date.parse(lic.expires)) return { state: 'expired', reason: 'Licence expired on ' + lic.expires + '.', name: lic.name || '', email: maskEmail(lic.email), machineId: mid };
    // Machine binding is optional and only used for special one-off keys. Normal
    // per-user licences carry no `machine`, so they work on every PC the tech uses.
    if (lic.machine && lic.machine !== mid) return { state: 'invalid', reason: 'This licence is locked to a different machine.', machineId: mid };
    return { state: 'licensed', name: lic.name || '', email: maskEmail(lic.email), expires: lic.expires || '', seats: lic.seats || 0, machineId: mid };
  }
  let first = cfg.firstRun;
  if (!first) first = await updateConfig((c) => { if (!c.firstRun) c.firstRun = new Date().toISOString(); return c.firstRun; });
  const daysLeft = TRIAL_DAYS - Math.floor((Date.now() - Date.parse(first)) / 86400000);
  if (daysLeft > 0) return { state: 'trial', daysLeft, machineId: mid };
  return { state: 'unlicensed', reason: 'The ' + TRIAL_DAYS + '-day trial has ended.', machineId: mid };
}

// ---- Self-update from GitHub Releases (public repo, no secrets needed) ----
// Checks the latest release, and - only while licensed or on trial - downloads
// the code-only update asset, extracts it with the bundled 7za, overwrites the
// app's own source (never the bundled tool binaries), then relaunches.
const UPDATE_REPO = 'technicalmerritt/tm-toolset';
const UPDATE_BRANCH = 'main';
function cmpVer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}
async function getUpdateRepo() { try { const c = await readConfig(); return (c.updateRepo && String(c.updateRepo).trim()) || UPDATE_REPO; } catch { return UPDATE_REPO; } }
function sendUpdateProgress(m) { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:progress', m); }
async function fetchJsonFresh(repo) {
  // Prefer GitHub's contents API with the raw media type: it reflects a new
  // commit immediately (no CDN lag). Fall back to raw.githubusercontent.com if
  // the API is unreachable or rate-limited (60/hr unauthenticated is plenty for
  // a desktop app, but the fallback keeps it working regardless).
  const apiUrl = 'https://api.github.com/repos/' + repo + '/contents/update/latest.json?ref=' + UPDATE_BRANCH;
  const rawUrl = 'https://raw.githubusercontent.com/' + repo + '/' + UPDATE_BRANCH + '/update/latest.json?t=' + Date.now();
  // The 10-second limit covers reading the reply as well as getting it.
  async function get(url, accept) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'TM-Toolset', Accept: accept, 'Cache-Control': 'no-cache' } });
      if (res.status === 404) throw new Error('No update manifest published yet.');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(to); }
  }
  try { return await get(apiUrl, 'application/vnd.github.raw+json'); }
  catch (e) { if (/No update manifest/.test(e.message)) throw e; return await get(rawUrl, 'application/json'); }
}
async function checkForUpdate() {
  const repo = await getUpdateRepo();
  const man = await fetchJsonFresh(repo);
  const latest = man.version || '';
  const current = app.getVersion();
  // The payload is a versioned filename, so the raw CDN can serve it safely
  // (a new version is always a new URL that was never cached).
  const base = 'https://raw.githubusercontent.com/' + repo + '/' + UPDATE_BRANCH + '/update/';
  // Origin-pin: the code payload ALWAYS comes from this repo's raw base. We take
  // only the filename from the manifest and ignore any absolute host it carries,
  // so a tampered manifest can't redirect the download off GitHub.
  const fname = String(man.zip || '').split(/[\\/]/).pop() || '';
  const assetUrl = fname ? (base + fname.replace(/^\.?\//, '')) : '';
  return { current, latest, newer: cmpVer(latest, current) > 0, notes: String(man.notes || '').slice(0, 4000), assetUrl, assetName: 'update', sha256: String(man.sha256 || '').trim().toLowerCase(), pageUrl: man.page || ('https://github.com/' + repo + '/commits/' + UPDATE_BRANCH) };
}
async function downloadTo(url, destPath, onProgress) {
  await saveDownload((signal) => fetch(url, { headers: { 'User-Agent': 'TM-Toolset', Accept: 'application/octet-stream' }, signal }), destPath, onProgress);
}
function run7z(args, onChild) {
  return new Promise((resolve, reject) => {
    const exe = path.join(__dirname, 'drivers', 'bin', '7za.exe');
    const p = spawn(exe, args, { windowsHide: true });
    if (onChild) onChild(p);
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Extract failed (7za ' + code + '). ' + err))));
  });
}
// SHA-256 of a file on disk, lower-case hex.
function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(p);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}
// Run the bundled 7za and hand back its exit code and output, without treating code 1
// (a warning) as a failure: the storage drivers code decides which warnings it accepts.
// Output kept in memory is capped.
function run7zCode(args, onChild) {
  return new Promise((resolve, reject) => {
    const exe = path.join(__dirname, 'drivers', 'bin', '7za.exe');
    const p = spawn(exe, args, { windowsHide: true });
    if (onChild) onChild(p);
    let out = '', err = '';
    p.stdout.on('data', (d) => { if (out.length < 4 * 1048576) out += d; });
    p.stderr.on('data', (d) => { if (err.length < 65536) err += d; });
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, stdout: out, stderr: err }));
  });
}
// The bundled 7za's version from its banner ("7-Zip (a) 23.01"), read once.
let _sevenZipVersion = null;
function sevenZipVersion() {
  if (!_sevenZipVersion) {
    _sevenZipVersion = run7zCode([]).then((r) => {
      const m = /7-Zip(?: \(a\))? (\d+)\.(\d+)/.exec(String(r.stdout || '') + String(r.stderr || ''));
      return m ? { major: parseInt(m[1], 10), minor: parseInt(m[2], 10), text: m[1] + '.' + m[2] } : null;
    }, () => null);
  }
  return _sevenZipVersion;
}
// List an archive's entry paths (7za -slt) so we can refuse a zip-slip payload.
// opts.type forces the archive type (HP's SoftPaq is read as '7z').
function list7z(zipPath, opts) {
  return new Promise((resolve, reject) => {
    const exe = path.join(__dirname, 'drivers', 'bin', '7za.exe');
    const type = opts && typeof opts.type === 'string' && /^[A-Za-z0-9]{1,8}$/.test(opts.type) ? ['-t' + opts.type] : [];
    const p = spawn(exe, ['l', '-slt', ...type, zipPath], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error('List failed (7za ' + code + '). ' + err))));
  });
}
// Refuse an update archive containing absolute or parent-traversal paths.
async function assertSafeArchive(zipPath) {
  const out = await list7z(zipPath);
  // "7za l -slt" prints an archive-properties header block FIRST, and that
  // block's own "Path =" line is the absolute path of the archive itself (the
  // temp update.zip, e.g. C:\Users\...\update.zip). The real file entries only
  // begin after the long dashed separator line. We must check ONLY those — the
  // header's absolute path is not an entry, and checking it refused every single
  // update (fixed in 0.70.70; was a false positive since 0.70.62).
  let inEntries = false;
  for (const line of out.split(/\r?\n/)) {
    if (/^-{5,}\s*$/.test(line)) { inEntries = true; continue; } // header/entries divider
    if (!inEntries) continue;
    if (!line.startsWith('Path = ')) continue;
    const norm = line.slice(7).trim().replace(/\\/g, '/');
    if (!norm) continue;
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').some((seg) => seg === '..')) {
      throw new Error('The update archive contains an unsafe path (' + norm + ') and was refused.');
    }
  }
}
// Copy every file from srcDir into dstDir, but never a folder named "bin"
// (those hold the bundled tool executables, which updates must not touch).
// `skipTop` names files in srcDir itself (not in its sub-folders) to leave out.
async function copyTree(srcDir, dstDir, skipTop) {
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name === 'bin' || e.name === 'node_modules') continue;
    if (skipTop && !e.isDirectory() && skipTop.includes(e.name)) continue;
    const s = path.join(srcDir, e.name), d = path.join(dstDir, e.name);
    if (e.isDirectory()) { await fsp.mkdir(d, { recursive: true }); await copyTree(s, d); }
    else { await fsp.copyFile(s, d); }
  }
}
async function applyUpdate() {
  const st = await licenseStatus();
  if (st.state !== 'licensed' && st.state !== 'trial') return { ok: false, reason: 'Updating needs an active licence or a running trial.' };
  const appDir = app.getAppPath();
  if (/\.asar$/i.test(appDir)) return { ok: false, reason: 'This build is packed (asar) and cannot self-update in place. Use the full download.' };
  const info = await checkForUpdate();
  if (!info.newer) return { ok: false, reason: 'already-latest', info };
  if (!info.assetUrl) return { ok: false, reason: 'The latest release has no update file attached. Use the full download from the Releases page.' };
  // Fail closed: an update with no published SHA-256 checksum is refused, so the
  // app never overlays its own code with bytes it could not verify.
  if (!/^[0-9a-f]{64}$/.test(info.sha256 || '')) return { ok: false, reason: 'This update has no integrity checksum published, so it was refused for safety. Use the full download from the Releases page.' };
  // Not while something is running: the restart would cut it short.
  if (jobsRunning()) return { ok: false, reason: 'A job is still running. Wait for it to finish, then update.' };
  const tmp = path.join(app.getPath('temp'), 'tmts-update-' + Date.now());
  let installing = false;   // files are being copied over the app
  _updateBusy = true;
  try {
    await fsp.mkdir(tmp, { recursive: true });
    const zipPath = path.join(tmp, 'update.zip');
    sendUpdateProgress({ phase: 'download', pct: 0 });
    await downloadTo(info.assetUrl, zipPath, (pct, got, total) => sendUpdateProgress({ phase: 'download', pct, got, total }));
    // Verify the download matches the published checksum BEFORE touching it.
    const digest = await sha256File(zipPath);
    if (digest !== info.sha256) {
      tmLog('update', 'verify', 'hash-mismatch', info.latest + ' expected ' + info.sha256 + ' got ' + digest);
      return { ok: false, reason: 'The downloaded update failed its integrity check (checksum mismatch) and was discarded. Try again, or use the full download.' };
    }
    // Refuse a zip-slip / absolute-path archive before extracting.
    await assertSafeArchive(zipPath);
    sendUpdateProgress({ phase: 'extract', pct: -1 });
    const exDir = path.join(tmp, 'x');
    await fsp.mkdir(exDir, { recursive: true });
    await run7z(['x', zipPath, '-o' + exDir, '-y']);
    // Locate the payload root (the folder holding package.json).
    let root = exDir;
    if (!fs.existsSync(path.join(root, 'package.json'))) {
      if (fs.existsSync(path.join(exDir, 'app', 'package.json'))) root = path.join(exDir, 'app');
      else {
        const ds = (await fsp.readdir(exDir, { withFileTypes: true })).filter((d) => d.isDirectory());
        for (const d of ds) { if (fs.existsSync(path.join(exDir, d.name, 'package.json'))) { root = path.join(exDir, d.name); break; } }
      }
    }
    _updateBusy = false;
    if (jobsRunning()) return { ok: false, reason: 'A job is still running. Wait for it to finish, then update.' };
    _updateBusy = true;
    sendUpdateProgress({ phase: 'install', pct: -1 });
    // package.json carries the version number, so it goes on last: if the copy
    // stops part-way the app still reports the old version and offers the
    // update again, rather than calling a half-updated install up to date.
    installing = true;
    await copyTree(root, appDir, ['package.json']);
    if (fs.existsSync(path.join(root, 'package.json'))) await fsp.copyFile(path.join(root, 'package.json'), path.join(appDir, 'package.json'));
  } catch (e) {
    if (!installing) throw e;
    tmLog('update', 'apply', 'failed', (e && e.code) || 'error');
    return { ok: false, reason: 'The update could not be finished' + (e && e.code ? ' (' + e.code + ')' : '') + '. Check the drive has space and is still plugged in, then press Install again.' };
  } finally {
    _updateBusy = false;
    // The download and the unpacked files are removed whatever happened.
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  tmLog('update', 'applied', 'ok', info.current + ' -> ' + info.latest);
  sendUpdateProgress({ phase: 'done', pct: 100 });
  // app.exit() skips before-quit, so the monitor's reader is stopped here first.
  setTimeout(() => { try { lowSpec.shutdown(); } catch { /* ignore */ } try { pcMonitor.shutdown(); } catch { /* ignore */ } try { app.relaunch(); } catch { /* ignore */ } app.exit(0); }, 700);
  return { ok: true, info };
}

// What a backup log line may say about where it went: a drive letter or
// "network share" plus the file type. Folder names often hold a customer name.
function backupLogWhere(p) {
  const t = String(p || '');
  if (!t) return '';
  const drive = /^[A-Za-z]:/.test(t) ? t.slice(0, 2).toUpperCase() : (/^\\\\/.test(t) ? 'network share' : 'path');
  const ext = path.extname(t).toLowerCase();
  return drive + (/^\.[a-z0-9]{1,6}$/.test(ext) ? ' ' + ext : '');
}
function nasLogDetail(job, data) {
  const tk = String((job && job.ticketNumber) || '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 20);
  const bits = ['ticket ' + (tk || 'none')];
  if (data && data.resumed === true) bits.push('continued (run ' + (Number(data.runCount) || 2) + ')');
  if (data && data.totalFiles != null) bits.push(Number(data.totalFiles) + ' files');
  if (data && data.resumed === true && data.summaryKnown === true) bits.push(Number(data.runCopied) + ' copied this run');
  if (data && data.gentle === true) bits.push('gentle mode');
  if (data && Array.isArray(data.errors) && data.errors.length) bits.push(data.errors.length + ' folder error(s)');
  // How many files failed, never which: the names stay on the technician's screen.
  if (data && Number(data.failedCount) > 0) bits.push(Number(data.failedCount) + ' file(s) not copied');
  return bits.join(', ');
}

// ---- Central activity log (audit trail of what the app did) ----
function getLogsDir() { const d = path.join(getDataDir(), 'logs'); try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ } return d; }
// Privacy: the log records what the app did, not who it was done for. Callers
// pass counts, ids and short reasons; this also strips Windows account names
// from any path that slips through. Entries older than LOG_KEEP_DAYS are
// removed at start-up, and the file is capped so it cannot grow for ever.
const LOG_KEEP_DAYS = 90;
const LOG_MAX_LINES = 5000;
const SESSION_START = new Date().toISOString();
function scrubLogText(v) {
  return String(v == null ? '' : v)
    .replace(/[\r\n]+/g, ' ')
    .replace(/sk-ant-[A-Za-z0-9_-]+/gi, 'sk-ant-(removed)')   // a Claude API key
    .replace(/([\\/]Users[\\/])[^\\/|"<>\r\n]+/gi, '$1...');
}
function tmLog(category, action, status, detail) {
  try {
    const line = '[' + new Date().toISOString() + '] [' + scrubLogText(category || '') + '] ' + scrubLogText(action || '')
      + (status ? ('  ->  ' + scrubLogText(status)) : '') + (detail ? ('  |  ' + scrubLogText(detail).slice(0, 400)) : '') + '\n';
    fs.appendFileSync(path.join(getLogsDir(), 'activity.log'), line);
  } catch { /* logging must never break the app */ }
}
// Keep only recent entries. Lines without a readable date are kept only if
// they sit after a line that is being kept (they belong to it).
function pruneLogLines(lines, nowMs, keepDays, maxLines) {
  const cutoff = nowMs - keepDays * 86400000;
  const out = [];
  let keeping = false;
  for (const ln of lines) {
    if (!ln) continue;
    const m = /^\[([^\]]+)\]/.exec(ln);
    const t = m ? Date.parse(m[1]) : NaN;
    if (!Number.isNaN(t)) keeping = t >= cutoff;
    if (keeping) out.push(ln);
  }
  return out.length > maxLines ? out.slice(out.length - maxLines) : out;
}
function pruneActivityLog() {
  try {
    const f = path.join(getLogsDir(), 'activity.log');
    if (!fs.existsSync(f)) return;
    const before = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
    const after = pruneLogLines(before, Date.now(), LOG_KEEP_DAYS, LOG_MAX_LINES);
    if (after.length === before.length) return;
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, after.length ? after.join('\n') + '\n' : '');
    fs.renameSync(tmp, f);
  } catch { /* never block start-up on log housekeeping */ }
}

// A feed address typed in Settings must be https, so the list cannot be changed
// on its way here. Returns '' for "not set" and null for an address to refuse.
const FEED_HTTPS_MSG = 'The feed address must start with https://';
function httpsFeedUrl(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  try { return new URL(s).protocol === 'https:' ? s : null; } catch { return null; }
}

// ---- Recommended-tools feed: bundled list, optionally refreshed from a URL ----
async function loadToolsFeed() {
  let feed = { updated: '', tools: [] };
  try { feed = JSON.parse(fs.readFileSync(path.join(__dirname, 'tools', 'feed.json'), 'utf8')); } catch { /* ignore */ }
  let source = 'bundled';
  let url = '';
  try { const cfg = await readConfig(); if (cfg.toolsFeedUrl && typeof cfg.toolsFeedUrl === 'string') url = httpsFeedUrl(cfg.toolsFeedUrl) || ''; } catch { /* ignore */ }
  const cachePath = path.join(getDataDir(), 'tools-feed-cache.json');
  if (url) {
    try {
      // The limit covers reading the reply as well as getting it.
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 10000);
      let remote = null;
      try {
        const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'TM-Toolset' } });
        if (res.ok && /^https:/i.test(res.url || url)) remote = await res.json();
      } finally { clearTimeout(to); }
      if (remote && Array.isArray(remote.tools)) { feed = remote; source = 'remote'; try { fs.writeFileSync(cachePath, JSON.stringify(remote)); } catch { /* ignore */ } }
    } catch {
      try { if (fs.existsSync(cachePath)) { const c = JSON.parse(fs.readFileSync(cachePath, 'utf8')); if (c && Array.isArray(c.tools)) { feed = c; source = 'cache'; } } } catch { /* ignore */ }
    }
  }
  return { feed, source };
}

// ---- Microsoft 365 "What's new + training" feed: bundled, optional remote refresh ----
async function loadM365Feed() {
  let feed = { updated: '', updates: [], courses: [], resources: [] };
  try { feed = JSON.parse(fs.readFileSync(path.join(__dirname, 'm365', 'feed.json'), 'utf8')); } catch { /* ignore */ }
  let source = 'bundled';
  let url = '';
  try { const cfg = await readConfig(); if (cfg.m365FeedUrl && typeof cfg.m365FeedUrl === 'string') url = httpsFeedUrl(cfg.m365FeedUrl) || ''; } catch { /* ignore */ }
  const cachePath = path.join(getDataDir(), 'm365-feed-cache.json');
  if (url) {
    try {
      // The limit covers reading the reply as well as getting it.
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 10000);
      let remote = null;
      try {
        const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'TM-Toolset' } });
        if (res.ok && /^https:/i.test(res.url || url)) remote = await res.json();
      } finally { clearTimeout(to); }
      if (remote && Array.isArray(remote.updates)) { feed = remote; source = 'remote'; try { fs.writeFileSync(cachePath, JSON.stringify(remote)); } catch { /* ignore */ } }
    } catch {
      try { if (fs.existsSync(cachePath)) { const c = JSON.parse(fs.readFileSync(cachePath, 'utf8')); if (c && Array.isArray(c.updates)) { feed = c; source = 'cache'; } } } catch { /* ignore */ }
    }
  }
  return { feed, source };
}

// Live pull of Microsoft's own public 365 roadmap (no auth). Best-effort: if the
// tech is offline or Microsoft changes the API, we just report that and fall
// back to the curated summaries. Returns the newest items, lightly cleaned.
function stripHtml(s) { return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim(); }
async function fetchM365Roadmap() {
  const url = 'https://www.microsoft.com/releasecommunications/api/v1/m365';
  // The reply is large, so the limit (which covers reading it too) is 20 seconds.
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 20000);
  let items;
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'TM-Toolset', Accept: 'application/json' } });
    if (!res.ok) throw new Error('Roadmap API returned HTTP ' + res.status);
    items = await res.json();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('Microsoft did not send the 365 roadmap within 20 seconds. Check the internet connection and try again.');
    throw e;
  } finally { clearTimeout(to); }
  if (!Array.isArray(items)) throw new Error('Unexpected roadmap response.');
  const pickDate = (it) => it.modified || it.created || it.publicDisclosureAvailabilityDate || '';
  const out = items.map((it) => {
    const tags = Array.isArray(it.tags) ? it.tags.map((t) => (t && (t.tagName || t.name)) || '').filter(Boolean) : [];
    const products = tags.filter((t, i) => tags.indexOf(t) === i).slice(0, 6);
    const desc = stripHtml(it.description);
    return {
      id: String(it.id || it.featureId || ''),
      title: stripHtml(it.title),
      desc: desc.length > 320 ? (desc.slice(0, 317) + '...') : desc,
      status: stripHtml(it.status),
      modified: pickDate(it),
      tags: products,
      url: it.id ? ('https://www.microsoft.com/en-us/microsoft-365/roadmap?id=' + it.id) : 'https://www.microsoft.com/en-us/microsoft-365/roadmap'
    };
  }).filter((x) => x.title);
  out.sort((a, b) => Date.parse(b.modified || 0) - Date.parse(a.modified || 0));
  return out.slice(0, 20);
}

function sendDriversProgress(msg) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drivers:progress', msg);
}
async function reindexDriverLib(lib) {
  await runPowerShellScript({ scriptPath: path.join(__dirname, 'drivers', 'library.ps1'), scriptArgs: ['-Action', 'index', '-Lib', lib], timeoutMs: 1800000 }).catch(() => {});
}
// Remember which driverpack categories the tech has chosen, so the auto-update
// switch knows what to keep current ('*' = everything).
async function addPackScope(cats) {
  return updateConfig((cfg) => {
    const cur = Array.isArray(cfg.packsScope) ? cfg.packsScope : [];
    const inc = (cats || []).map((c) => ('' + c).toLowerCase());
    let next;
    if (inc.indexOf('*') >= 0 || cur.indexOf('*') >= 0) next = ['*'];
    else next = Array.from(new Set(cur.concat(inc)));
    cfg.packsScope = next;
    return next;
  });
}

// When the start-up check is switched on, look a few seconds after launch for
// packs that are newer than the library holds, and say how many there are.
// It only reads the pack list over https. It never downloads a pack, because
// that uses BitTorrent and the stick may be plugged into a customer's network.
function maybeAutoUpdatePacks() {
  setTimeout(async () => {
    try {
      const cfg = await readConfig();
      if (!cfg.packsAuto) return;
      const scope = Array.isArray(cfg.packsScope) ? cfg.packsScope : [];
      if (!scope.length) return;
      const lib = await getDriverLib();
      sendDriversProgress('Checking whether newer driverpacks are available (nothing is downloaded)…');
      const r = await driverpacks.countMissing({ lib, scope, onProgress: sendDriversProgress, onChild: (c) => { packChild = c; } });
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drivers:autoDone', { checked: r.checked, available: r.missing, added: 0 });
    } catch { /* best-effort; never blocks startup */ } finally { packChild = null; }
  }, 9000);
}

// The repairs the Repairs tab can run. Anything else is refused in main.
const REPAIR_ACTIONS = ['restorepoint', 'sfc', 'clearpending', 'dism', 'chkdsk', 'wureset', 'netreset', 'flushdns', 'cleartemp'];
// sfc.exe writes 16-bit text, which arrives with a blank between every letter
// ("W i n d o w s   R e s o u r c e"). When every second character of a line
// is a blank, drop those blanks so the line reads normally.
function unspaceWide(line) {
  const s = String(line == null ? '' : line).trim();
  if (s.length < 3) return s;
  for (let i = 1; i < s.length; i += 2) if (s[i] !== ' ') return s;
  let out = '';
  for (let i = 0; i < s.length; i += 2) out += s[i];
  return out.replace(/\s+$/, '');
}

// A BIOS dump is at most 64 MB. Refuse anything far larger before it is read
// into memory, so a disk image picked by mistake cannot freeze the window.
const BIOS_MAX_BYTES = 256 * 1024 * 1024;
function biosFileProblem(p) {
  let st;
  try { st = fs.statSync(p); } catch { return 'no-file'; }
  if (!st.isFile()) return 'no-file';
  if (st.size > BIOS_MAX_BYTES) return 'That file is too large to be a BIOS dump (' + Math.round(st.size / 1048576) + ' MB). Choose the firmware file itself.';
  return '';
}

// A file name in dir that is not already taken: "name", then "name-2", "name-3"...
// so saving never silently replaces an earlier file.
function freeFileLabel(dir, label, ext) {
  if (!fs.existsSync(path.join(dir, label + ext))) return label;
  for (let n = 2; n < 1000; n++) if (!fs.existsSync(path.join(dir, label + '-' + n + ext))) return label + '-' + n;
  return label + '-' + Date.now();
}

// ---- Microsoft Update Catalog: search + resolve direct download links ----
// Best-effort HTML scrape of the public catalog (no official API exists). The
// layout can change; failures are reported, never fatal.
// The catalogue is often slow, so it gets 30 seconds (getting and reading the page).
async function catalogSearch(query) {
  if (!query) return [];
  const url = 'https://www.catalog.update.microsoft.com/Search.aspx?q=' + encodeURIComponent(query);
  let html;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'TM-Toolset' }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error('Catalog returned HTTP ' + res.status);
    html = await res.text();
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error('The Microsoft Update Catalog did not answer within 30 seconds. Check the internet connection and try again; the catalogue is sometimes slow, so try again in a few minutes if it keeps happening.');
    throw e;
  }
  const out = [];
  const seen = new Set();
  // The catalogue page writes these ids in single quotes; accept either kind.
  const re = /id=["']([0-9a-fA-F-]{36})_link["'][^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const title = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (title) out.push({ id, title });
  }
  return out;
}

function expandCab(cab, dir) {
  return new Promise((resolve, reject) => {
    const c = spawn(sys32('expand.exe'), ['-F:*', cab, dir], { windowsHide: true });
    c.on('error', reject);
    c.on('close', (code) => (code === 0 ? resolve() : reject(new Error('expand exit ' + code))));
  });
}

// A catalogue download is installed as a driver later, so it is only fetched
// from a Microsoft address and only over https. Returns '' for anything else.
function catalogFileUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return ''; }
  if (u.protocol === 'http:' && !u.port) u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
  return /(^|\.)(windowsupdate\.com|microsoft\.com)$/.test(u.hostname.toLowerCase()) ? u.href : '';
}

async function catalogDownload(id, title, lib, onProgress) {
  const body = 'updateIDs=' + encodeURIComponent(JSON.stringify([{ size: 0, languages: '', uidInfo: id, updateID: id }]));
  let txt;
  try {
    const res = await fetch('https://www.catalog.update.microsoft.com/DownloadDialog.aspx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'TM-Toolset' },
      body,
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error('Download dialog HTTP ' + res.status);
    txt = await res.text();
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error('The Microsoft Update Catalog did not answer within 30 seconds. Check the internet connection and try again; the catalogue is sometimes slow, so try again in a few minutes if it keeps happening.');
    throw e;
  }
  const urls = [];
  const seen = new Set();
  const re = /(https?:\/\/[^'"\s]+\.(?:cab|exe|msi|msu|zip))/gi;
  let m;
  let found = 0;
  while ((m = re.exec(txt)) !== null) {
    found++;
    const safeUrl = catalogFileUrl(m[1]);
    if (safeUrl && !seen.has(safeUrl)) { seen.add(safeUrl); urls.push(safeUrl); }
  }
  if (!found) throw new Error('No download link found (the catalog layout may have changed).');
  if (!urls.length) throw new Error('The catalogue only offered downloads from addresses that are not Microsoft\'s, so nothing was downloaded.');
  const safe = (title || id).replace(/[^\w.() -]+/g, '_').slice(0, 80).trim() || id;
  const destDir = path.join(lib, 'catalog_' + safe);
  await fsp.mkdir(destDir, { recursive: true });
  const files = [];
  for (const u of urls) {
    const fname = (decodeURIComponent(u.split('/').pop().split('?')[0]) || 'driver.bin').replace(/[^\w.() -]+/g, '_');
    const dest = path.join(destDir, fname);
    if (onProgress) onProgress('Downloading ' + fname + ' …');
    await downloadToFile(u, dest, (pct) => { if (onProgress && pct >= 0 && pct % 10 === 0) onProgress('Downloading ' + fname + ' … ' + pct + '%'); }, { httpsOnly: true });
    files.push(dest);
    if (/\.cab$/i.test(dest)) {
      if (onProgress) onProgress('Expanding ' + fname + ' …');
      await expandCab(dest, destDir).catch(() => {});
    }
  }
  return { destDir, files };
}

function sanitizeTool(input) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    id: str(input.id) || crypto.randomUUID(),
    name: str(input.name),
    description: str(input.description),
    path: str(input.path),
    args: str(input.args),
    cwd: str(input.cwd),
    category: str(input.category),
  };
}

// ---- My Tools: what may be launched ----
// Every tool runs with the app's administrator rights, so main decides what is
// approved, not the page. A tool is approved when main added it itself (a
// download or an imported file) or after the technician says yes to a question
// that main shows. The approval covers the program, its arguments and its
// folder; change any of them and the question is asked again. The drive letter
// is left out because a USB stick gets a different letter on each PC.
function toolKeyPath(p) {
  return String(p || '').replace(/^[A-Za-z]:/, '').replace(/\//g, '\\').toLowerCase();
}
function toolApproval(tool) {
  return crypto.createHash('sha256')
    .update(toolKeyPath(tool && tool.path) + '\n' + String((tool && tool.args) || '') + '\n' + toolKeyPath(tool && tool.cwd))
    .digest('hex');
}
// A tool kept in the stick's data folder is found again when the stick has a
// different drive letter (or the folder was moved with the app).
function resolveToolPath(p) {
  const s = String(p || '');
  if (!s || fs.existsSync(s)) return s;
  const marker = '\\tm-toolset-data\\';
  const i = s.toLowerCase().indexOf(marker);
  if (i < 0) return s;
  const alt = path.join(getDataDir(), s.slice(i + marker.length));
  return fs.existsSync(alt) ? alt : s;
}
const toolForRenderer = (t) => { const o = Object.assign({}, t); delete o.approved; return o; };

// Split an argument string into argv, honouring double quotes.
function parseArgs(argString) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(argString)) !== null) {
    out.push(m[1] !== undefined ? m[1] : m[2]);
  }
  return out;
}

// ---- App icon (window + taskbar), can follow the theme or a custom pick ----
// value: '' or 'default' = the bundled TM icon; 'oaklands' = bundled tree icon;
// a data: URL = a custom image; anything else = a path under src/.
function resolveAppIcon(value) {
  try {
    if (!value || value === 'default') return nativeImage.createFromPath(path.join(__dirname, '..', 'icon.png'));
    if (value === 'oaklands') return nativeImage.createFromPath(path.join(__dirname, '..', 'icons', 'oaklands-icon.png'));
    if (/^data:/i.test(value)) return nativeImage.createFromDataURL(value);
    return nativeImage.createFromPath(path.join(__dirname, '..', value));
  } catch { return null; }
}
function applyAppIcon(value) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const img = resolveAppIcon(value);
  if (img && !img.isEmpty()) { try { mainWindow.setIcon(img); } catch { /* ignore */ } }
}

// What the page may be granted. 'media' covers both the microphone and the
// camera, so look at which one is being asked for: only a microphone-only
// request from the main window is allowed (voice memos in Feedback). 'serial'
// is the USB-C power meter in Board Repair.
function permissionAllowed(permission, details, fromMainWindow) {
  if (permission === 'serial') return true;
  if (permission !== 'media' || !fromMainWindow) return false;
  const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
  return types.length === 1 && types[0] === 'audio';
}
function permissionCheckAllowed(permission, details) {
  if (permission === 'serial') return true;
  return permission === 'media' && !!details && details.mediaType === 'audio';
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 760,
    minWidth: 820,
    minHeight: 540,
    backgroundColor: '#0e1b33',
    show: false,
    title: 'TM Toolset',
    icon: path.join(__dirname, '..', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // No spellcheck: this is a technician tool whose inputs are ticket
      // numbers, paths and keys, so the red squiggles are noise — and skipping
      // it avoids loading spellcheck dictionaries at window creation.
      spellcheck: false,
    },
  });

  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // PC monitor: starts after the window is shown, pauses while it is minimised. Never throws.
  try { pcMonitor.attachWindow(mainWindow); } catch { /* the app starts without the monitor */ }
  // Apply the saved per-theme app icon (window + taskbar) once we have a window.
  readConfig().then((cfg) => { const icon = themeClean.cleanAppIcon(cfg.theme && cfg.theme.appIcon); if (icon) applyAppIcon(icon); }).catch(() => {});
  // Closing while a job runs (a backup, a format, a download) would leave it
  // unfinished or carrying on unseen, so ask first, in a window of main's own.
  mainWindow.on('close', (e) => {
    if (!jobsRunning()) return;
    let choice = 0;
    try {
      choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning', buttons: ['Keep TM Toolset open', 'Close anyway'], defaultId: 0, cancelId: 0, noLink: true,
        title: 'TM Toolset', message: 'A job is still running. Close anyway?',
        detail: 'If you close now the job may be left half done, or carry on in the background with nothing to show its progress or result. It is safer to wait for it to finish.',
      });
    } catch { choice = 1; }   // the question could not be shown: never trap the window open
    if (choice !== 1) e.preventDefault();
    else tmLog('app', 'closed while a job was running', 'confirmed', '');
  });
  mainWindow.on('closed', () => {
    try { gpu.stopGpuLive(); } catch { /* ignore */ }
    try { require('./thermal/load').stopAll('closed'); } catch { /* ignore */ }
    stopIdeviceWatch();
    mainWindow = null;
  });
  // If the page crashes it can't ask us to stop, so the live GPU monitor is
  // stopped from this side too. (A reload is covered by the page's own
  // beforeunload handler, and by its stop call when the GPU tab loads again.)
  mainWindow.webContents.on('render-process-gone', () => {
    try { gpu.stopGpuLive(); } catch { /* ignore */ }
    try { require('./thermal/load').stopAll('closed'); } catch { /* ignore */ }
  });

  // Open any target=_blank / external links in the system browser, never in-app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Lock top-frame navigation to our own local page. The app is a single local
  // file:// page driven entirely by JS (panels show/hide; no full navigations,
  // no location changes, the only form is preventDefaulted). Without this guard,
  // any link, injected markup, redirect or form submit that navigated the main
  // frame to a remote origin would RELOAD THE PRIVILEGED WINDOW WITH PRELOAD
  // ATTACHED, handing that page the full IPC surface (launcher.launch spawns an
  // executable as the — often elevated — app user). So allow navigation only
  // within our renderer directory and send anything else to the system browser.
  const rendererBase = pathToFileURL(path.join(__dirname, '..', 'renderer') + path.sep).href.toLowerCase();
  const guardNavigation = (e, url) => {
    if (typeof url === 'string' && url.toLowerCase().startsWith(rendererBase)) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  };
  mainWindow.webContents.on('will-navigate', guardNavigation);
  mainWindow.webContents.on('will-redirect', guardNavigation);

  // Allow the microphone only (for the Feedback tab's voice memos), and only
  // for the main window. The camera and everything else are refused.
  try {
    mainWindow.webContents.session.setPermissionRequestHandler((wc, permission, cb, details) => {
      cb(permissionAllowed(permission, details, !!mainWindow && !mainWindow.isDestroyed() && wc === mainWindow.webContents));
    });
  } catch { /* ignore */ }

  // Web Serial for the PLD USB-C power meter (Board Repair > Power Signatures).
  try {
    const ses = mainWindow.webContents.session;
    ses.setPermissionCheckHandler((_wc, permission, _origin, details) => permissionCheckAllowed(permission, details));
    ses.setDevicePermissionHandler((d) => d.deviceType === 'serial');
    ses.on('select-serial-port', (event, portList, _wc, callback) => {
      event.preventDefault();
      serialSelectCb = callback;
      const list = (portList || []).map((p) => ({ id: p.portId, name: p.portName || '', display: p.displayName || p.portName || ('Port ' + p.portId), vendorId: p.vendorId, productId: p.productId }));
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('power:ports', list);
    });
  } catch { /* ignore */ }
}

function registerIpc() {
  ipcMain.handle('tools:list', async () => {
    // Heal entries whose stick changed drive letter since they were added.
    // The read, the healing and the write are one step in the config lock.
    const heal = (config) => {
      for (const t of config.tools) {
        const np = resolveToolPath(t.path);
        if (np !== t.path) t.path = np;
        if (t.cwd) { const nc = resolveToolPath(t.cwd); if (nc !== t.cwd) t.cwd = nc; }
      }
      return config.tools.map(toolForRenderer);
    };
    try {
      return await updateConfig(heal);
    } catch {
      // The healed paths could not be saved: shown paths are still right for this run.
      return heal(await readConfig());
    }
  });
  ipcMain.handle('tools:save', async (_evt, toolInput) => {
    try {
      const tool = sanitizeTool(toolInput || {});
      if (!tool.name) return { ok: false, error: 'Give the tool a name.' };
      if (!tool.path) return { ok: false, error: 'Choose the program to run.' };
      await updateConfig((config) => {
        const idx = config.tools.findIndex((t) => t.id === tool.id);
        // An approval is never taken from the page. It is kept only when the
        // program, arguments and folder are exactly what was approved before.
        const prev = idx >= 0 ? config.tools[idx] : null;
        if (prev && prev.approved && prev.approved === toolApproval(tool)) tool.approved = prev.approved;
        if (idx >= 0) config.tools[idx] = tool;
        else config.tools.push(tool);
      });
      return { ok: true, data: toolForRenderer(tool) };
    } catch (err) {
      return { ok: false, error: 'The tool could not be saved on the USB stick. ' + ((err && err.message) || '') };
    }
  });
  ipcMain.handle('tools:delete', async (_evt, id) => {
    await updateConfig((config) => {
      config.tools = config.tools.filter((t) => t.id !== id);
    });
    return true;
  });

  ipcMain.handle('tools:launch', async (_evt, id) => {
    try {
      const config = await readConfig();
      const tool = config.tools.find((t) => t.id === id);
      if (!tool) return { ok: false, error: 'That tool is no longer in the list.' };
      const fixed = resolveToolPath(tool.path);
      let dirty = false;
      if (fixed !== tool.path) { tool.path = fixed; dirty = true; }
      if (!tool.path || !fs.existsSync(tool.path)) {
        return { ok: false, error: 'The program could not be found: ' + tool.path + '. Edit the tool and choose the program again.' };
      }
      if (tool.approved !== toolApproval(tool)) {
        const r = await dialog.showMessageBox(mainWindow, {
          type: 'question', buttons: ['Cancel', 'Run it'], defaultId: 0, cancelId: 0, noLink: true,
          title: 'TM Toolset',
          message: 'Run this program as administrator?',
          detail: tool.path + (tool.args ? '\nwith: ' + tool.args : '') +
            '\n\nTM Toolset has not run this program with these settings before. You are only asked once for each tool.',
        });
        if (!r || r.response !== 1) return { ok: false, cancelled: true };
        tool.approved = toolApproval(tool); dirty = true;
      }
      // The question above can stay open a long time, so the lock is not held
      // while it is asked. The change is saved against the file as it is now,
      // and only to the same tool with the same program, arguments and folder.
      if (dirty) {
        const savedPath = tool.path; const approved = tool.approved;
        try {
          await updateConfig((cfg) => {
            const t = cfg.tools.find((x) => x.id === id);
            if (!t) return;
            if (resolveToolPath(t.path) !== savedPath) return;
            t.path = savedPath;
            if (approved && toolApproval(t) === approved) t.approved = approved;
          });
        } catch { /* still launch; the question is asked again next time */ }
      }
      const cwd = tool.cwd && fs.existsSync(tool.cwd) ? tool.cwd : path.dirname(tool.path);
      const argv = parseArgs(tool.args);
      const ext = path.extname(tool.path).toLowerCase();
      // Scripts and installers are not programs Windows can start directly.
      if ((ext === '.bat' || ext === '.cmd' || ext === '.msi') && !argv.length) {
        const msg = await shell.openPath(tool.path);
        return msg ? { ok: false, error: 'Windows could not open it: ' + msg } : { ok: true };
      }
      let file = tool.path; let args = argv;
      if (ext === '.bat' || ext === '.cmd') {
        if (argv.some((x) => /["&|<>^%]/.test(x))) return { ok: false, error: 'Arguments for a .bat or .cmd tool cannot contain any of these characters: " & | < > ^ %' };
        file = sys32('cmd.exe'); args = ['/d', '/c', tool.path, ...argv];
      } else if (ext === '.msi') {
        file = sys32('msiexec.exe'); args = ['/i', tool.path, ...argv];
      }
      const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore', shell: false });
      child.on('error', (err) => {
        if (mainWindow) mainWindow.webContents.send('tools:launch-error', { id, message: 'The program could not be started: ' + err.message });
      });
      child.unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: 'The program could not be started: ' + ((err && err.message) || 'unknown error') };
    }
  });
  ipcMain.handle('dialog:pickExe', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select tool executable',
      properties: ['openFile'],
      filters: [
        { name: 'Executables', extensions: ['exe', 'bat', 'cmd', 'com'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:pickFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select working directory',
      properties: ['openDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // Where the portable data lives + whether it is next to the exe (USB-portable).
  ipcMain.handle('tools:dataInfo', async () => {
    const dir = getDataDir();
    let portable = false;
    try { portable = path.dirname(dir) === path.dirname(process.execPath); } catch { /* ignore */ }
    return { dir, toolkit: getToolkitDir(), portable };
  });

  // Download a recommended tool directly. dest: 'usb' (into the toolkit + add to
  // My Tools) or 'pc' (into the Downloads folder).
  // Files being downloaded now. Two downloads of the same file would write the
  // same working file and race on the rename.
  const toolDownloadsRunning = new Set();
  ipcMain.handle('tools:download', async (_evt, args) => {
    const id = String((args && args.id) || '');
    const name = String((args && args.name) || id);
    const dest = (args && args.dest) === 'pc' ? 'pc' : 'usb';
    const onProgress = (pct, received, total) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tools:download-progress', { id, pct, received, total });
    };
    try {
      const { url, file } = await resolveDownload(id);
      const safe = name.replace(/[^\w.() -]+/g, '_').trim() || id;
      let destPath;
      if (dest === 'usb') {
        destPath = path.join(getToolkitDir(), safe, file);
      } else {
        destPath = path.join(app.getPath('downloads'), file);
      }
      const runKey = destPath.toLowerCase();
      if (toolDownloadsRunning.has(runKey)) return { ok: false, error: 'This tool is already downloading. Wait for it to finish.' };
      toolDownloadsRunning.add(runKey);
      let got;
      try { got = await downloadProgram(url, destPath, onProgress); }
      finally { toolDownloadsRunning.delete(runKey); }
      tmLog('tools', 'download', 'ok', file + ', ' + got.bytes + ' bytes, sha256 ' + got.sha256);
      let tool = null;
      if (dest === 'usb') {
        // replace an existing entry with the same name, else add
        tool = sanitizeTool({ name, path: destPath, category: 'Downloaded tools' });
        tool.approved = toolApproval(tool); // main fetched it from the built-in list
        await updateConfig((config) => {
          if (!Array.isArray(config.tools)) config.tools = [];
          config.tools = config.tools.filter((t) => (t.path || '').toLowerCase() !== destPath.toLowerCase());
          config.tools.push(tool);
        });
      }
      return { ok: true, dest, path: destPath, bytes: got.bytes, sha256: got.sha256, tool: tool ? toolForRenderer(tool) : null, portable: path.dirname(getDataDir()) === path.dirname(process.execPath) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // Copy a file the user already downloaded into the portable toolkit + add it.
  ipcMain.handle('tools:importFile', async (_evt, args) => {
    const name = String((args && args.name) || '').trim();
    try {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose the downloaded tool to add',
        properties: ['openFile'],
        filters: [{ name: 'Programs', extensions: ['exe', 'bat', 'cmd', 'com', 'msi'] }, { name: 'All files', extensions: ['*'] }],
      });
      if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true };
      const src = picked.filePaths[0];
      const base = path.basename(src);
      const label = name || base.replace(/\.[^.]+$/, '');
      const safe = label.replace(/[^\w.() -]+/g, '_').trim() || 'tool';
      const destPath = path.join(getToolkitDir(), safe, base);
      await fsp.mkdir(path.dirname(destPath), { recursive: true });
      await fsp.copyFile(src, destPath);
      const tool = sanitizeTool({ name: label, path: destPath, category: 'Downloaded tools' });
      tool.approved = toolApproval(tool); // the technician chose this file in main's own file dialog
      await updateConfig((config) => {
        config.tools = config.tools.filter((t) => (t.path || '').toLowerCase() !== destPath.toLowerCase());
        config.tools.push(tool);
      });
      return { ok: true, path: destPath, tool: toolForRenderer(tool) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Recommended-tools dynamic feed ----
  ipcMain.handle('tools:feed', async () => {
    try {
      const { feed, source } = await loadToolsFeed();
      const tools = Array.isArray(feed.tools) ? feed.tools : [];
      const allIds = tools.map((t) => String(t.id)).filter(Boolean);
      // first run: seed, nothing "new"
      const newIds = await updateConfig((cfg) => {
        if (!Array.isArray(cfg.seenToolIds)) { cfg.seenToolIds = allIds; return []; }
        return allIds.filter((id) => cfg.seenToolIds.indexOf(id) < 0);
      });
      return { ok: true, tools, updated: feed.updated || '', source, newIds };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('tools:markSeen', async (_evt, args) => {
    const ids = Array.isArray(args && args.ids) ? args.ids.map(String) : [];
    await updateConfig((cfg) => {
      const seen = Array.isArray(cfg.seenToolIds) ? cfg.seenToolIds : [];
      cfg.seenToolIds = Array.from(new Set(seen.concat(ids)));
    });
    return { ok: true };
  });
  // ---- White-label theme (brand + colours + logo) ----
  // The theme is checked field by field on the way in and on the way out
  // (theme-clean.js): the logo is later placed in the customer report, so a
  // value the app could not have made itself is dropped, not stored.
  ipcMain.handle('theme:get', safe(async () => { const cfg = await readConfig(); return { theme: themeClean.cleanTheme(cfg.theme) }; }));
  ipcMain.handle('theme:set', safe(async (_evt, args) => {
    try {
      await updateConfig((cfg) => { cfg.theme = themeClean.cleanTheme(args && args.theme); });
      return { ok: true };
    } catch { return { ok: false, error: 'The branding could not be saved to tools.json. Check the USB stick is not full or write-protected.' }; }
  }));
  // Apply an app icon (window + taskbar) live when the theme changes.
  ipcMain.handle('theme:appIcon', async (_evt, args) => { applyAppIcon(themeClean.cleanAppIcon(args && args.value)); return { ok: true }; });
  // Let the user choose a custom app icon image; returned as a PNG data URL.
  ipcMain.handle('theme:pickAppIcon', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose an app icon', properties: ['openFile'], filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'ico', 'bmp', 'gif', 'webp'] }] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    try {
      const img = nativeImage.createFromPath(r.filePaths[0]);
      if (img.isEmpty()) return { ok: false, error: 'bad-image' };
      // Normalise to a 256px square PNG so it behaves as an icon everywhere.
      const resized = img.resize({ width: 256, height: 256, quality: 'best' });
      return { ok: true, data: resized.toDataURL() };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('theme:pickLogo', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a logo image', properties: ['openFile'], filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp'] }] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    try {
      const p = r.filePaths[0];
      const buf = await fsp.readFile(p);
      if (buf.length > 2 * 1024 * 1024) return { ok: false, error: 'too-big' };
      const ext = path.extname(p).slice(1).toLowerCase();
      const mime = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' ? 'image/jpeg' : 'image/' + ext);
      return { ok: true, data: 'data:' + mime + ';base64,' + buf.toString('base64') };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('tools:getFeedUrl', async () => { const cfg = await readConfig(); return { url: cfg.toolsFeedUrl || '' }; });
  ipcMain.handle('tools:setFeedUrl', async (_evt, args) => {
    const url = httpsFeedUrl(args && args.url);
    if (url === null) return { ok: false, error: FEED_HTTPS_MSG };
    await updateConfig((cfg) => { cfg.toolsFeedUrl = url; }); return { ok: true };
  });

  // ---- Microsoft 365: what's new (curated) + training + live roadmap ----
  ipcMain.handle('m365:feed', async () => {
    try {
      const { feed, source } = await loadM365Feed();
      const updates = Array.isArray(feed.updates) ? feed.updates : [];
      const allIds = updates.map((u) => String(u.id)).filter(Boolean);
      const newIds = await updateConfig((cfg) => {
        if (!Array.isArray(cfg.seenM365Ids)) { cfg.seenM365Ids = allIds; return []; }
        return allIds.filter((id) => cfg.seenM365Ids.indexOf(id) < 0);
      });
      return { ok: true, updates, courses: Array.isArray(feed.courses) ? feed.courses : [], resources: Array.isArray(feed.resources) ? feed.resources : [], updated: feed.updated || '', note: feed.note || '', source, newIds };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('m365:markSeen', async (_evt, args) => {
    const ids = Array.isArray(args && args.ids) ? args.ids.map(String) : [];
    await updateConfig((cfg) => {
      const seen = Array.isArray(cfg.seenM365Ids) ? cfg.seenM365Ids : [];
      cfg.seenM365Ids = Array.from(new Set(seen.concat(ids)));
    });
    return { ok: true };
  });
  ipcMain.handle('m365:roadmap', async () => {
    try { return { ok: true, items: await fetchM365Roadmap() }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('m365:getFeedUrl', async () => { const cfg = await readConfig(); return { url: cfg.m365FeedUrl || '' }; });
  ipcMain.handle('m365:setFeedUrl', async (_evt, args) => {
    const url = httpsFeedUrl(args && args.url);
    if (url === null) return { ok: false, error: FEED_HTTPS_MSG };
    await updateConfig((cfg) => { cfg.m365FeedUrl = url; }); return { ok: true };
  });

  // ---- Feedback log: bugs/ideas the tech jots down, batched for review later ----
  // Every change goes through feedback-store.js, one at a time and written atomically,
  // shared with Settings > Data on this stick (stickdata.js), so a note added during a
  // delete cannot bring deleted notes back and two quick adds cannot lose one.
  const feedbackStore = require('./feedback-store');
  ipcMain.handle('feedback:list', async () => { const d = await feedbackStore.read(getDataDir()); return { ok: true, items: Array.isArray(d.items) ? d.items : [] }; });
  ipcMain.handle('feedback:add', async (_evt, args) => {
    const r = await feedbackStore.add(getDataDir(), args);
    if (r.ok) tmLog('feedback', 'added', 'ok', r.item.type === 'bug' ? 'bug' : 'idea');
    return r;
  });
  ipcMain.handle('feedback:update', async (_evt, args) => feedbackStore.update(getDataDir(), args));
  // Confine a renderer-supplied audio path to the feedback-audio directory AND
  // to a .webm file, so a tampered feedback.json / compromised renderer can't
  // make this Administrator process delete or open an arbitrary file. Returns
  // the safe absolute path, or null if it escapes the sandbox.
  function safeFeedbackAudioPath(p) {
    try {
      const dir = path.resolve(path.join(getDataDir(), 'feedback-audio'));
      const full = path.resolve(String(p || ''));
      if (full !== dir && !full.startsWith(dir + path.sep)) return null;
      if (path.extname(full).toLowerCase() !== '.webm') return null;
      return full;
    } catch { return null; }
  }
  ipcMain.handle('feedback:remove', async (_evt, args) => {
    const r = await feedbackStore.remove(getDataDir(), args);
    // Best-effort: drop any linked voice memo, but only a real .webm inside the
    // feedback-audio folder (never an arbitrary renderer-supplied path).
    const safe = safeFeedbackAudioPath(args && args.audioPath);
    if (safe) { try { await fsp.unlink(safe); } catch { /* ignore */ } }
    return { ok: true, removed: r.removed };
  });
  ipcMain.handle('feedback:saveAudio', async (_evt, args) => {
    try {
      const dir = path.join(getDataDir(), 'feedback-audio');
      await fsp.mkdir(dir, { recursive: true });
      const b64 = String((args && args.data) || '').replace(/^data:[^,]*,/, '');
      const name = 'memo-' + Date.now() + '.webm';
      const full = path.join(dir, name);
      await fsp.writeFile(full, Buffer.from(b64, 'base64'));
      return { ok: true, path: full };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('feedback:playAudio', async (_evt, args) => {
    // Only ever hand the OS a confined .webm from the feedback-audio folder, so
    // a tampered path can't launch an arbitrary .exe/.bat/.lnk with admin rights.
    const safe = safeFeedbackAudioPath(args && args.path);
    if (safe && fs.existsSync(safe)) { shell.openPath(safe); return { ok: true }; }
    return { ok: false, error: 'bad-target' };
  });
  ipcMain.handle('feedback:openDir', async () => { shell.openPath(getDataDir()); return { ok: true }; });

  ipcMain.handle('config:reveal', async () => {
    const file = getConfigPath();
    // Ensure the file exists so the OS can highlight it.
    await withConfigLock(async () => { if (!fs.existsSync(file)) await writeConfig(await readConfig()); });
    shell.showItemInFolder(file);
    return true;
  });

  // ---- Issue Scanner ----
  ipcMain.handle('scan:run', async () => {
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('scan:progress', msg);
    };
    try {
      const result = await scanner.runScan(onProgress);
      return { ok: true, result };
    } catch (err) {
      return {
        ok: false,
        cancelled: !!(err && err.cancelled),
        code: (err && err.code) || '', // 'winpe' when refused in TM Rescue
        error: (err && err.message) || String(err),
        detail: (err && err.detail) || '',
      };
    }
  });

  ipcMain.handle('scan:cancel', async () => {
    try {
      return { ok: true, data: { cancelled: !!scanner.cancel() } };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // The report is built from main's own copy of the last scan, never from an
  // object the page sends. The page only says which ticket is loaded.
  ipcMain.handle('scan:export', async (_evt, opts) => {
    try {
      const result = scanner.getLastResult();
      if (!result) return { ok: false, error: 'There is no scan to export yet. Run a scan first, then export the report.' };
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Save health report',
        defaultPath: exportDefaultPath('TM-Toolset-Health-Report', 'html', opts && opts.ticket),
        filters: [{ name: 'HTML report', extensions: ['html'] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
      await fsp.writeFile(res.filePath, scanner.buildHtmlReport(result, await brandName()), 'utf8');
      return { ok: true, data: { path: res.filePath } };
    } catch (err) {
      return { ok: false, error: 'The report could not be saved (' + ((err && err.message) || String(err)) + '). Choose another folder and try again.' };
    }
  });

  // ---- Information (system inventory) ----
  ipcMain.handle('inform:run', async () => {
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('inform:progress', msg);
    };
    try {
      const data = await inform.runInform(onProgress);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // Fast pass: hardware/OS only, so the tab can paint specs immediately while
  // the full run fills in programs/security/network/history.
  ipcMain.handle('inform:runFast', async () => {
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('inform:progress', msg);
    };
    try {
      const data = await inform.runInformFast(onProgress);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- GPU toolkit ----
  ipcMain.handle('gpu:read', async () => {
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('gpu:progress', msg);
    };
    try {
      const data = await gpu.readGpu(onProgress);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // Live GPU sensors (Phase 2). Streams one sample per tick to the renderer
  // over 'gpu:sample' until stopped (or the window closes). READ-ONLY.
  ipcMain.handle('gpu:liveStart', (_evt, opts) => {
    const intervalMs = (opts && Number(opts.intervalMs)) || 2000;
    try {
      const child = gpu.startGpuLive({
        intervalMs,
        onSample: (sample) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('gpu:sample', sample);
        },
        onError: (msg) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('gpu:sample', { ok: false, error: msg });
        },
      });
      if (!child) return { ok: false, error: 'Could not start live monitoring.' };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  ipcMain.handle('gpu:liveStop', () => {
    try { gpu.stopGpuLive(); return { ok: true }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('inform:export', async (_evt, data, opts) => {
    try {
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Export system information',
        defaultPath: exportDefaultPath('TM-Toolset-System-Info', 'txt', opts && opts.ticket),
        filters: [{ name: 'Text file', extensions: ['txt'] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
      // Plain text only, and without the personal details (see buildTextReport).
      await fsp.writeFile(res.filePath, inform.buildTextReport(data), 'utf8');
      return { ok: true, data: { path: res.filePath } };
    } catch (err) {
      return { ok: false, error: 'The file could not be saved (' + ((err && err.message) || String(err)) + '). Choose another folder and try again.' };
    }
  });

  // ---- Open a whitelisted Windows location / doc link from a finding ----
  ipcMain.handle('action:open', async (_evt, token) => actions.openToken(String(token || '')));
  ipcMain.handle('action:openUrl', async (_evt, url) => actions.openUrl(String(url || '')));

  // ---- Boot drive: the Windows installers (ISOs) on the stick, or in a library on a PC ----
  // The installer library is read-only towards drives: nothing in it formats or
  // repartitions anything. Files are only ever written inside the boot folder, and only
  // *.iso files that are really in its Windows folder can be removed. Making a boot
  // stick (further down) is the one exception, with its own guards.
  const bootSend = (payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bootdrive:progress', payload); };
  const bootFail = (err) => ({ ok: false, error: String((err && err.message) || err).slice(0, 400) });
  const gbText = (n) => (Math.round((n / 1073741824) * 10) / 10) + ' GB';
  let bootJob = null;     // { cancelled, child, mounted, src } while an ISO is being checked or copied
  isBootBusy = () => !!bootJob;
  let bootBase = null;    // memoised: where the app is running from (drive detection is slow)
  let bootLock = Promise.resolve();
  // One manifest change at a time, so two handlers can't overwrite each other's update.
  const withManifest = (fn) => { const run = bootLock.then(fn, fn); bootLock = run.catch(() => {}); return run; };

  async function bootContext(fresh) {
    if (!bootBase || fresh) {
      const letter = (path.parse(process.execPath).root || 'C:\\').charAt(0);
      let drive = null;
      try {
        const d = await runPowerShellScript({ scriptPath: path.join(__dirname, 'bootdrive', 'context.ps1'), scriptArgs: ['-Letter', /^[A-Za-z]$/.test(letter) ? letter : 'C'], timeoutMs: 60000 });
        if (d && d.ok) drive = d;
      } catch { /* treated as "running from a PC" */ }
      bootBase = { drive, onStick: !!(drive && drive.disk && drive.disk.isUsb && !drive.disk.isSystem) };
    }
    const { drive, onStick } = bootBase;
    let dir; let chosen = false;
    if (onStick) dir = path.join(drive.letter + ':\\', 'TM-Boot');
    else {
      const cfg = await readConfig();
      const want = typeof cfg.bootLibraryDir === 'string' ? cfg.bootLibraryDir : '';
      chosen = !!want && !bootdrive.libraryDirProblem(want);
      dir = chosen ? path.resolve(want) : path.join(getDataDir(), 'Boot-Library');
    }
    // Space and reachability change, so they are read every time. A folder the
    // technician chose is never re-created here: if its drive is unplugged and the
    // letter now belongs to another drive, nothing must be written to that drive.
    let space = null; let dirError = false;
    try {
      if (chosen) { const st = await fsp.stat(bootdrive.isoDir(dir)); if (!st.isDirectory()) throw new Error('not a folder'); }
      else await fsp.mkdir(bootdrive.isoDir(dir), { recursive: true });
      const s = await fsp.statfs(dir);
      space = { freeGB: Math.round((Number(s.bavail) * Number(s.bsize) / 1073741824) * 10) / 10, sizeGB: Math.round((Number(s.blocks) * Number(s.bsize) / 1073741824) * 10) / 10 };
    } catch { dirError = true; }
    return { mode: onStick ? 'stick' : 'pc', dir, drive, space, dirError, ventoy: { detected: !!(onStick && drive.ventoy && drive.ventoy.detected) } };
  }
  const bootCache = () => path.join(getDataDir(), 'bootdrive-cache.json');
  const bootUnreachable = (ctx) => new Error('The folder ' + ctx.dir + " can't be reached. " + (ctx.mode === 'pc' ? 'Plug the drive in, or press Change folder to choose another.' : 'Check the stick is still plugged in.'));
  // A name is only accepted when a file of exactly that name is in the Windows folder.
  async function bootFile(ctx, file) {
    const name = String(file || '');
    let names = [];
    try { names = await fsp.readdir(bootdrive.isoDir(ctx.dir)); } catch { /* handled below */ }
    if (!/\.iso$/i.test(name) || name !== path.basename(name) || !names.includes(name)) throw new Error('That installer is no longer in the boot folder. It may have been moved, renamed or deleted. Press Check for updates to refresh the list.');
    return path.join(bootdrive.isoDir(ctx.dir), name);
  }
  // Stop a running ISO check: PowerShell and anything it started, then release the ISO
  // if that run had mounted it (a killed script can't run its own clean-up).
  function bootStopInspect(job) {
    const child = job && job.child;
    if (child && child.pid && child.exitCode === null) {
      try { execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 }); } catch { /* already gone */ }
    }
  }
  function bootDismountOnce(src) {
    return new Promise((resolve) => {
      try {
        const c = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', 'Dismount-DiskImage -ImagePath $env:TM_BOOT_ISO -ErrorAction SilentlyContinue | Out-Null'],
          { stdio: 'ignore', windowsHide: true, env: Object.assign({}, process.env, { TM_BOOT_ISO: src }) });
        c.on('error', () => resolve());
        c.on('exit', () => resolve());
      } catch { resolve(); }
    });
  }
  // Twice, two seconds apart: a mount that was still completing when the script was
  // stopped is released by the second go.
  async function bootDismount(src) {
    await bootDismountOnce(src);
    await new Promise((r) => setTimeout(r, 2000));
    await bootDismountOnce(src);
  }

  ipcMain.handle('bootdrive:list', async (_evt, args) => {
    try {
      const fresh = !!(args && args.fresh);
      const ctx = await bootContext(fresh);
      const ms = await bootdrive.loadMicrosoft(bootCache(), fresh);
      if (!bootJob && !ctx.dirError) {
        await bootdrive.cleanParts(ctx.dir); await bootTools.cleanParts(ctx.dir);
        // A Get Windows that was cut short (app closed, stick pulled) leaves its folder.
        await fsp.rm(path.join(ctx.dir, 'Incoming'), { recursive: true, force: true }).catch(() => {});
        // Storage drivers: working folders a cut-short fetch left in the library, and
        // locked temp folders this app recorded (older than an hour) in Windows\Temp.
        await bootDrivers.cleanLibrary(bootDrivers.storageDir(ctx)).catch(() => {});
      }
      if (!bootJob) await bootDrivers.cleanLocked(getDataDir(), path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp')).catch(() => {});
      const drivers = await bootDrivers.statusFor(ctx).catch(() => null);
      const entries = ctx.dirError ? [] : await bootdrive.listEntries(ctx.dir);
      const tools = ctx.dirError ? [] : await bootToolItems(ctx.dir);
      // TM Rescue: the build the Make screen would put on a Ventoy stick (no path).
      const rescuePick = ctx.dirError ? null : rescueBuilds.pickForSticks(await rescueBuilds.listBuilds(ctx.dir, await bootdrive.readManifest(ctx.dir)).catch(() => []));
      const used = entries.reduce((n, e) => n + (e.size || 0), 0);
      const items = entries.map((e) => {
        try { return bootdrive.describe(e, ms, ctx); }
        catch { return bootdrive.describe({ file: e.file, size: e.size, added: e.added }, ms, ctx); }   // a damaged record: show it as not checked
      });
      return { ok: true, data: {
        ctx, usedGB: Math.round((used / 1073741824) * 10) / 10, items, tools, catalogue: bootTools.publicCatalogue(),
        latest: bootdrive.latestCard(ms), busy: !!bootJob,
        offline: !!(ms.errors && ms.errors.length >= 4), partial: !!(ms.errors && ms.errors.length && ms.errors.length < 4),
        drivers,
        rescue: rescuePick ? { name: rescuePick.name, variant: rescuePick.variant, tested: rescuePick.tested, size: rescuePick.size } : null,
      } };
    } catch (err) { return bootFail(err); }
  });

  // The files main itself has offered to the page: ones chosen in main's own file
  // window, and the finished downloads it listed. Add and Add tool only open a path
  // that is in this list (or, for a check in place, in the library's Windows folder),
  // so the page cannot make the app open a file or network share of its own choosing.
  // Each path is handed for a purpose ('boot' for ISOs and tools, 'drvSrc' for own drivers,
  // 'drvDest' for a copy target), so a path handed for one can't be used for another.
  const bootHanded = [];
  const bootHandKey = (p, purpose) => String(purpose || 'boot') + '|' + path.resolve(String(p || '')).toLowerCase();
  function bootHand(p, purpose) {
    const k = bootHandKey(p, purpose);
    const i = bootHanded.indexOf(k);
    if (i >= 0) bootHanded.splice(i, 1);
    bootHanded.push(k);
    if (bootHanded.length > 200) bootHanded.shift();
    return p;
  }
  // Newest first in the list, so they are handed out last and kept longest.
  const bootHandAll = (list) => { for (const f of list.slice().reverse()) bootHand(f.path); return list; };
  const bootWasHanded = (p, purpose) => bootHanded.includes(bootHandKey(p, purpose));
  const BOOT_NOT_HANDED = 'That file was not chosen through TM Toolset, so it was not opened. Choose it again with the button on this tab.';

  ipcMain.handle('bootdrive:pick', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a Windows ISO', defaultPath: app.getPath('downloads'), properties: ['openFile'], filters: [{ name: 'Disc image', extensions: ['iso'] }] });
      return { ok: true, data: r.canceled ? null : bootHand(r.filePaths[0]) };
    } catch (err) { return bootFail(err); }
  });

  // Check an ISO (what it is, its checksum) and put it in the boot folder. `path` may be
  // a file anywhere (it is copied in) or one already in the folder (checked in place).
  const bootNewJob = () => ({ cancelled: false, timedOut: false, child: null, mounted: false, src: '', item: null, win: null });

  // Read, checksum and file one ISO. A file from anywhere is copied in; one already in
  // the Windows folder is checked where it is; `move` is for a file TM Toolset has just
  // downloaded into the Incoming folder, which is checked there and then renamed into place.
  async function bootIngest(job, srcPath, move) {
    // DISM's file listing goes here; removed below whatever happens to the script.
    const listFile = path.join(require('node:os').tmpdir(), 'tm-bootdrive-' + crypto.randomUUID() + '.txt');
    let watchdog = null;
    try {
      const src = path.resolve(String(srcPath || ''));
      job.src = src;
      if (!/\.iso$/i.test(src)) throw new Error('Choose a file that ends in .iso.');
      const st = await fsp.stat(src).catch(() => null);
      if (!st || !st.isFile()) throw new Error('The file was not found: ' + src);
      const ctx = await bootContext(false);
      if (ctx.dirError) throw bootUnreachable(ctx);
      const isoDir = bootdrive.isoDir(ctx.dir);
      const inPlace = path.dirname(src).toLowerCase() === isoDir.toLowerCase();
      if (inPlace) await bootFile(ctx, path.basename(src));
      const copy = !inPlace && !move;

      bootSend({ phase: 'inspect', text: 'Reading the Windows version…', pct: -1 });
      let info = null; let finished = false;
      // Stop the script and everything it started a little before the runner's own
      // limit, which would only stop PowerShell itself.
      watchdog = setTimeout(() => { job.timedOut = true; bootStopInspect(job); }, 285000);
      try {
        info = await runPowerShellScript({
          scriptPath: path.join(__dirname, 'bootdrive', 'inspect.ps1'), scriptArgs: ['-Path', src, '-ListFile', listFile], timeoutMs: 300000,
          onChild: (c) => { job.child = c; if (job.cancelled) bootStopInspect(job); },
          onProgress: (step) => {
            const text = String(step || '');
            if (text.startsWith('#')) { if (text === '#mounted') job.mounted = true; return; }
            if (!job.cancelled) bootSend({ phase: 'inspect', text, pct: -1 });
          },
        });
        finished = true;
      } catch (e) {
        if (job.cancelled) throw new Error('Cancelled.');
        throw new Error(job.timedOut || /timed? ?out/i.test(String(e && e.message)) ? 'Reading the ISO took too long and was stopped. Try again; if it keeps happening the ISO may be damaged.' : 'The ISO could not be read. ' + ((e && e.message) || ''));
      } finally {
        clearTimeout(watchdog);
        job.child = null;
        // Also after a cancel that landed while the script was doing its own clean-up.
        if ((job.cancelled || job.timedOut || !finished) && job.mounted) await bootDismount(src);
      }
      if (job.cancelled) throw new Error('Cancelled.');
      if (job.timedOut) throw new Error('Reading the ISO took too long and was stopped. Try again; if it keeps happening the ISO may be damaged.');
      if (!info || !info.ok) throw new Error((info && info.error) || 'The ISO could not be read.');
      const sum = bootdrive.summarise(info);
      if (!sum) throw new Error('This ISO has no Windows image in it.');

      const ms = await bootdrive.loadMicrosoft(bootCache(), false);
      const rel = bootdrive.releaseFor(sum.build, ms);
      const name = inPlace ? path.basename(src) : bootdrive.isoFileName(sum, rel);
      if (!inPlace && !bootdrive.SAFE_FILE.test(name)) throw new Error('TM Toolset could not work out a file name for this installer.');
      const dest = path.join(isoDir, name);
      if (!inPlace) {
        const other = await fsp.stat(dest).catch(() => null);
        if (other && other.size === st.size) throw new Error('This installer is already in the boot folder as ' + name + '.');
        if (other) throw new Error('A different file called ' + name + ' is already in the boot folder. Remove it first.');
        const fsName = (copy && ctx.mode === 'stick' && ctx.drive && ctx.drive.fileSystem) || '';
        if (/^FAT/i.test(fsName) && st.size >= 4294967295) throw new Error('This stick is formatted as ' + fsName + ', which cannot hold a file over 4 GB, and this installer is ' + gbText(st.size) + '. Use a stick formatted as exFAT or NTFS.');
        const s = await fsp.statfs(ctx.dir).catch(() => null);
        if (copy && s && Number(s.bavail) * Number(s.bsize) < st.size + 64 * 1024 * 1024) throw new Error('Not enough free space: this installer needs ' + gbText(st.size) + '. Remove an installer you no longer need, then try again.');
      }
      const verb = copy ? 'Copying and checking' : 'Checking';
      let done;
      try {
        done = await bootdrive.hashAndCopy(src, copy ? dest : null, job, (n, total) => {
          if (!job.cancelled) bootSend({ phase: 'copy', pct: total ? Math.round((n / total) * 100) : -1, text: verb + ' ' + name + ' · ' + gbText(n) + ' of ' + gbText(total) });
        });
      } catch (e) {
        if (job.cancelled) throw new Error('Cancelled.');
        const code = e && e.code;
        // A FAT32 drive refuses to grow a file past 4 GB and reports it as "disk full".
        const room = code === 'ENOSPC' && st.size >= 4294967295 ? await fsp.statfs(ctx.dir).then((s) => Number(s.bavail) * Number(s.bsize) > 256 * 1024 * 1024, () => false) : false;
        if (code === 'EFBIG' || room) throw new Error('The drive cannot hold a file this large (it is probably formatted as FAT32). Use a drive formatted as exFAT or NTFS.');
        if (code === 'ENOSPC') throw new Error('The drive filled up before the copy finished. Free some space, then try again.');
        throw new Error('The copy stopped part-way' + (code ? ' (' + code + ')' : '') + '. Check the drive is still plugged in, then try again.');
      }
      if (move) await fsp.rename(src, dest);
      await withManifest(async () => {
        const m = await bootdrive.readManifest(ctx.dir);
        const prev = m.items[name] || {};
        m.items[name] = { size: done.size, sha256: done.sha256, added: prev.added || new Date().toISOString(), info: sum, verified: bootdrive.matchChecksum(done.sha256, ms, rel.os), bench: prev.sha256 === done.sha256 ? (prev.bench || []) : [] };
        await bootdrive.writeManifest(ctx.dir, m);
      });
      await bootRunningStickMenu(ctx);   // the new installer gets its friendly name in the boot menu
      tmLog('bootdrive', inPlace ? 'check' : move ? 'download' : 'add', 'ok', name + ' build ' + sum.build + '.' + sum.ubr);
      return { file: name, inPlace };
    } finally {
      clearTimeout(watchdog);
      await fsp.rm(listFile, { force: true }).catch(() => {});
    }
  }

  ipcMain.handle('bootdrive:add', async (_evt, args) => {
    if (bootJob) return { ok: false, error: 'Another installer is still being checked. Wait for it to finish.' };
    const job = bootNewJob();
    bootJob = job;
    try {
      const want = path.resolve(String((args && args.path) || ''));
      if (!bootWasHanded(want)) {
        // "Check this ISO" and "Check again" name a file already in the library.
        const ctx0 = await bootContext(false);
        if (path.dirname(want).toLowerCase() !== bootdrive.isoDir(ctx0.dir).toLowerCase()) throw new Error(BOOT_NOT_HANDED);
      }
      return { ok: true, data: await bootIngest(job, want, false) };
    } catch (err) {
      if (!job.cancelled) tmLog('bootdrive', 'add', 'failed', (err && err.message) || String(err));
      return bootFail(job.cancelled ? new Error('Cancelled. Nothing was added.') : err);
    } finally {
      bootJob = null;
      bootSend({ phase: 'done' });
    }
  });

  // Get Windows 11 without leaving the app: Microsoft's own download page opens in a
  // separate, locked-down window (sandboxed, no access to the app, Microsoft sites
  // only, its own throwaway session). The technician makes the choices there; the
  // download itself is caught here, saved into the boot folder's Incoming folder,
  // then read, checksummed and filed like any other ISO. Nothing on the page is
  // clicked or filled in by the app.
  const bootMsHost = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)microsoft\.com$/i.test(x.hostname); } catch { return false; } };
  ipcMain.handle('bootdrive:getWindows', async () => {
    if (bootJob) return { ok: false, error: 'Another installer is still being checked. Wait for it to finish.' };
    const job = bootNewJob();
    bootJob = job;
    let win = null; let incoming = '';
    try {
      const ctx = await bootContext(false);
      if (ctx.dirError) throw bootUnreachable(ctx);
      incoming = path.join(ctx.dir, 'Incoming');
      await fsp.rm(incoming, { recursive: true, force: true }).catch(() => {});   // an earlier unfinished download
      await fsp.mkdir(incoming, { recursive: true });
      // Ventoy skips a folder with this file in it, so an unfinished download inside
      // a stick's TM-Boot folder never shows in its boot menu.
      await fsp.writeFile(path.join(incoming, '.ventoyignore'), '', 'utf8').catch(() => {});

      const { session } = require('electron');
      const ses = session.fromPartition('bootdrive-ms-' + crypto.randomUUID());   // in memory, thrown away afterwards
      ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      win = new BrowserWindow({
        width: 1100, height: 780, parent: mainWindow, title: "Microsoft's Windows 11 download page", autoHideMenuBar: true,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
      });
      job.win = win;
      win.setMenuBarVisibility(false);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e, url) => { if (!bootMsHost(url)) e.preventDefault(); });
      win.webContents.on('will-redirect', (e, url) => { if (!bootMsHost(url)) e.preventDefault(); });

      bootSend({ phase: 'pick', pct: -1, text: "Choose Windows 11, English International and 64-bit Download in the Microsoft window. Press Cancel here to stop." });
      const saved = await new Promise((resolve, reject) => {
        let started = false;
        ses.on('will-download', (e, item) => {
          const name = path.basename(item.getFilename() || '');
          if (started || !bootMsHost(item.getURL()) || !/^[\w.() -]{1,150}\.iso$/i.test(name)) { e.preventDefault(); return; }
          const total = item.getTotalBytes();
          let free = Infinity;
          try { const s = fs.statfsSync(ctx.dir); free = Number(s.bavail) * Number(s.bsize); } catch { /* found out when the write fails */ }
          const fsName = (ctx.mode === 'stick' && ctx.drive && ctx.drive.fileSystem) || '';
          if (/^FAT/i.test(fsName) && total >= 4294967295) {
            e.preventDefault();
            reject(new Error('This stick is formatted as ' + fsName + ', which cannot hold a file over 4 GB, and this installer is ' + gbText(total) + '. Use a stick formatted as exFAT or NTFS.'));
            return;
          }
          if (total && free < total + 64 * 1024 * 1024) {
            e.preventDefault();
            reject(new Error('Not enough free space: this installer needs ' + gbText(total) + '. Remove an installer you no longer need, then try again.'));
            return;
          }
          started = true;
          job.item = item;
          const dest = path.join(incoming, name);
          item.setSavePath(dest);
          if (!win.isDestroyed()) win.hide();   // keep it alive until the download ends
          let last = 0;
          item.on('updated', (_e, state) => {
            if (job.cancelled || Date.now() - last < 400) return;
            last = Date.now();
            const got = item.getReceivedBytes();
            bootSend({ phase: 'download', pct: total ? Math.round((got / total) * 100) : -1, text: (state === 'interrupted' ? 'Download paused, waiting for the connection · ' : 'Downloading from Microsoft · ') + gbText(got) + (total ? ' of ' + gbText(total) : '') });
          });
          item.once('done', (_e, state) => {
            if (state === 'completed') resolve(dest);
            else reject(new Error(job.cancelled ? 'Cancelled.' : 'The download from Microsoft stopped before it finished. Check the internet connection, then try again.'));
          });
        });
        win.on('closed', () => { if (!started) resolve(null); });
        win.loadURL(bootdrive.DOWNLOAD_PAGE.win11).catch((e) => reject(new Error("Microsoft's download page could not be opened. Check the internet connection. (" + ((e && e.code) || 'error') + ')')));
      });
      if (!saved) return { ok: true, data: null };   // window closed without choosing a download
      if (job.cancelled) throw new Error('Cancelled.');
      return { ok: true, data: await bootIngest(job, saved, true) };
    } catch (err) {
      if (!job.cancelled) tmLog('bootdrive', 'download', 'failed', (err && err.message) || String(err));
      return bootFail(job.cancelled ? new Error('Cancelled. Nothing was added.') : err);
    } finally {
      try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* ignore */ }
      if (incoming) await fsp.rm(incoming, { recursive: true, force: true }).catch(() => {});
      bootJob = null;
      bootSend({ phase: 'done' });
    }
  });

  ipcMain.handle('bootdrive:cancel', async () => {
    if (bootJob) {
      const job = bootJob;
      job.cancelled = true;
      bootStopInspect(job);
      try { if (job.item) job.item.cancel(); } catch { /* already finished */ }
      try { if (job.abort) job.abort(); } catch { /* already finished */ }
      try { if (job.win && !job.win.isDestroyed() && !job.item) job.win.close(); } catch { /* ignore */ }
    }
    return { ok: true };
  });

  ipcMain.handle('bootdrive:remove', async (_evt, args) => {
    try {
      if (bootJob) throw new Error('Wait for the current check to finish first.');
      const ctx = await bootContext(false);
      const file = await bootFile(ctx, args && args.file);
      if (bootJob) throw new Error('Wait for the current check to finish first.');
      try { await fsp.rm(file); }
      catch (e) { throw new Error(e && (e.code === 'EBUSY' || e.code === 'EPERM') ? 'Windows is still using this file. If it is open in File Explorer as a drive, eject it there, then try again.' : "The file couldn't be removed" + (e && e.code ? ' (' + e.code + ')' : '') + '.'); }
      await withManifest(async () => {
        const m = await bootdrive.readManifest(ctx.dir);
        delete m.items[path.basename(file)];
        await bootdrive.writeManifest(ctx.dir, m);
      });
      await bootRunningStickMenu(ctx);   // and its name comes out of the boot menu
      tmLog('bootdrive', 'remove', 'ok', path.basename(file));
      return { ok: true };
    } catch (err) { return bootFail(err); }
  });

  // Record what happened when OOBE\BYPASSNRO was tried on the bench with this installer.
  ipcMain.handle('bootdrive:bench', async (_evt, args) => {
    try {
      const ctx = await bootContext(false);
      const name = path.basename(await bootFile(ctx, args && args.file));
      const result = ['works', 'fails', 'clear'].includes(args && args.result) ? args.result : null;
      if (!result) throw new Error('Unknown result.');
      const edition = ['Home', 'Pro'].includes(args && args.edition) ? args.edition : '';
      await withManifest(async () => {
        const m = await bootdrive.readManifest(ctx.dir);
        if (!m.items[name]) throw new Error('Check this installer first.');
        if (result === 'clear') m.items[name].bench = [];
        else m.items[name].bench = (Array.isArray(m.items[name].bench) ? m.items[name].bench : []).concat({ date: new Date().toISOString(), result, edition }).slice(-10);
        await bootdrive.writeManifest(ctx.dir, m);
      });
      return { ok: true };
    } catch (err) { return bootFail(err); }
  });

  // Finished ISO downloads waiting in the Downloads folder.
  ipcMain.handle('bootdrive:downloads', async () => {
    try {
      const ctx = await bootContext(false);
      const known = ctx.dirError ? [] : await bootdrive.listEntries(ctx.dir);
      const found = await bootdrive.findDownloads(app.getPath('downloads'), known);
      return { ok: true, data: bootHandAll(found.filter((f) => !bootTools.identify(f.name))) };
    } catch (err) { return bootFail(err); }
  });

  ipcMain.handle('bootdrive:openDir', async () => {
    try {
      const ctx = await bootContext(false);
      if (ctx.dirError) throw bootUnreachable(ctx);
      await shell.openPath(bootdrive.isoDir(ctx.dir));
      return { ok: true };
    } catch (err) { return bootFail(err); }
  });

  // On a PC only: choose where the installer library is kept. The library always gets
  // its own TM-Boot-Library folder inside the chosen one, never a whole drive or one of
  // Windows' own folders.
  ipcMain.handle('bootdrive:chooseDir', async () => {
    try {
      const ctx = await bootContext(false);
      if (ctx.mode !== 'pc') throw new Error('On a stick the installers always live in the TM-Boot folder.');
      if (bootJob) throw new Error('Wait for the current check to finish first.');
      const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose where to keep the Windows installer library', defaultPath: ctx.dirError ? undefined : path.dirname(ctx.dir), properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return { ok: true, data: null };
      const chosen = path.resolve(r.filePaths[0]);
      const dir = /^TM-Boot-Library$/i.test(path.basename(chosen)) ? chosen : path.join(chosen, 'TM-Boot-Library');
      const problem = bootdrive.libraryDirProblem(dir);
      if (problem) throw new Error(problem + ' TM Toolset keeps the installers in a TM-Boot-Library folder inside the one you choose.');
      try { await fsp.mkdir(bootdrive.isoDir(dir), { recursive: true }); }
      catch (e) { throw new Error("That folder couldn't be created" + (e && e.code ? ' (' + e.code + ')' : '') + '. Choose another.'); }
      await updateConfig((cfg) => { cfg.bootLibraryDir = dir; });
      return { ok: true, data: dir };
    } catch (err) { return bootFail(err); }
  });

  // ---- Boot drive: other boot tools (memory test, cloning, rescue systems) ----
  // Kept in <library>\\Tools beside the Windows folder. TM Toolset never downloads them:
  // the technician gets each from its maker's page, and it is filed from the Downloads
  // folder (or anywhere else) here. Its SHA-256 is recorded so every copy to a stick
  // can be checked against it.
  async function bootToolItems(dir) {
    const m = await bootdrive.readManifest(dir);
    return (await bootTools.listTools(dir, m)).map((t) => {
      const c = t.id ? bootTools.byId(t.id) : null;
      return { file: t.file, id: c ? t.id : null, name: c ? c.name : t.file.replace(/\.iso$/i, ''), version: bootTools.versionOf(t.file), size: t.size, sizeGB: Math.round((t.size / 1073741824) * 100) / 100, checked: !!t.sha256, added: t.added };
    });
  }
  // Ventoy's menu entries for what is in a TM-Boot folder: friendly names for the
  // Windows installers and the boot tools.
  async function bootMenu(bootDir, manifest, ctx) {
    const ms = await bootdrive.loadMicrosoft(bootCache(), false);
    const wins = await bootdrive.listEntries(bootDir);
    const tools = await bootTools.listTools(bootDir, manifest);
    const menu = wins.map((e) => {
      let title = '';
      try { title = bootdrive.describe(e, ms, ctx).title; } catch { /* a damaged record: no friendly name */ }
      const i = e.info && typeof e.info === 'object' ? e.info : null;
      return { file: e.file, alias: title && title !== e.file && i && i.build ? title + ' - build ' + i.build + '.' + (i.ubr || 0) + (i.lang ? ' ' + i.lang : '') + (i.arch && i.arch !== 'x64' ? ' ' + i.arch : '') : '' };
    }).filter((m) => bootdrive.SAFE_FILE.test(m.file)).concat(tools.map((t) => {
      const c = t.id ? bootTools.byId(t.id) : null;
      const v = bootTools.versionOf(t.file);
      return { file: t.file, dir: 'Tools', alias: c ? c.name.replace(/'/g, '') + (v ? ' ' + v : '') : '', id: c ? t.id : null, tip: c && c.tip ? c.tip : '' };
    }));
    const rescue = await bootRescueMenu(bootDir, manifest);
    return { menu: rescue.items.concat(menu), wins: wins.length, tools: tools.length, rescue: rescue.items.length, rescueDefault: rescue.default };
  }
  // TM Rescue ISOs in a stick's TM-Boot\Rescue folder (plain files only), named for the
  // boot menu "TM Rescue 2026-12 - <brand> (2023)". The default is the one the last Make put on
  // (manifest.rescueDefault), else the newest, 2023 before 2011.
  async function bootRescueMenu(bootDir, manifest) {
    const dir = path.join(bootDir, bootStick.RESCUE_DIR);
    let names = [];
    try { const st = await fsp.lstat(dir); if (st.isDirectory() && !st.isSymbolicLink()) names = (await fsp.readdir(dir)).filter((n) => bootStick.RESCUE_STICK_RE.test(n)); } catch { names = []; }
    const plain = [];
    for (const n of names) { const st = await fsp.lstat(path.join(dir, n)).catch(() => null); if (st && st.isFile() && !st.isSymbolicLink()) plain.push(n); }
    if (!plain.length) return { items: [], default: null };
    let brand = '';
    try { brand = String((themeClean.cleanTheme((await readConfig()).theme) || {}).brand || ''); } catch { brand = ''; }
    const variantOf = (n) => (/-(2023|2011)\.iso$/.exec(n) || [])[1] || '';
    const items = plain.map((n) => ({ file: n, dir: bootStick.RESCUE_DIR, alias: bootStick.rescueAlias(n, brand) }));
    const want = manifest && typeof manifest.rescueDefault === 'string' && plain.includes(manifest.rescueDefault) ? manifest.rescueDefault : null;
    const sorted = plain.slice().sort((a, b) => (variantOf(b) === '2023') - (variantOf(a) === '2023') || (a < b ? 1 : -1));
    return { items, default: want || sorted[0] };
  }
  // When TM Toolset runs from a stick it made, the stick can't be remade from itself,
  // so its boot menu is rewritten here after a tool is added or removed. Only on a
  // stick with TM Toolset's own marker; the boot loader itself is never touched.
  async function bootRunningStickMenu(ctx) {
    try {
      if (ctx.mode !== 'stick' || !ctx.drive || !/^[A-Z]$/i.test(ctx.drive.letter || '')) return;
      await bootStickMenuWrite(ctx.drive.letter.toUpperCase() + ':\\');
    } catch (e) { tmLog('bootdrive', 'menu', 'failed', (e && e.code) || 'error'); }
  }
  // A TM boot stick's ventoy.json, rebuilt from what is on that stick: its installers and
  // tools, the marker's settings, and the storage drivers' automatic-loading entries only
  // while the marker asks for them and both files are really there (4.2, S11). Nothing is
  // written to a stick without TM Toolset's marker. Throws if it can't be written.
  async function bootStickMenuWrite(root) {
    const marker = await bootDriversStick.readMarkerAt(root);
    if (!marker) return false;
    const vdir = path.join(root, 'ventoy');
    await bootStick.plainOrMissing(vdir, true);
    await bootStick.plainOrMissing(path.join(vdir, 'ventoy.json'), false);
    const stickBoot = path.join(root, 'TM-Boot');
    await bootStick.plainOrMissing(stickBoot, true);
    const { menu, rescueDefault } = await bootMenu(stickBoot, await bootdrive.readManifest(stickBoot), await bootContext(false));
    const drivers = await bootDriversStick.menuDriversFlag(root);
    // The branded menu: on unless the marker says brandMenu false.
    const theme = marker.brandMenu !== false ? await bootThemeWrite(root, menu) : null;
    await fsp.writeFile(path.join(vdir, 'ventoy.json'), bootStick.ventoyJson(menu, { localAccount: !!marker.localAccount, skipChecks: !!marker.skipChecks, drivers, theme: theme || undefined, rescue: rescueDefault || undefined }), 'utf8');
    return true;
  }

  // The branded boot menu (Ventoy theme) into <stick>\ventoy\theme\tm, from the shop's
  // white-label theme (Settings > Branding): logo, name and accent colour. Returns the
  // ventoy.json keys that switch it on, or null when it could not be written, so the
  // stick still boots with Ventoy's own menu. Never through a link on the stick.
  async function bootThemeWrite(root, menu) {
    try {
      let theme = null;
      try { theme = themeClean.cleanTheme((await readConfig()).theme); } catch { theme = null; }
      const t = theme || { brand: '', logo: '' };
      const choice = bootLogo.chooseLogo(t);
      const pal = ventoyTheme.palette(t);
      const logoPng = choice ? await bootLogo.renderLogo(choice, { electron: { BrowserWindow, session: require('electron').session }, bg: pal.bg, log: (c) => tmLog('bootdrive', 'theme-logo', 'failed', c) }) : null;
      const words = ventoyTheme.brandText(t, bootLogo.isTmLogo(choice));
      const built = ventoyTheme.build({ theme: t, logoPng, title: words.title, footer: words.footer, menu });
      const dirs = [path.join(root, 'ventoy'), path.join(root, 'ventoy', 'theme'), path.join(root, 'ventoy', 'theme', 'tm'), path.join(root, 'ventoy', 'theme', 'tm', 'icons')];
      for (const d of dirs) {
        await bootStick.plainOrMissing(d, true);
        await fsp.mkdir(d).catch((e) => { if (!e || e.code !== 'EEXIST') throw e; });
        await bootStick.plainOrMissing(d, true);
      }
      for (const f of built.files) {
        const dest = path.join(dirs[2], ...f.rel.split('/'));
        await bootStick.plainOrMissing(dest, false);
        await fsp.writeFile(dest, f.buf);
      }
      tmLog('bootdrive', 'theme', 'ok', built.files.length + ' files' + (logoPng ? ', logo' : ', no logo'));
      return built.json;
    } catch (e) {
      const code = String((e && e.code) || 'error').slice(0, 20);
      tmLog('bootdrive', 'theme', 'failed', /^E[A-Z0-9]+$/.test(code) ? code : 'error');
      return null;
    }
  }

  // A name is only accepted when a file of exactly that name is in the Tools folder.
  async function bootToolFile(ctx, file) {
    const name = String(file || '');
    let names = [];
    try { names = await fsp.readdir(bootTools.toolsDir(ctx.dir)); } catch { /* handled below */ }
    if (!bootTools.SAFE_FILE.test(name) || name !== path.basename(name) || !names.includes(name)) throw new Error('That tool is no longer in the library. It may have been moved or deleted. Press Check for updates to refresh the list.');
    return path.join(bootTools.toolsDir(ctx.dir), name);
  }

  ipcMain.handle('bootdrive:toolDownloads', async () => {
    try {
      const ctx = await bootContext(false);
      const have = ctx.dirError ? [] : await bootTools.listTools(ctx.dir, await bootdrive.readManifest(ctx.dir));
      const found = bootHandAll(await bootTools.findDownloads(app.getPath('downloads'), have));
      return { ok: true, data: found.map((f) => ({ path: f.path, name: f.name, id: f.id, tool: bootTools.byId(f.id).name, zip: f.zip, sizeMB: Math.max(1, Math.round(f.size / 1048576)) })) };
    } catch (err) { return bootFail(err); }
  });

  ipcMain.handle('bootdrive:toolPick', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a bootable ISO', defaultPath: app.getPath('downloads'), properties: ['openFile'], filters: [{ name: 'Disc image, or a zip with one inside', extensions: ['iso', 'zip'] }] });
      return { ok: true, data: r.canceled ? null : bootHand(r.filePaths[0]) };
    } catch (err) { return bootFail(err); }
  });

  // The one .iso inside a tool's zip, taken out into a fresh folder of its own.
  // The ISO in a zip, without taking it out: { entry, size }.
  async function bootToolZipEntry(zip) {
    try { await assertSafeArchive(zip); } catch { throw new Error('This zip has an unsafe file path in it and was refused.'); }
    let out;
    try { out = await list7z(zip); } catch { throw new Error("This zip couldn't be opened. It may not have finished downloading, or it may be damaged."); }
    const isos = [];
    let inEntries = false; let cur = null; let size = null;
    const done = () => { if (cur && /\.iso$/i.test(cur) && size != null) isos.push({ entry: cur, size }); cur = null; size = null; };
    for (const line of out.split(/\r?\n/)) {
      if (/^-{5,}\s*$/.test(line)) { inEntries = true; continue; }
      if (!inEntries) continue;
      if (line.startsWith('Path = ')) { done(); cur = line.slice(7).trim(); }
      else if (line.startsWith('Size = ')) size = Number(line.slice(7).trim()) || 0;
      else if (line.startsWith('Folder = +')) cur = null;
    }
    done();
    if (isos.length !== 1) throw new Error(isos.length ? 'This zip has more than one ISO in it, so TM Toolset could not tell which to use. Take the right one out of the zip and add that instead.' : 'There is no ISO in this zip.');
    return isos[0];
  }
  async function bootToolUnzip(zip, entry, into, job) {
    await fsp.mkdir(into, { recursive: true });
    try { await run7z(['e', zip, '-o' + into, '-y', '--', entry], (c) => { job.child = c; if (job.cancelled) bootStopInspect(job); }); }
    catch (e) {
      if (job.cancelled) throw new Error('Cancelled.');
      throw new Error("The ISO couldn't be taken out of the zip. The drive may be full, or the zip may be damaged: try downloading it again.");
    } finally { job.child = null; }
    const isos = [entry];
    const file = path.join(into, path.basename(isos[0].replace(/\\/g, '/')));
    const st = await fsp.lstat(file).catch(() => null);
    if (!st || !st.isFile()) throw new Error('The ISO could not be taken out of the zip.');
    return file;
  }

  // File a boot tool: an .iso, or the zip a tool is published as. Copied into the
  // library's Tools folder and its checksum recorded. Nothing is run or mounted.
  ipcMain.handle('bootdrive:toolAdd', async (_evt, args) => {
    if (bootJob) return { ok: false, error: 'Something else is still running on this tab. Wait for it to finish.' };
    const job = bootNewJob();
    bootJob = job;
    let work = '';
    try {
      const src0 = path.resolve(String((args && args.path) || ''));
      const zip = /\.zip$/i.test(src0);
      if (!zip && !/\.iso$/i.test(src0)) throw new Error('Choose a file that ends in .iso, or the .zip a tool comes in.');
      if (!/^[A-Za-z]:\\/.test(src0)) throw new Error('Choose a file on one of this PC\'s drives.');
      if (!bootWasHanded(src0)) throw new Error(BOOT_NOT_HANDED);
      // A link is never followed: only an ordinary file is read.
      const st0 = await fsp.lstat(src0).catch(() => null);
      if (!st0 || !st0.isFile()) throw new Error('The file was not found, or it is a shortcut or link rather than the file itself: ' + src0);
      const ctx = await bootContext(false);
      if (ctx.dirError) throw bootUnreachable(ctx);
      const dir = bootTools.toolsDir(ctx.dir);
      if (path.dirname(src0).toLowerCase() === dir.toLowerCase()) throw new Error('That file is already in the tools library.');
      await fsp.mkdir(dir, { recursive: true });
      let src = src0;
      const roomFor = async (bytes) => {
        const fsName = (ctx.mode === 'stick' && ctx.drive && ctx.drive.fileSystem) || '';
        if (/^FAT/i.test(fsName) && bytes >= 4294967295) throw new Error('This stick is formatted as ' + fsName + ', which cannot hold a file over 4 GB. Use a stick formatted as exFAT or NTFS.');
        const free = await fsp.statfs(ctx.dir).then((s) => Number(s.bavail) * Number(s.bsize), () => null);
        if (free != null && free < bytes + 64 * 1048576) throw new Error('Not enough free space: this ISO needs ' + gbText(bytes) + '. Remove something you no longer need, then try again.');
      };
      if (zip) {
        const z = await bootToolZipEntry(src0);
        await roomFor(z.size);
        bootSend({ phase: 'copy', pct: -1, text: 'Taking the ISO out of ' + path.basename(src0) + '…' });
        // Unpacked outside the library, so a half-unpacked ISO can never end up in a
        // stick's boot menu.
        work = path.join(require('node:os').tmpdir(), 'tm-boottool-' + crypto.randomUUID().slice(0, 8));
        src = await bootToolUnzip(src0, z.entry, work, job);
      }
      if (job.cancelled) throw new Error('Cancelled.');
      const st = await fsp.stat(src);
      if (st.size < bootTools.MIN_BYTES) throw new Error('That file is too small to be a bootable ISO.');
      if (await bootdrive.listEntries(ctx.dir).then((w) => w.some((e) => e.file.toLowerCase() === path.basename(src).toLowerCase()), () => false)) throw new Error('This ISO is already in the library as a Windows installer.');
      const name = bootTools.safeName(path.basename(src));
      if (!name) throw new Error("TM Toolset couldn't make a safe file name from " + path.basename(src) + '. Rename it to letters, numbers and dashes, ending in .iso, and try again.');
      const dest = path.join(dir, name);
      const other = await fsp.stat(dest).catch(() => null);
      if (other && other.size === st.size) throw new Error(name + ' is already in the tools library.');
      if (other) throw new Error('A different file called ' + name + ' is already in the tools library. Remove it first.');
      await roomFor(st.size);
      let done;
      try {
        done = await bootdrive.hashAndCopy(src, dest, job, (n, total) => { if (!job.cancelled) bootSend({ phase: 'copy', pct: total ? Math.round((n / total) * 100) : -1, text: 'Copying and checking ' + name + ' · ' + gbText(n) + ' of ' + gbText(total) }); });
      } catch (e) {
        if (job.cancelled) throw new Error('Cancelled.');
        if (e && e.code === 'ENOSPC') throw new Error('The drive filled up before the copy finished. Free some space, then try again.');
        throw new Error('The copy stopped part-way' + (e && e.code ? ' (' + e.code + ')' : '') + '. Check the drive is still plugged in, then try again.');
      }
      const id = bootTools.identify(name) || bootTools.identify(path.basename(src0));
      await withManifest(async () => {
        const m = await bootdrive.readManifest(ctx.dir);
        if (!m.tools || typeof m.tools !== 'object' || Array.isArray(m.tools)) m.tools = {};
        m.tools[name] = { size: done.size, sha256: done.sha256, added: new Date().toISOString(), id: id || null, from: path.basename(src0) };
        await bootdrive.writeManifest(ctx.dir, m);
      });
      await bootRunningStickMenu(ctx);
      tmLog('bootdrive', 'tool-add', 'ok', (id || 'other') + ' ' + gbText(done.size));
      const c = id ? bootTools.byId(id) : null;
      return { ok: true, data: { file: name, name: c ? c.name : name, id: c ? id : null } };
    } catch (err) {
      if (!job.cancelled) tmLog('bootdrive', 'tool-add', 'failed', String((err && err.message) || err).slice(0, 120));
      return bootFail(job.cancelled ? new Error('Cancelled. Nothing was added.') : err);
    } finally {
      if (work) await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
      bootJob = null;
      bootSend({ phase: 'done' });
    }
  });

  ipcMain.handle('bootdrive:toolRemove', async (_evt, args) => {
    try {
      if (bootJob) throw new Error('Wait for the current job to finish first.');
      const ctx = await bootContext(false);
      const file = await bootToolFile(ctx, args && args.file);
      try { await fsp.rm(file); }
      catch (e) { throw new Error(e && (e.code === 'EBUSY' || e.code === 'EPERM') ? 'Windows is still using this file. If it is open in File Explorer as a drive, eject it there, then try again.' : "The file couldn't be removed" + (e && e.code ? ' (' + e.code + ')' : '') + '.'); }
      await withManifest(async () => {
        const m = await bootdrive.readManifest(ctx.dir);
        if (m.tools && typeof m.tools === 'object') delete m.tools[path.basename(file)];
        await bootdrive.writeManifest(ctx.dir, m);
      });
      await bootRunningStickMenu(ctx);
      tmLog('bootdrive', 'tool-remove', 'ok', bootTools.identify(path.basename(file)) || 'other');
      return { ok: true };
    } catch (err) { return bootFail(err); }
  });

  // ---- Boot drive, stage 2: make a bootable stick ----
  // The ONLY place in TM Toolset that erases a drive. A stick is made bootable with
  // Ventoy's own installer, then the chosen Windows installers are copied on. Guards:
  //   - only USB sticks (removable media) are offered: never a drive inside the PC, a
  //     USB hard drive or SSD, the drive TM Toolset runs from, or a drive that holds
  //     its data or the installer library;
  //   - the renderer never names a disk: it sends back an opaque key, and the disk is
  //     looked up afresh, and checked again, immediately before anything is written;
  //   - erasing needs the phrase "ERASE <letter>" typed, checked here as well;
  //   - Ventoy's own "USB only" check is left on (/NoUSBCheck is never passed);
  //   - a stick that is already a Ventoy stick is never erased, only added to.
  const bootAppDir = () => path.dirname(process.execPath);
  const bootAppSkip = (rel) => /^TM-Toolset-Data($|\\)/i.test(rel);
  let bootAppSize = null;
  async function bootAppInfo() {
    const dir = bootAppDir();
    if (!app.isPackaged) return { available: false, why: 'Only from the installed app, not when TM Toolset is run from its source code.' };
    if (path.parse(dir).root === dir) return { available: false, why: 'TM Toolset is not in a folder of its own, so it cannot be copied.' };
    if (!bootAppSize) bootAppSize = await bootStick.treeSize(dir, bootAppSkip);
    return { available: true, version: app.getVersion(), bytes: bootAppSize.bytes };
  }

  // Every USB drive, as sticks.ps1 sees it, with what may be done to each.
  async function bootSticks() {
    const d = await runPowerShellScript({ scriptPath: path.join(__dirname, 'bootdrive', 'sticks.ps1'), scriptArgs: [], timeoutMs: 90000 });
    if (!d || !d.ok) throw new Error((d && d.error) || 'The USB drives could not be listed.');
    const ctx = await bootContext(false);
    const appDisk = ctx.drive && ctx.drive.disk && Number.isInteger(ctx.drive.disk.number) ? ctx.drive.disk.number : null;
    const reserved = {};
    const hold = (p, what) => { const m = /^([A-Za-z]):/.exec(path.resolve(String(p || ''))); if (m && !reserved[m[1].toUpperCase()]) reserved[m[1].toUpperCase()] = what; };
    hold(process.execPath, 'TM Toolset');
    // The single-file portable build unpacks to a temporary folder; this is where it was started from.
    if (process.env.PORTABLE_EXECUTABLE_DIR) hold(process.env.PORTABLE_EXECUTABLE_DIR, 'TM Toolset');
    hold(getDataDir(), "TM Toolset's data");
    hold(ctx.dir, 'your installer library');
    hold(require('node:os').tmpdir(), "Windows' temporary folder");
    hold(process.env.SystemRoot || 'C:\\Windows', 'Windows');
    const out = [];
    for (const disk of (Array.isArray(d.disks) ? d.disks : [])) {
      if (!disk || !Number.isInteger(disk.number) || !disk.id) continue;
      disk.volumes = Array.isArray(disk.volumes) ? disk.volumes.filter((v) => v && /^[A-Z]$/.test(v.letter)) : [];
      const v = bootStick.firstVolume(disk);
      const marker = disk.ventoy && v ? await bootStick.readMarker(v.letter) : null;
      out.push({ disk, info: bootStick.classify(disk, appDisk, marker, reserved) });
    }
    return { ctx, sticks: out, appDisk, reserved };
  }

  // TM Toolset's own folder on a stick. A link (symlink or junction) in place of the
  // folder, its data folder or the settings file is refused, never written through.
  async function bootToolsetDir(L) {
    const dest = path.join(L + ':\\', bootStick.TOOLSET_DIR);
    const data = path.join(dest, 'TM-Toolset-Data');
    await bootStick.plainOrMissing(dest, true);
    await bootStick.plainOrMissing(data, true);
    await bootStick.plainOrMissing(path.join(data, 'tools.json'), false);
    return { dest, data };
  }
  // Copy the running app into <L>:\\TM-Toolset. A marker file is there from the first
  // file to the last, so a copy that stopped part-way is never taken for a whole one.
  async function bootCopyApp(L, job, onBytes) {
    const { dest, data } = await bootToolsetDir(L);
    const mark = path.join(dest, bootStick.COPYING);
    await fsp.mkdir(dest, { recursive: true });
    await bootStick.plainOrMissing(mark, false);
    await fsp.writeFile(mark, 'TM Toolset is being copied into this folder. If this file is still here, the copy did not finish.\r\n', 'utf8');
    let got = 0;
    await bootStick.copyTree(bootAppDir(), dest, { skip: (rel) => bootAppSkip(rel) || rel === bootStick.COPYING, state: job, verify: true, noLinks: true, onFile: (n) => { got += n; onBytes(got); } });
    await fsp.mkdir(data, { recursive: true });
    await fsp.rm(mark, { force: true });
  }
  // This PC's saved settings onto the stick: written beside the old file and swapped
  // in only once whole, so a stick pulled part-way keeps the settings it had.
  async function bootCopyKeys(L) {
    const { data } = await bootToolsetDir(L);
    await fsp.mkdir(data, { recursive: true });
    const tmp = path.join(data, 'tools.json.' + crypto.randomUUID().slice(0, 8) + '.tmp');
    try {
      // The Microsoft 365 sign-in stays on this stick only: the copy has the
      // IDs but not the sign-in, so the other stick signs in for itself. The
      // Claude key never goes with the copy either, and one already on the other
      // stick is kept (ask/travel.js).
      const raw = await fsp.readFile(getConfigPath(), 'utf8');
      const there = await fsp.readFile(path.join(data, 'tools.json'), 'utf8').catch((e) => { if (e && e.code === 'ENOENT') return null; throw e; });
      const text = require('./ask/travel').copyText(raw, there, recoverFirstJson);
      await fsp.writeFile(tmp, text, 'utf8');
      if ((await fsp.readFile(tmp, 'utf8')) !== text) { const e = new Error('the copy is not the same'); e.code = 'EVERIFY'; throw e; }
      await fsp.rename(tmp, path.join(data, 'tools.json'));
    } finally { await fsp.rm(tmp, { force: true }).catch(() => {}); }
  }

  // How main names a stick in its own questions: only from what it read itself.
  const bootStickTitle = (i) => cleanShown(i.model || 'USB drive') + ', ' + gbText(i.sizeBytes || 0)
    + (Array.isArray(i.letters) && i.letters.length ? ' (' + i.letters.map((l) => l + ':').join(', ') + ')' : ' (Disk ' + i.number + ')');
  // Has this stick already got a copy of the saved keys? (A link there is refused elsewhere.)
  const bootStickHasKeys = (L) => fsp.lstat(path.join(L + ':\\', bootStick.TOOLSET_DIR, 'TM-Toolset-Data', 'tools.json')).then((st) => st.isFile(), () => false);
  // The first time the saved keys go onto a stick, main asks in a window of its own,
  // so a page cannot put the API keys on a stick without the technician saying yes.
  const bootAskKeys = (info) => askDestructive('Copy your saved API keys and settings to ' + bootStickTitle(info) + '?',
    'This stick has none of your keys on it yet. Anyone who has the stick can use them, so only do this on a stick you keep yourself. Your Claude key is not copied: each stick has its own.',
    'Copy my keys');

  // What a stick holds besides its boot loader: the copy of TM Toolset, whether its
  // saved settings match this PC's, and how many installers. Only states and a date
  // leave main: nothing from the settings file itself.
  async function bootStickExtras(s, appDisk, reserved, drvLib) {
    const t = bootStick.fileTarget(s.disk, appDisk, reserved);
    const x = {
      files: t.ok ? { ok: true, letter: t.letter, freeBytes: t.freeBytes } : { ok: false, why: t.why },
      running: appDisk != null && s.disk.number === appDisk,
      toolset: { state: 'unknown', version: null }, settings: { state: 'unknown' }, installers: null,
      // Only when the stick's boot loader is OLDER than the one TM Toolset would put on.
      loaderOld: !!(s.info.ventoyVersion && bootStick.cmpVer(s.info.ventoyVersion, bootStick.VENTOY.version) < 0),
    };
    if (!t.ok) return x;
    const root = t.letter + ':\\';
    try {
      const ts = await bootStick.readToolset(t.letter);
      if (ts.link) { x.files = { ok: false, why: 'There is a link on this stick where the TM-Toolset folder should be, so it is left alone.' }; return x; }
      const c = ts.version ? bootStick.cmpVer(ts.version, app.getVersion()) : 0;
      x.toolset = ts.partial ? { state: 'partial', version: ts.version, newer: c > 0 } : !ts.present ? { state: 'none', version: null } : { state: c < 0 ? 'old' : c > 0 ? 'newer' : 'ok', version: ts.version };
      const there = path.join(root, bootStick.TOOLSET_DIR, 'TM-Toolset-Data', 'tools.json');
      const [mine, theirs] = await Promise.all([fsp.stat(getConfigPath()).catch(() => null), fsp.lstat(there).catch(() => null)]);
      const pc = !!(mine && mine.isFile());
      if (!theirs || !theirs.isFile()) x.settings = { state: 'none', pc };
      else if (!pc) x.settings = { state: 'stickOnly', pc };
      else {
        // The copy never holds the Microsoft 365 sign-in or the Claude key
        // (bootCopyKeys), so those alone do not make the stick's settings "not the same".
        const same = theirs.size < 5 * 1048576 && mine.size < 5 * 1048576 && ((mine.size === theirs.size && await sha256File(getConfigPath()) === await sha256File(there))
          || require('./ask/travel').sameSettings(await fsp.readFile(getConfigPath(), 'utf8'), await fsp.readFile(there, 'utf8')));
        // FAT keeps times to two seconds, so a small difference is not "newer".
        x.settings = { state: same ? 'same' : theirs.mtimeMs > mine.mtimeMs + 3000 ? 'stickNewer' : 'pcNewer', pc, when: new Date(theirs.mtimeMs).toISOString() };
      }
      if (s.disk.ventoy) {
        x.installers = (await fsp.readdir(bootdrive.isoDir(path.join(root, 'TM-Boot'))).catch(() => [])).filter((n) => /\.iso$/i.test(n)).length;
        x.bootTools = (await fsp.readdir(bootTools.toolsDir(path.join(root, 'TM-Boot'))).catch(() => [])).filter((n) => bootTools.SAFE_FILE.test(n)).length;
        // Storage drivers in TM-Tools\\Drivers\\Storage, compared with the library (4.6).
        x.drivers = await bootDriversStick.stickState(root, drvLib).catch(() => ({ state: 'unknown', damaged: false, autoLoad: false, autoLoadOld: false }));
      }
    } catch { /* the stick went away part-way: leave what could not be read as unknown */ }
    return x;
  }

  ipcMain.handle('bootdrive:sticks', async () => {
    try {
      const { ctx, sticks, appDisk, reserved } = await bootSticks();
      const V = bootStick.VENTOY;
      const cached = await fsp.stat(path.join(getDataDir(), 'Ventoy', V.zip)).then((s) => s.isFile(), () => false);
      const drvLib = await bootDriversStick.libraryInfo(bootDrvDeps, ctx).catch(() => ({ state: 'none', tree: null, injectHash: null, bytes: 0 }));
      const list = [];
      for (const s of sticks) list.push(Object.assign({}, s.info, await bootStickExtras(s, appDisk, reserved, drvLib)));
      return { ok: true, data: { pc: app.getVersion(), sticks: list, ventoy: { version: V.version, cached }, app: await bootAppInfo(), elevated: isElevated(), busy: !!bootJob, driversLib: { state: drvLib.state } } };
    } catch (err) { return bootFail(err); }
  });

  // The pinned Ventoy package: from the data folder if it is already there and still
  // matches its checksum, otherwise downloaded and checked (fail closed).
  // A download that Cancel can stop, and that gives up if nothing arrives for a minute.
  async function bootDownload(url, dest, job, onPct) {
    const ac = new AbortController();
    let idle = null; let out = null;
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(), 60000); };
    job.abort = () => ac.abort();
    try {
      kick();
      const res = await fetch(url, { headers: { 'User-Agent': 'TM-Toolset', Accept: 'application/octet-stream' }, signal: ac.signal });
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      const total = Number(res.headers.get('content-length') || 0);
      out = await fsp.open(dest, 'w');
      let got = 0;
      for await (const chunk of res.body) {
        kick();
        got += chunk.length;
        if (got > 200 * 1048576) throw new Error('the download is far larger than expected');
        await out.write(Buffer.from(chunk));
        onPct(total ? Math.round((got / total) * 100) : -1);
      }
    } finally {
      clearTimeout(idle);
      job.abort = null;
      if (out) await out.close().catch(() => {});
    }
  }

  // A new, empty folder that only administrators and Windows itself can write to, so
  // nothing running without admin rights can swap Ventoy's files (or a driver pack being
  // checked) before they are used. Each one is recorded, so bootdrive:list can later
  // remove one a crash left behind without ever touching a folder it didn't make.
  async function bootLockedDir(prefix) {
    const pre = prefix === undefined ? 'tm-ventoy-' : String(prefix);
    if (!/^tm-(ventoy|drv)-$/.test(pre)) throw new Error('Unknown working folder kind.');
    const root = process.env.SystemRoot || 'C:\\Windows';
    const name = pre + crypto.randomUUID();
    const dir = path.join(root, 'Temp', name);
    const icacls = path.join(root, 'System32', 'icacls.exe');
    await fsp.mkdir(dir);
    bootDrivers.markLive(name);
    await bootDrivers.recordLocked(getDataDir(), name).catch(() => {});
    execFileSync(icacls, [dir, '/setowner', '*S-1-5-32-544'], { stdio: 'ignore', windowsHide: true, timeout: 20000 });
    execFileSync(icacls, [dir, '/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F'], { stdio: 'ignore', windowsHide: true, timeout: 20000 });
    if ((await fsp.readdir(dir)).length) throw new Error('the folder was not empty');
    return dir;
  }

  // The Boot drive tab's one job slot, for handlers in other files: a new job, or null
  // when something else is running. releaseJob frees it and tells the page.
  const claimJob = () => { if (bootJob) return null; const j = bootNewJob(); bootJob = j; return j; };
  const releaseJob = (job) => { if (bootJob === job) bootJob = null; bootSend({ phase: 'done' }); };
  // Writes to <data>\Drivers-cache one at a time (storage drivers look-up and fetch).
  let cacheChain = Promise.resolve();
  const cacheLock = (fn) => { const run = cacheChain.then(fn, fn); cacheChain = run.catch(() => {}); return run; };

  // ---- Storage drivers for Windows Setup (bootdrive:drivers*) ----
  // Where a copy of the storage drivers may not go (S15): TM Toolset's own folders, the
  // installer library, temporary folders and Windows' own folders; never a network path,
  // never the root of the drive Windows runs from. Another drive's root is fine.
  const bootDrvFolderRules = () => {
    const sys = String(process.env.SystemDrive || 'C:').slice(0, 2).toUpperCase();
    return {
      local: (p) => /^[A-Za-z]:\\/.test(p),
      isSystemRoot: (p) => path.resolve(p).toUpperCase() === sys + '\\',
      avoid: [bootAppDir(), app.getAppPath(), getDataDir(), require('node:os').tmpdir(),
        process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.PORTABLE_EXECUTABLE_DIR],
    };
  };
  const bootDrvDeps = {
    claimJob, releaseJob, bootContext, bootSend, bootFail, bootHand, bootWasHanded, bootSticks,
    bootLockedDir, run7z, run7zCode, list7z, sevenZipVersion, sha256File, runPowerShellScript, tmLog,
    dialog, getWindow: () => mainWindow, getDataDir, readConfig, app, askDestructive, isElevated,
    bootMenuWrite: bootRunningStickMenu, bootStickMenuWrite, folderRules: bootDrvFolderRules,
    bootRepairRefusal, cacheLock, appRoot: () => app.getAppPath(),
  };
  bootDrivers.register(ipcMain, bootDrvDeps);
  // Menu sticks (the "TM Rescue" heading on this tab): rescue/menustick-ipc.js. It shares
  // the tab's one job slot and its stick rules, and never takes a path from the page.
  require('./rescue/menustick-ipc').register(ipcMain, Object.assign({}, bootDrvDeps, {
    isWinPE: IS_WINPE, bootdrive, bootStick, bootDriversStick, bootDrvDeps, bootFile, bootAppInfo, bootCopyApp, bootCopyKeys,
    bootStickTitle, cleanShown: (v) => cleanShown(v), brandName, bootDismount, isBusy: () => isBootBusy(),
    sticksScript: path.join(__dirname, 'bootdrive', 'sticks.ps1'),
    hasConfig: () => fsp.stat(getConfigPath()).then((st) => st.isFile(), () => false),
  }));

  // ---- Boot drive: the TM Rescue builder (rescueBuild:*), rescue/builder-ipc.js ----
  // The library's Windows ISOs as the builder needs them: describe()'s facts plus the
  // architecture and whether Microsoft's checksum matched.
  async function bootDescribed(ctx) {
    const ms = await bootdrive.loadMicrosoft(bootCache(), false);
    const out = [];
    for (const e of await bootdrive.listEntries(ctx.dir)) {
      let d = null;
      try { d = bootdrive.describe(e, ms, ctx); } catch { continue; }
      const i = e.info && typeof e.info === 'object' ? e.info : {};
      out.push(Object.assign({}, d, { arch: String(i.arch || ''), genuine: (d.tags || []).some((t) => t.kind === 'ok' && /^Genuine/.test(t.text)) }));
    }
    return out;
  }
  require('./rescue/builder-ipc').register(ipcMain, {
    tmLog, runPowerShellScript, killTree, isWinPE: IS_WINPE, shell, isElevated,
    // PhoenixPE comes over https only, every redirect checked; the "online" check is a HEAD.
    fetch: (url, o) => (o && o.method === 'HEAD' ? fetch(url, o) : fetchHttpsOnly(url, o && o.signal)),
    bootContext, bootFile, bootSticks, describedEntries: bootDescribed,
    readManifest: bootdrive.readManifest, writeManifest: bootdrive.writeManifest, withManifest,
    hashAndCopy: bootdrive.hashAndCopy, plainOrMissing: bootStick.plainOrMissing, storageDir: bootDrivers.storageDir,
    sha256File, dismount: bootDismount, isBootBusy: () => !!bootJob,
    feedbackAdd: (a) => require('./feedback-store').add(getDataDir(), a),
  });

  async function bootVentoyZip(job, say) {
    const V = bootStick.VENTOY;
    const dir = path.join(getDataDir(), 'Ventoy');
    const zip = path.join(dir, V.zip);
    await fsp.mkdir(dir, { recursive: true });
    if (await fsp.stat(zip).then((s) => s.isFile(), () => false)) {
      if (await sha256File(zip) === V.sha256) return zip;
      await fsp.rm(zip, { force: true });
    }
    const tmp = zip + '.download';
    try {
      say('Downloading Ventoy ' + V.version + '…', -1);
      try { await bootDownload(V.url, tmp, job, (pct) => say('Downloading Ventoy ' + V.version + '…', pct)); }
      catch (e) { if (job.cancelled) throw new Error('Cancelled.'); throw new Error('Ventoy could not be downloaded (' + ((e && e.message) || e) + '). Check the internet connection and try again. Nothing on the stick was changed.'); }
      if (await sha256File(tmp) !== V.sha256) throw new Error('The Ventoy download failed its integrity check and was thrown away. Try again later. Nothing on the stick was changed.');
      await fsp.rename(tmp, zip);
    } finally { await fsp.rm(tmp, { force: true }).catch(() => {}); }
    return zip;
  }

  // Sticks this copy of TM Toolset has erased and made bootable: { key: Ventoy version }.
  // It lets a stick whose marker file never got written still be recognised as ours.
  const bootMadeFile = () => path.join(getDataDir(), 'Ventoy', 'made.json');
  async function bootMade() {
    try { const m = JSON.parse(await fsp.readFile(bootMadeFile(), 'utf8')); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; }
  }

  // The stick again, once Windows has caught up with a change to it.
  async function bootWaitStick(id, wantVentoy) {
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, i ? 2500 : 1500));
      try {
        const { sticks } = await bootSticks();
        const s = sticks.find((x) => x.disk.id === id);
        const v = s ? bootStick.firstVolume(s.disk) : null;
        if (s && (!wantVentoy || (s.disk.ventoy && v && v.fileSystem && v.freeBytes != null))) return s;
      } catch { /* try again */ }
    }
    return null;
  }

  ipcMain.handle('bootdrive:make', async (_evt, args) => {
    { const brBusy = bootRepairRefusal(); if (brBusy) return brBusy; }
    if (bootJob) return { ok: false, error: 'Something else is still running on this tab. Wait for it to finish.' };
    const job = bootNewJob();
    bootJob = job;
    const V = bootStick.VENTOY;
    const a = args && typeof args === 'object' ? args : {};
    let work = null; let stage = 0; let stages = 1;
    let touched = false;      // something on the stick has been changed
    let bootable = false;     // Ventoy finished on it in this run
    let ventoyError = null;   // Ventoy itself failed: reported even if Cancel was pressed meanwhile
    const say = (text, pct, noCancel) => { if (!job.cancelled || noCancel) bootSend({ phase: 'make', text: 'Step ' + stage + ' of ' + stages + ': ' + text, pct: typeof pct === 'number' ? pct : -1, noCancel: !!noCancel }); };
    const stop = () => { if (job.cancelled) throw new Error('Cancelled.'); };
    try {
      if (!isElevated()) throw new Error('Making a boot stick needs TM Toolset to be running as administrator. Close it and start it again as administrator.');
      const files = Array.isArray(a.files) ? [...new Set(a.files.map(String))] : [];
      if (files.length > 40) throw new Error('Too many installers were chosen.');
      const toolNames = Array.isArray(a.tools) ? [...new Set(a.tools.map(String))] : [];
      if (toolNames.length > 40) throw new Error('Too many tools were chosen.');
      const wantApp = !!a.app;
      // TM Rescue: main picks the ISO itself (newest bench-passed 2023 build, else newest).
      const wantRescue = a.rescue === true;
      const keys = a.keys === true;    // only when the page says so outright: a missing value never copies keys
      // Storage drivers (4.1): copied into TM-Tools\\Drivers\\Storage; automatic loading only
      // on a stick TM Toolset made, and only when asked for outright.
      const wantDrivers = a.drivers === true;
      let wantAuto = wantDrivers && a.autoLoad === true;
      // The branded boot menu: on unless the page says false (older callers keep it).
      const wantBrand = typeof a.brandMenu === 'boolean' ? a.brandMenu : true;

      // What is being copied, from the library as it is now.
      const first = await bootSticks();
      const ctx = first.ctx;
      if ((files.length || toolNames.length || wantRescue) && ctx.dirError) throw bootUnreachable(ctx);
      const drvLib = wantDrivers ? await bootDriversStick.libraryOf(bootDrvDeps, ctx) : null;
      if (wantDrivers && drvLib.state !== 'ready') throw new Error(drvLib.state === 'damaged' ? 'The storage drivers need fetching again before they can go on a stick. Press Get the storage drivers on the Boot drive page, or untick Storage drivers.' : "The storage drivers haven't been fetched yet. Press Get the storage drivers on the Boot drive page, or untick Storage drivers.");
      if (wantAuto && !bootDriversStick.injectHash(drvLib.index)) wantAuto = false;   // no Intel VMD or AMD RAID driver to load
      const lib = files.length || toolNames.length || wantRescue ? await bootdrive.readManifest(ctx.dir) : { items: {} };
      const srcs = [];
      for (const name of files) {
        const p = await bootFile(ctx, name);
        srcs.push({ name, path: p, size: (await fsp.stat(p)).size, rec: lib.items[name] && typeof lib.items[name] === 'object' ? lib.items[name] : null });
      }
      // Boot tools: their recorded checksum only counts while the size still matches.
      const libTools = lib.tools && typeof lib.tools === 'object' && !Array.isArray(lib.tools) ? lib.tools : {};
      for (const name of toolNames) {
        const p = await bootToolFile(ctx, name);
        const size = (await fsp.stat(p)).size;
        const r = libTools[name] && typeof libTools[name] === 'object' && libTools[name].size === size ? libTools[name] : null;
        srcs.push({ name, path: p, size, rec: r, tool: true });
      }
      let rescueCheck = null;   // the picked TM Rescue ISO, hashed once the cheap checks below pass
      if (wantRescue) {
        const pick = rescueBuilds.pickForSticks(await rescueBuilds.listBuilds(ctx.dir, lib));
        if (!pick) throw new Error('There is no TM Rescue build in the library that can go on a stick yet. Build one on the TM Rescue card first, or untick TM Rescue.');
        const p = path.join(rescueBuilds.rescueDir(ctx.dir), pick.file);
        rescueCheck = { p, pick };
        srcs.push({ name: bootStick.rescueStickName(pick.file), path: p, size: pick.size, rec: { sha256: pick.sha256, size: pick.size, from: pick.file, variant: pick.variant }, rescue: true });
      }
      const appInfo = wantApp ? await bootAppInfo() : null;
      if (wantApp && !appInfo.available) throw new Error('TM Toolset cannot be copied to the stick. ' + appInfo.why);

      // The stick, found by its key in a fresh listing.
      const pickStick = (list) => list.find((s) => s.info.key === String(a.key || ''));
      let target = pickStick(first.sticks);
      if (!target) throw new Error('That stick is no longer plugged in. Press Look again and choose it again.');
      if (!target.info.offered) throw new Error('That drive cannot be used. ' + target.info.why);
      if (String(a.seen || '') !== target.info.seen) throw new Error('The stick has changed since it was listed, so nothing was written. Press Look again, check it, and choose it again.');
      const id = target.disk.id;
      const mode = target.info.action;   // 'erase' or 'update'
      if (mode === 'erase') {
        const typed = String(a.confirm || '').trim().replace(/\s+/g, ' ').toUpperCase();
        if (typed !== target.info.phrase) throw new Error('Type ' + target.info.phrase + ' exactly to confirm erasing the stick.');
      }
      // Room: the whole stick when it is being erased, its free space otherwise.
      const drvBytes = wantDrivers ? drvLib.index.files.bytes : 0;
      const need = srcs.reduce((n, s) => n + s.size, 0) + (appInfo ? appInfo.bytes : 0) + drvBytes + (wantAuto ? 30 * 1048576 : 0);
      if (mode === 'erase' && need > target.disk.sizeBytes - 300 * 1048576) throw new Error('That is more than the stick can hold: ' + gbText(need) + ' chosen, and the stick is ' + gbText(target.disk.sizeBytes) + '. Untick something.');

      // TM Rescue: checked against the builder's SHA-256 after the quick checks above
      // (so a typing mistake or a replugged stick doesn't cost a read of the whole ISO)
      // and before main asks to erase, Ventoy runs or anything is written; checked
      // again as it is copied (hashAndCopy below).
      if (rescueCheck) {
        const { p, pick } = rescueCheck;
        bootSend({ phase: 'make', text: 'Checking the TM Rescue ISO is the one that was built…', pct: -1 });
        const chk = await rescueBuilds.checkIso(p, pick, job, (x, total) => { if (!job.cancelled) bootSend({ phase: 'make', text: 'Checking the TM Rescue ISO is the one that was built · ' + gbText(x) + ' of ' + gbText(total), pct: total ? Math.round((x / total) * 100) : -1 }); });
        if (!chk.ok) { tmLog('bootdrive', 'rescue-check', 'failed', chk.code); throw new Error(chk.why); }
        stop();
      }
      if (mode === 'erase') {
        // The typed phrase comes from the page, so it is not enough on its own: ask
        // again here, in a window of main's own, naming the stick as main sees it.
        const i = target.info;
        const yes = await askDestructive('Erase ' + bootStickTitle(i) + '?',
          (i.label ? 'Label: ' + cleanShown(i.label) + '\n' : '')
          + (i.known ? (i.items === 1 ? '1 file or folder' : i.items + ' files or folders') + ' on it, ' + gbText(i.usedBytes || 0) + ' used.' : 'What is on it could not be read: it may be locked, or in a format Windows cannot open.')
          + (keys ? '\n\nYour saved API keys and settings will be copied to it afterwards.' : '')
          + '\n\nEverything on this stick will be erased. This cannot be undone.',
          'Erase this stick');
        if (!yes) { job.cancelled = true; throw new Error('Cancelled.'); }
      } else if (keys && !(await bootStickHasKeys(target.info.letter))) {
        if (!(await bootAskKeys(target.info))) { job.cancelled = true; throw new Error('Cancelled.'); }
      }
      const upgrade = mode === 'update' && target.info.ventoyVersion && bootStick.cmpVer(target.info.ventoyVersion, V.version) < 0;
      const runVentoy = mode === 'erase' || upgrade;

      stages = (runVentoy ? 2 : 0) + (srcs.length ? 1 : 0) + (wantDrivers ? 1 : 0) + (keys ? 1 : 0) + (wantApp ? 1 : 0) + 1;

      if (runVentoy) {
        stage++;
        const cached = await bootVentoyZip(job, say);
        stop();
        say('Unpacking Ventoy…', -1);
        let root = null;
        try {
          work = await bootLockedDir();
          // Work from a copy inside the locked folder, and check that copy.
          const zip = path.join(work, V.zip);
          await fsp.copyFile(cached, zip);
          if (await sha256File(zip) !== V.sha256) throw new Error('the package changed after it was checked');
          await assertSafeArchive(zip);
          await fsp.mkdir(path.join(work, 'x'));
          await run7z(['x', zip, '-o' + path.join(work, 'x'), '-y']);
          root = await bootStick.ventoyRoot(path.join(work, 'x'));
        } catch (e) {
          throw new Error('Ventoy could not be unpacked safely (' + String((e && e.message) || e).slice(0, 160) + '). Nothing on the stick was changed.');
        }
        const ver = root ? String(await fsp.readFile(path.join(root, 'ventoy', 'version'), 'utf8').catch(() => '')).split(/\r?\n/)[0].trim() : '';
        if (!root || ver !== V.version) throw new Error('The Ventoy package is not what was expected and was not used. Nothing on the stick was changed.');
        stop();

        // Look at the stick once more, immediately before writing to it.
        const again = await bootSticks();
        const now = again.sticks.find((s) => s.disk.id === id);
        if (!now || now.disk.number !== target.disk.number || now.disk.sizeBytes !== target.disk.sizeBytes || !now.info.offered || now.info.action !== mode || now.info.key !== target.info.key || now.info.seen !== target.info.seen
          || (mode === 'erase' && now.info.phrase !== target.info.phrase)) {
          throw new Error('The stick changed while this was being prepared, so nothing was written. Press Look again and choose it again.');
        }
        stop();
        // And once more, this disk alone, with nothing slow between this and the write.
        const q = await runPowerShellScript({ scriptPath: path.join(__dirname, 'bootdrive', 'sticks.ps1'), scriptArgs: ['-Only', String(now.disk.number)], timeoutMs: 30000 }).catch(() => null);
        const qd = q && q.ok && Array.isArray(q.disks) && q.disks.length === 1 ? q.disks[0] : null;
        if (!qd || qd.id !== id || qd.number !== now.disk.number || qd.sizeBytes !== now.disk.sizeBytes || !qd.removable || qd.isSystem || qd.partsError || job.cancelled) {
          if (job.cancelled) throw new Error('Cancelled.');
          throw new Error('The stick changed while this was being prepared, so nothing was written. Press Look again and choose it again.');
        }
        stage++;
        const what = mode === 'erase' ? 'Erasing the stick and making it bootable' : 'Updating the boot loader';
        say(what + '… Do not unplug the stick.', -1, true);
        tmLog('bootdrive', 'ventoy', 'start', mode + ' disk ' + now.disk.number + ' ' + gbText(now.disk.sizeBytes));
        const r = await bootStick.runVentoy(root, mode === 'erase' ? 'install' : 'update', now.disk.number, (pct) => say(what + '… Do not unplug the stick.', pct, true), 900000);
        if (r.start) touched = true;
        if (!r.ok) {
          tmLog('bootdrive', 'ventoy', 'failed', (r.timedOut ? 'timed out. ' : '') + r.log);
          if (!r.start) throw new Error('Windows would not start the Ventoy installer (' + r.log + '). Antivirus may have blocked it. Nothing on the stick was changed.');
          ventoyError = new Error((r.timedOut ? 'Ventoy took too long and was stopped.' : 'Ventoy could not prepare the stick.') + ' Close any Explorer windows showing the stick, unplug it, plug it back in and try again.' + (r.log ? ' Ventoy said: ' + r.log : '') + (mode === 'erase' ? ' The stick may have been partly erased.' : ''));
          throw ventoyError;
        }
        bootable = true;
        tmLog('bootdrive', 'ventoy', 'ok', mode + ' ' + V.version);
        try { const made = await bootMade(); made[target.info.key] = V.version; await fsp.writeFile(bootMadeFile(), JSON.stringify(made, null, 2) + '\n', 'utf8'); } catch { /* the marker file on the stick is the main record */ }
        say('Waiting for Windows to show the stick…', -1, true);
        target = await bootWaitStick(id, true);
        if (!target) throw new Error('The stick is now bootable, but Windows has not shown it again. Unplug it, plug it back in, press Look again and choose it to copy the installers.');
        // Note what was made straight away, so a run that stops later still leaves a
        // stick TM Toolset recognises as its own.
        const v0 = bootStick.firstVolume(target.disk);
        if (v0) {
          // Never through a link: on a stick someone else prepared it could point at this PC.
          await bootStick.plainOrMissing(path.join(v0.letter + ':\\', 'ventoy'), true);
          await bootStick.plainOrMissing(path.join(v0.letter + ':\\', 'ventoy', bootStick.MARKER), false);
          await fsp.mkdir(path.join(v0.letter + ':\\', 'ventoy'), { recursive: true });
          await fsp.writeFile(path.join(v0.letter + ':\\', 'ventoy', bootStick.MARKER), JSON.stringify({ ventoy: V.version, made: new Date().toISOString(), by: 'TM Toolset ' + app.getVersion(), localAccount: !!a.localAccount, skipChecks: !!a.skipChecks, brandMenu: wantBrand }, null, 2) + '\n', 'utf8');
        }
      }

      const vol = bootStick.firstVolume(target.disk);
      if (!target.disk.ventoy || !vol) throw new Error('The stick could not be opened. Unplug it, plug it back in and press Look again.');
      const L = vol.letter;
      const stickBoot = path.join(L + ':\\', 'TM-Boot');
      const stickIso = bootdrive.isoDir(stickBoot);
      const stickTools = bootTools.toolsDir(stickBoot);
      const stickRescue = path.join(stickBoot, bootStick.RESCUE_DIR);
      // Only a stick TM Toolset made has its boot menu settings written. Someone else's
      // Ventoy stick keeps its own ventoy.json untouched.
      const madeVer = (await bootMade())[target.info.key];
      const ours = !!(await bootStick.readMarker(L)) || typeof madeVer === 'string';
      // A link (symlink or junction) in place of any folder or file written below is
      // refused, never written through: on a stick someone else prepared it could
      // point at a folder on this PC.
      await bootStick.plainOrMissing(stickBoot, true);
      await bootStick.plainOrMissing(stickIso, true);
      await bootStick.plainOrMissing(stickTools, true);
      await bootStick.plainOrMissing(stickRescue, true);
      // TM Rescue finds this stick by TM-Tools\.tm-rescue (rescue/builder.js startupText).
      const stickToolsRoot = path.join(L + ':\\', rescueSlots.TOOLS_DIR);
      const stickRescueMark = path.join(stickToolsRoot, rescueSlots.MARKER);
      if (wantRescue) { await bootStick.plainOrMissing(stickToolsRoot, true); await bootStick.plainOrMissing(stickRescueMark, false); }
      await bootStick.plainOrMissing(path.join(L + ':\\', 'ventoy'), true);
      await bootStick.plainOrMissing(path.join(L + ':\\', 'ventoy', 'ventoy.json'), false);
      await bootStick.plainOrMissing(path.join(L + ':\\', 'ventoy', bootStick.MARKER), false);
      touched = true;
      await fsp.mkdir(stickIso, { recursive: true });
      await bootdrive.cleanParts(stickBoot);
      await bootTools.cleanParts(stickBoot);
      for (const d of [stickIso, stickTools, stickRescue]) {
        for (const n of await fsp.readdir(d).catch(() => [])) { if (/\.iso\.tmcheck(\.tmcopy)?$/i.test(n)) await fsp.rm(path.join(d, n), { force: true }).catch(() => {}); }
      }
      const sm = await bootdrive.readManifest(stickBoot);
      if (!sm.tools || typeof sm.tools !== 'object' || Array.isArray(sm.tools)) sm.tools = {};
      if (srcs.some((s) => s.tool)) await fsp.mkdir(stickTools, { recursive: true });
      if (!sm.rescue || typeof sm.rescue !== 'object' || Array.isArray(sm.rescue)) sm.rescue = {};
      if (srcs.some((s) => s.rescue)) await fsp.mkdir(stickRescue, { recursive: true });
      const destDir = (s) => (s.rescue ? stickRescue : s.tool ? stickTools : stickIso);
      const recOf = (s) => (s.rescue ? sm.rescue : s.tool ? sm.tools : sm.items);

      // Installers: copied, then read back from the stick and compared.
      let copied = 0; let skipped = 0;
      const todo = [];
      {
        if (srcs.length) stage++;
        for (const s of srcs) {
          const have = await fsp.stat(path.join(destDir(s), s.name)).catch(() => null);
          const rec = recOf(s)[s.name];
          if (have && have.size === s.size && rec && s.rec && rec.sha256 && rec.sha256 === s.rec.sha256) skipped++; else todo.push(s);
        }
        const free = await fsp.statfs(L + ':\\').then((x) => Number(x.bavail) * Number(x.bsize), () => null);
        const fsName = String(vol.fileSystem || '');
        const big = todo.find((s) => /^FAT/i.test(fsName) && s.size >= 4294967295);
        if (big) throw new Error('This stick is formatted as ' + fsName + ', which cannot hold a file over 4 GB, and ' + big.name + ' is ' + gbText(big.size) + '. Nothing was copied.');
        // TM Toolset files already on the stick are replaced, so they don't need new room.
        const appNew = appInfo ? Math.max(0, appInfo.bytes - (await bootStick.treeSize(path.join(L + ':\\', 'TM-Toolset'), bootAppSkip)).bytes) : 0;
        const bytes = todo.reduce((n, s) => n + s.size, 0) + appNew;
        if (free != null && bytes && bytes + 64 * 1048576 > free) throw new Error('Not enough room on the stick: ' + gbText(bytes) + ' to copy and ' + gbText(free) + ' free. Untick something. Nothing was copied.');
        for (const s of todo) {
          stop();
          const dest = path.join(destDir(s), s.name);
          const n = ' (' + (todo.indexOf(s) + 1) + ' of ' + todo.length + ')';
          // Copied under a working name and only moved into place once it has been read
          // back and matches, so an installer of the same name already on the stick is
          // never lost to a copy that failed or was cancelled.
          const hold = dest + '.tmcheck';
          let done; let back; let placed = false;   // placed: the working file exists
          try {
            done = await bootdrive.hashAndCopy(s.path, hold, job, (x, total) => say('Copying ' + s.name + n + ' · ' + gbText(x) + ' of ' + gbText(total), total ? Math.round((x / total) * 100) : -1));
            placed = true;
            back = await bootdrive.hashAndCopy(hold, null, job, (x, total) => say('Checking the copy of ' + s.name + n + ' · ' + gbText(x) + ' of ' + gbText(total), total ? Math.round((x / total) * 100) : -1));
          } catch (e) {
            if (placed) await fsp.rm(hold, { force: true }).catch(() => {});
            if (job.cancelled) throw new Error('Cancelled.');
            if (e && (e.code === 'EFBIG' || e.code === 'ENOSPC')) throw new Error('The stick could not hold ' + s.name + ' (' + e.code + '): it is full, or formatted as FAT32, which cannot hold a file over 4 GB.');
            throw new Error('Copying ' + s.name + ' stopped part-way' + (e && e.code ? ' (' + e.code + ')' : '') + '. Check the stick is still plugged in, then choose it again to carry on.');
          }
          if (back.sha256 !== done.sha256) {
            await fsp.rm(hold, { force: true }).catch(() => {});
            throw new Error('The copy of ' + s.name + ' on the stick does not match the original, so it was removed. The stick may be faulty: try again, or use another stick.');
          }
          if (s.rec && s.rec.sha256 && s.rec.sha256 !== done.sha256) {
            await fsp.rm(hold, { force: true }).catch(() => {});
            throw new Error(s.name + ' has changed since it was ' + (s.rescue ? 'built' : s.tool ? 'added' : 'checked') + ', so it was not put on the stick. ' + (s.rescue ? 'Build TM Rescue again on the TM Rescue card.' : s.tool ? 'Remove it from Other boot tools and add it again.' : 'Press Check again on it in the installer list first.'));
          }
          await fsp.rename(hold, dest);
          recOf(s)[s.name] = Object.assign({}, s.rec || { added: new Date().toISOString() }, { size: done.size, sha256: done.sha256 });
          await bootdrive.writeManifest(stickBoot, sm);
          copied++;
        }
      }

      // TM Rescue: the one just put on (or already there) is the boot menu's default,
      // older ones this app put there are taken off (two would show in the menu), and
      // the stick gets the marker TM Rescue finds it by.
      let rescueRemoved = 0;
      {
        const r = srcs.find((s) => s.rescue);
        if (r && sm.rescue[r.name]) {
          sm.rescueDefault = r.name;
          for (const n of bootStick.rescueStale(await fsp.readdir(stickRescue).catch(() => []), sm.rescue, r.name)) {
            const p = path.join(stickRescue, n);
            const st = await fsp.lstat(p).catch(() => null);
            if (!st || !st.isFile() || st.isSymbolicLink()) continue;
            try { await fsp.rm(p); delete sm.rescue[n]; rescueRemoved++; } catch { /* in use: the boot menu still lists it with its month */ }
          }
          await bootdrive.writeManifest(stickBoot, sm);
          await bootStick.plainOrMissing(stickToolsRoot, true);
          await bootStick.plainOrMissing(stickRescueMark, false);
          await fsp.mkdir(stickToolsRoot, { recursive: true });
          if (!fs.existsSync(stickRescueMark)) await fsp.writeFile(stickRescueMark, 'TM Rescue looks for this file to find the TM stick. Made by TM Toolset ' + app.getVersion() + '.\r\n', 'utf8');
        }
      }

      // Storage drivers into TM-Tools\\Drivers\\Storage (4.5), then automatic loading (4.8):
      // switched on when ticked, off when unticked on a stick that had it. A problem with
      // either never stops the Make: the keys, TM Toolset and the boot menu still go on,
      // and the done text says what happened to the drivers (only Stop ends it here).
      let drvDone = null;
      if (wantDrivers) {
        stage++;
        stop();
        say('Copying the storage drivers…', 0);
        const root = L + ':\\';
        const layout = ours ? 'boot' : 'plain';
        let dtmp = null;
        try {
          let r = null;
          try {
            dtmp = await bootLockedDir('tm-drv-');
            r = await bootDriversStick.copyDriversTo(bootDrvDeps, job, drvLib, root, {
              layout, tmp: dtmp, version: app.getVersion(),
              onBytes: (n, t) => say('Copying the storage drivers · ' + Math.round(n / 1048576) + ' of ' + Math.max(1, Math.round(t / 1048576)) + ' MB', t ? Math.round((n / t) * 100) : -1),
            });
          } catch (e) {
            if (job.cancelled || (e && e.code === 'ECANCELLED')) throw new Error('Cancelled.');
            tmLog('bootdrive', 'make-drivers', 'failed', String((e && e.code) || 'error').slice(0, 20));
            drvDone = { failed: true, error: bootDriversStick.copyError(e, L + ':', layout) };
          }
          if (r) {
            drvDone = { copied: r.copied, upToDate: !r.copied && !r.removed, keptOld: r.keptOld, autoLoad: false };
            if (ours) {
              let turning = '';
              try {
                const m = await bootDriversStick.readMarkerAt(root);
                if (wantAuto) {
                  turning = 'on';
                  say('Setting up automatic loading…', -1);
                  // A freshly erased stick has no ventoy folder or marker yet: both are made here
                  // (with this run's settings) so the menu written next is already right.
                  await fsp.mkdir(path.join(root, 'ventoy'), { recursive: true });
                  await bootDriversStick.writeMarkerAt(root, { localAccount: !!a.localAccount, skipChecks: !!a.skipChecks, brandMenu: wantBrand });
                  await bootDriversStick.setAutoLoad(bootDrvDeps, job, root, true, { src: drvLib, tmp: dtmp, writeMenu: bootStickMenuWrite });
                  drvDone.autoLoad = true;
                } else if (m && m.autoLoad === true) {
                  turning = 'off';
                  say('Switching automatic loading off…', -1);
                  await bootDriversStick.setAutoLoad(bootDrvDeps, job, root, false, { writeMenu: bootStickMenuWrite });
                }
              } catch (e) {
                if (job.cancelled || (e && e.code === 'ECANCELLED')) throw new Error('Cancelled.');
                const code = String((e && e.code) || 'error').slice(0, 20);
                tmLog('bootdrive', 'make-autoload', 'failed', (turning || '-') + ', ' + code);
                drvDone.autoLoadFailed = turning || 'on';
                drvDone.autoLoadCode = /^E[A-Z0-9]+$/.test(code) ? code : '';
              }
            }
            tmLog('bootdrive', 'make-drivers', 'ok', layout + ', ' + r.copied + ' copied, ' + r.skipped + ' already there, ' + r.removed + ' old removed' + (drvDone.autoLoad ? ', autoload on' : drvDone.autoLoadFailed ? ', autoload failed' : ''));
          }
        } finally {
          if (dtmp) await fsp.rm(dtmp, { recursive: true, force: true }).catch(() => {});
        }
      }

      // Your saved keys and settings: this PC's copy replaces the one on the stick every
      // time it is ticked, so keys never have to be typed in again.
      if (keys) {
        stage++;
        stop();
        say('Copying your saved keys and settings…', -1);
        try {
          await bootCopyKeys(L);
        } catch (e) {
          throw new Error("Your saved keys and settings couldn't be copied to the stick" + (e && e.code ? ' (' + e.code + ')' : '') + '. Choose the stick again to carry on.');
        }
      }

      // TM Toolset itself. The settings file is only written by the step above.
      if (wantApp) {
        stage++;
        stop();
        say('Copying TM Toolset…', 0);
        try {
          await bootCopyApp(L, job, (got) => say('Copying TM Toolset · ' + gbText(got) + ' of ' + gbText(appInfo.bytes), appInfo.bytes ? Math.min(100, Math.round((got / appInfo.bytes) * 100)) : -1));
        } catch (e) {
          if (job.cancelled) throw new Error('Cancelled.');
          throw new Error('Copying TM Toolset to the stick stopped part-way' + (e && e.code ? ' (' + e.code + ')' : '') + '. Choose the stick again to carry on.');
        }
      }

      // Ventoy's settings for this stick, and TM Toolset's own note of what it made.
      stage++;
      stop();
      say('Writing the boot menu…', -1);
      const vdir = path.join(L + ':\\', 'ventoy');
      if (ours) await fsp.mkdir(vdir, { recursive: true });
      const marker = await bootStick.readMarker(L);
      const cfgFile = path.join(vdir, 'ventoy.json');
      const built = await bootMenu(stickBoot, sm, ctx);
      const menu = built.menu;
      const onStick = { length: built.wins };
      const toolsOnStick = { length: built.tools };
      const ventoyNow = runVentoy ? V.version : (marker && typeof marker.ventoy === 'string' ? marker.ventoy : (typeof madeVer === 'string' ? madeVer : null));
      // The marker keeps the storage drivers' automatic-loading state, and ventoy.json names
      // the drivers' files only while the marker asks for them and both are there (S11).
      const auto = marker && marker.autoLoad === true;
      if (ours) await fsp.writeFile(path.join(vdir, bootStick.MARKER), JSON.stringify(Object.assign({ ventoy: ventoyNow, made: new Date().toISOString(), by: 'TM Toolset ' + app.getVersion(), localAccount: !!a.localAccount, skipChecks: !!a.skipChecks, brandMenu: wantBrand },
        auto ? { autoLoad: true, autoLoadSet: typeof marker.autoLoadSet === 'string' ? marker.autoLoadSet : undefined } : (marker && marker.autoLoad === false ? { autoLoad: false } : {})), null, 2) + '\n', 'utf8');
      // The branded menu's files go on first; if they can't, ventoy.json leaves the theme out.
      const theme = ours && wantBrand !== false ? await bootThemeWrite(L + ':\\', menu) : null;
      if (ours) await fsp.writeFile(cfgFile, bootStick.ventoyJson(menu, { localAccount: !!a.localAccount, skipChecks: !!a.skipChecks, drivers: auto && await bootDriversStick.menuDriversFlag(L + ':\\'), theme: theme || undefined, rescue: built.rescueDefault || undefined }), 'utf8');

      tmLog('bootdrive', 'make', 'ok', mode + ', ' + copied + ' copied, ' + skipped + ' already there, ' + onStick.length + ' on the stick' + (wantApp ? ', app copied' : ''));
      return { ok: true, data: { letter: L, mode, ventoy: ventoyNow, upgraded: !!upgrade, copied, skipped, onStick: onStick.length, toolsOnStick: toolsOnStick.length, app: wantApp, keys, menu: ours, drivers: drvDone, rescue: built.rescue ? { first: !!(ours && built.rescueDefault), removed: rescueRemoved } : null } };
    } catch (err) {
      let msg = String((err && err.message) || err);
      if (job.cancelled && !ventoyError) {
        return { ok: false, cancelled: true, touched, error: !touched ? 'Cancelled. Nothing on the stick was changed.'
          : (bootable ? 'Stopped. The stick is bootable, but not everything was copied.' : 'Stopped. Not everything was copied to the stick.') + ' Choose it again to finish.' };
      }
      // A raw file error from the stick (pulled out, not ready yet): say what to do.
      if (err && err.code === 'ELINK') msg = "There is a link on the stick where TM Toolset's folders or files should be, so it was not written to. Delete the link from the stick, or use another stick, then try again.";
      else if (err && typeof err.code === 'string' && /^E[A-Z]+$/.test(err.code) && touched) msg = (bootable ? 'The stick is bootable, but it' : 'The stick') + ' could not be written to (' + err.code + '). Unplug it, plug it back in, press Look again and choose it again to finish.';
      tmLog('bootdrive', 'make', 'failed', msg);
      return { ok: false, error: msg.slice(0, 500), touched };
    } finally {
      if (work) await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
      bootJob = null;
      bootSend({ phase: 'done' });
    }
  });

  // Add or update TM Toolset on a stick, and/or copy this PC's saved settings to it.
  // Never erases and never touches the boot loader: files are only added or replaced
  // inside <stick>:\\TM-Toolset. The stick is found by its key in a fresh listing and
  // must pass the same "never offered" rules as the Make screen.
  ipcMain.handle('bootdrive:toolset', async (_evt, args) => {
    if (bootJob) return { ok: false, error: 'Something else is still running on this tab. Wait for it to finish.' };
    const job = bootNewJob();
    bootJob = job;
    const a = args && typeof args === 'object' ? args : {};
    const wantApp = !!a.app; const wantKeys = !!a.keys;
    let partial = false;     // the app copy was started and has not finished
    let L = '';
    const say = (text, pct) => { if (!job.cancelled) bootSend({ phase: 'toolset', text, pct: typeof pct === 'number' ? pct : -1 }); };
    try {
      if (!wantApp && !wantKeys) throw new Error('Nothing was chosen to copy.');
      const { sticks, appDisk, reserved } = await bootSticks();
      const s = sticks.find((x) => x.info.key === String(a.key || ''));
      if (!s) throw new Error('That stick is no longer plugged in. Press Check for updates and try again.');
      const t = bootStick.fileTarget(s.disk, appDisk, reserved);
      if (!t.ok) throw new Error('That drive cannot be used. ' + t.why);
      L = t.letter;
      const { dest } = await bootToolsetDir(L);
      const cfg = getConfigPath();
      if (wantKeys && !(await fsp.stat(cfg).then((x) => x.isFile(), () => false))) {
        if (!wantApp) throw new Error('There are no saved keys or settings on this PC yet, so there is nothing to copy.');
      }
      // Asked before anything is copied, and only the first time keys go onto this stick.
      if (wantKeys && await fsp.stat(cfg).then((x) => x.isFile(), () => false) && !(await bootStickHasKeys(L))) {
        if (!(await bootAskKeys(s.info))) { job.cancelled = true; throw new Error('Cancelled.'); }
      }
      let version = null;
      if (wantApp) {
        const info = await bootAppInfo();
        if (!info.available) throw new Error('TM Toolset cannot be copied to the stick. ' + info.why);
        const ts = await bootStick.readToolset(L);
        if (ts.version && bootStick.cmpVer(ts.version, info.version) > 0) throw new Error('The stick has a newer TM Toolset (' + ts.version + ') than this PC (' + info.version + '), so it was left alone.' + (ts.partial ? ' Finish the copy from a PC that has TM Toolset ' + ts.version + ' or newer.' : ''));
        // Files already on the stick are replaced, so they don't need new room.
        const have = (await bootStick.treeSize(dest, bootAppSkip)).bytes;
        const need = Math.max(0, info.bytes - have) + 64 * 1048576;
        const free = await fsp.statfs(L + ':\\').then((x) => Number(x.bavail) * Number(x.bsize), () => null);
        if (free != null && need > free) throw new Error('Not enough room on the stick: TM Toolset needs about ' + gbText(need) + ' and ' + gbText(free) + ' is free. Nothing was copied.');
        if (job.cancelled) throw new Error('Cancelled.');
        say('Copying TM Toolset ' + info.version + ' to ' + L + ':…', 0);
        tmLog('bootdrive', 'toolset', 'start', (ts.present ? 'update from ' + ts.version : 'add') + ' to ' + info.version);
        partial = true;
        await bootCopyApp(L, job, (got) => say('Copying TM Toolset to ' + L + ': · ' + gbText(got) + ' of ' + gbText(info.bytes), info.bytes ? Math.min(100, Math.round((got / info.bytes) * 100)) : -1));
        partial = false;
        version = info.version;
      }
      let keys = false;
      if (wantKeys && await fsp.stat(cfg).then((x) => x.isFile(), () => false)) {
        // Small and quick, so a Cancel that arrives this late is not acted on: what was
        // asked for is finished and reported as done.
        if (job.cancelled && !wantApp) throw new Error('Cancelled.');
        bootSend({ phase: 'toolset', text: 'Copying your saved keys and settings to ' + L + ':…', pct: -1 });
        await bootCopyKeys(L);
        keys = true;
      }
      tmLog('bootdrive', 'toolset', 'ok', (wantApp ? 'app ' + version : 'no app') + (keys ? ', settings copied' : ''));
      return { ok: true, data: { letter: L, app: wantApp, keys, version } };
    } catch (err) {
      const code = err && typeof err.code === 'string' ? err.code : '';
      let msg = String((err && err.message) || err);
      if (code === 'ELINK') msg = 'There is a link on the stick' + (L ? ' (' + L + ':)' : '') + " where TM Toolset's folder or files should be, so it was not written to. Delete the TM-Toolset folder on the stick and try again.";
      else if (job.cancelled) msg = partial ? 'Stopped. TM Toolset on ' + L + ': is only part-copied. Press Finish copying on its card to complete it.' : 'Cancelled. Nothing on the stick was changed.';
      else if (code === 'ENOSPC') msg = 'The stick (' + L + ':) is full, so the copy stopped part-way. Free some space on it and try again.';
      else if (code === 'EVERIFY') msg = 'A file did not copy to the stick correctly, so the copy was stopped. The stick may be faulty: try again, or use another stick.';
      else if (/^E[A-Z]+$/.test(code)) msg = 'The stick' + (L ? ' (' + L + ':)' : '') + ' could not be written to (' + code + '). Check it is still plugged in, then try again.' + (partial ? ' TM Toolset on it is only part-copied.' : '');
      tmLog('bootdrive', 'toolset', job.cancelled ? 'cancelled' : 'failed', code || msg.slice(0, 120));
      return { ok: false, cancelled: !!job.cancelled, partial, error: msg.slice(0, 500) };
    } finally {
      bootJob = null;
      bootSend({ phase: 'done' });
    }
  });

  // ---- Drive health ----
  ipcMain.handle('drives:list', async () => {
    try {
      const data = await drives.runDrives();
      // Mark the drive TM Toolset runs from (the shop's own USB stick), so the
      // customer report and the Overview leave it out of the customer's drives.
      // The drive holding Windows is always the customer's own (systemDisk), even
      // when TM Toolset is run from it (a copy on C:, or a build run from the
      // repository): it is never marked as the stick and left out.
      try {
        const own = ownLetters();
        const sys = sysLetter();
        for (const d of (data && Array.isArray(data.drives) ? data.drives : [])) {
          const vols = Array.isArray(d && d.volumes) ? d.volumes : (d && d.volumes ? [d.volumes] : []);
          const letters = vols.map((v) => rootLetter(v && v.drive)).filter(Boolean);
          if (sys && letters.includes(sys)) d.systemDisk = true;
          else if (letters.some((l) => own.has(l))) d.appStick = true;
        }
      } catch { /* the list is still returned unmarked */ }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Drive optimisation: TRIM for SSDs, defrag for hard drives, weekly task ----
  // Only these actions; the drive letter is checked here before it reaches PowerShell.
  const DRIVE_OPT_ACTIONS = { info: false, analyse: true, retrim: true, defrag: true, trimon: false, taskon: false };
  // Defragmenting a big, full hard drive can take many hours, so the limit is long.
  const DRIVE_OPT_TIMEOUT = { info: 180000, analyse: 3600000, retrim: 1800000, defrag: 86400000, trimon: 120000, taskon: 120000 };
  let driveOptBusy = false;
  // If a defrag or analysis outlives its time limit, only our PowerShell is stopped:
  // Windows' optimiser may still be working on that drive. Don't start another one
  // on it for a while (restarting the app clears this).
  const driveOptStill = new Map();
  const STILL_MS = 6 * 3600000;
  ipcMain.handle('drives:optimise', async (_evt, a) => {
    const action = String((a && a.action) || '');
    if (!Object.prototype.hasOwnProperty.call(DRIVE_OPT_ACTIONS, action)) return { ok: false, error: 'Unknown action.' };
    const letter = String((a && a.letter) || '').toUpperCase();
    if (DRIVE_OPT_ACTIONS[action] && !/^[A-Z]$/.test(letter)) return { ok: false, error: 'Choose a drive first.' };
    if (action !== 'info' && driveOptBusy) return { ok: false, error: 'Another drive optimisation is still running.' };
    if (action !== 'info') { const brBusy = bootRepairRefusal(); if (brBusy) return brBusy; }
    const still = letter && driveOptStill.get(letter);
    if ((action === 'defrag' || action === 'analyse') && still && Date.now() - still < STILL_MS) return { ok: false, error: 'Windows may still be optimising ' + letter + ': from the earlier run. Wait until the drive goes quiet, then try again later.' };
    if (action !== 'info') driveOptBusy = true;
    const onProgress = (msg) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drives:test-progress', { kind: 'optimise', letter, msg: String(msg || '').slice(0, 200) }); };
    try {
      const args = ['-Action', action];
      if (DRIVE_OPT_ACTIONS[action]) args.push('-Letter', letter);
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'drives', 'optimise.ps1'), scriptArgs: args, timeoutMs: DRIVE_OPT_TIMEOUT[action], onProgress: action === 'info' ? undefined : onProgress });
      const ok = !!(data && data.ok);
      if (action !== 'info') tmLog('drives', action, ok ? 'ok' : 'refused', letter || 'pc');
      return { ok, data, error: ok ? null : ((data && data.error) || 'That did not work.') };
    } catch (err) {
      if (action !== 'info') tmLog('drives', action, 'error', letter || 'pc');
      const timedOut = /^Timed out/.test((err && err.message) || '');
      if (timedOut && (action === 'defrag' || action === 'analyse')) {
        driveOptStill.set(letter, Date.now());
        return { ok: false, timedOut: true, error: 'This is taking longer than expected, so TM Toolset stopped waiting. Windows may still be optimising ' + letter + ': in the background: leave the PC on and check again later.' };
      }
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      if (action !== 'info') driveOptBusy = false;
    }
  });

  // ---- Per-drive surface test (sampled raw read across the whole disk) ----
  ipcMain.handle('drives:surface', async (_evt, args) => {
    const disk = String((args && args.disk) != null ? args.disk : 0);
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drives:test-progress', { kind: 'surface', disk, msg });
    };
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'drives', 'surfacetest.ps1'),
        scriptArgs: ['-Disk', disk],
        onProgress,
        timeoutMs: 1800000,
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Per-drive speed test (sequential read, + write to a temp file) ----
  ipcMain.handle('drives:speed', async (_evt, args) => {
    const disk = String((args && args.disk) != null ? args.disk : 0);
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drives:test-progress', { kind: 'speed', disk, msg });
    };
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'drives', 'speedtest.ps1'),
        scriptArgs: ['-Disk', disk],
        onProgress,
        timeoutMs: 300000,
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Fake / counterfeit capacity test (write-verify fill test) ----
  // The script may run for six hours. A quarter of an hour before that it is
  // asked to stop (the same signal as the Cancel button), so it deletes its
  // test files and reports back instead of being cut off with the drive full.
  const CAP_LIMIT_MS = 6 * 3600000;
  const CAP_STOP_EARLY_MS = 15 * 60000;
  const capSentinel = () => path.join(process.env.TEMP || process.env.TMP || require('node:os').tmpdir(), 'TM-CAPTEST.cancel');
  // Test files left by a run that was cut short (timed out, crashed, cable
  // pulled). Only the test's own cap00000.bin files are removed, one by one, and
  // never through a link. Returns a message when the folder cannot be used.
  async function clearCapLeftovers(dir, letter) {
    let st;
    try { st = await fsp.lstat(dir); } catch { return ''; }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return 'There is a link or a file called TM-CAPTEST on drive ' + letter + ':, where the test keeps its files. Delete it, then run the test again.';
    }
    let names = [];
    try { names = await fsp.readdir(dir); } catch { /* treated as not empty below */ }
    for (const n of names) {
      if (!/^cap\d{5}\.bin$/i.test(n)) continue;
      const f = path.join(dir, n);
      try { if ((await fsp.lstat(f)).isFile()) await fsp.unlink(f); } catch { /* reported below if it is still there */ }
    }
    try { await fsp.rmdir(dir); } catch {
      return 'The TM-CAPTEST folder on drive ' + letter + ': holds files that are not from this test, or could not be emptied. Move or delete that folder, then run the test again.';
    }
    return '';
  }
  let capBusy = false;
  // Cancel pressed while main is still clearing leftovers, before the script
  // has started. The script deletes the cancel signal file when it starts, so
  // without this the Cancel would be lost and the test would run anyway.
  let capCancelEarly = false;
  ipcMain.handle('drives:capacity', async (_evt, args) => {
    const m = /^\s*([A-Za-z]):?\\?\s*$/.exec(String((args && args.path) || ''));
    if (!m) return { ok: false, refused: true, error: 'Choose a drive to test first.' };
    const letter = m[1].toUpperCase();
    const p = letter + ':\\';
    let maxGB = Number((args && args.maxGB) || 0) || 0;
    if (!(maxGB > 0) || maxGB > 65536) maxGB = 0;
    if (capBusy) return { ok: false, refused: true, error: 'A capacity test is already running. Wait for it to finish, or cancel it first.' };
    // It fills a drive with test files: never while a boot repair has a partition lettered.
    { const brBusy = bootRepairRefusal(); if (brBusy) return brBusy; }
    capBusy = true;
    capCancelEarly = false;
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drives:test-progress', { kind: 'capacity', path: p, msg });
    };
    const scriptArgs = ['-Path', p];
    if (maxGB > 0) scriptArgs.push('-MaxGB', String(maxGB));
    let stopEarly = null;
    let hitLimit = false;
    try {
      // The script refuses the Windows drive itself, so nothing is touched there.
      const isWindowsDrive = letter === String(process.env.SystemDrive || 'C:').slice(0, 1).toUpperCase();
      const blocked = isWindowsDrive ? '' : await clearCapLeftovers(p + 'TM-CAPTEST', letter);
      if (blocked) return { ok: false, refused: true, error: blocked };
      if (capCancelEarly) return { ok: true, data: { ok: true, cancelled: true } };
      stopEarly = setTimeout(() => { hitLimit = true; fsp.writeFile(capSentinel(), 'x').catch(() => {}); }, CAP_LIMIT_MS - CAP_STOP_EARLY_MS);
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'drives', 'capacitytest.ps1'),
        scriptArgs,
        onProgress,
        timeoutMs: CAP_LIMIT_MS,
      });
      if (hitLimit && data && data.cancelled) data.timeLimit = true;
      return { ok: true, data };
    } catch (err) {
      const msg = (err && err.message) || String(err);
      if (/^Timed out/.test(msg)) {
        return { ok: false, timedOut: true, error: 'The test did not finish within 6 hours and had to be stopped. Its test files may still be in a TM-CAPTEST folder on ' + letter + ': they are removed when you run the test again, or you can delete the folder yourself. Choose a smaller amount to test.' };
      }
      return { ok: false, error: msg };
    } finally {
      if (stopEarly) clearTimeout(stopEarly);
      capBusy = false;
    }
  });

  ipcMain.handle('drives:capacityCancel', async () => {
    try {
      if (capBusy) capCancelEarly = true;
      await fsp.writeFile(capSentinel(), 'x');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---- Crash analysis (blue-screen history, plain English) ----
  ipcMain.handle('crash:list', async () => {
    askPages.clear('crash');
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'crash', 'crash.ps1'),
        timeoutMs: 90000,
      });
      askPages.keepCrash(data);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Save the customer report as a standalone HTML file ----
  ipcMain.handle('report:saveHtml', async (_evt, args) => {
    const html = String((args && args.html) || '');
    try {
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: 'Save customer report',
        defaultPath: exportDefaultPath(reportBaseName(args && args.name), 'html', args && args.ticket),
        filters: [{ name: 'HTML page', extensions: ['html'] }],
      });
      if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };
      await fsp.writeFile(picked.filePath, html, 'utf8');
      return { ok: true, data: { path: picked.filePath }, path: picked.filePath };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Industry news (RSS aggregation) ----
  ipcMain.handle('news:fetch', async () => {
    try {
      return await news.fetchNews();
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Battery health ----
  // The script also returns the raw Windows battery report (base64). Parse it
  // here with the tested parser for the extra detail (runtime estimates,
  // capacity history, laptop model) and never pass the raw report on: it holds
  // the computer name and is large.
  function enrichBattery(data) {
    if (!data || typeof data !== 'object') return data;
    const raw = typeof data.reportXml === 'string' ? data.reportXml : '';
    delete data.reportXml;
    if (!raw || raw.length > 6 * 1024 * 1024) return data;
    let rep = null;
    try { rep = require('./battery/report').parse(Buffer.from(raw, 'base64').toString('utf8')); } catch { rep = null; }
    if (!rep) return data;
    data.reportRead = true;
    data.report = { scanTime: rep.scanTime, system: rep.system, runtime: rep.runtime, history: rep.history };
    const wear = (d, f) => (d > 0 && f != null ? Math.max(0, Math.round((1 - f / d) * 1000) / 10) : null);
    const ps = Array.isArray(data.batteries) ? data.batteries : (data.batteries ? [data.batteries] : []);
    if (!ps.length && rep.batteries.length) {
      // The script's own parse failed; fall back to the tested parser.
      data.batteries = rep.batteries.map((b) => Object.assign({}, b, { wearPct: wear(b.designCapacity, b.fullChargeCapacity) }));
      data.hasBattery = true;
    } else {
      data.batteries = ps.map((b, i) => {
        const r = rep.batteries[i];
        if (!r) return b;
        return Object.assign({}, b, { serial: r.serial, chemistry: b.chemistry || r.chemistry, relativeCapacity: !!(b.relativeCapacity || r.relativeCapacity), longTerm: r.longTerm });
      });
    }
    return data;
  }
  // Full Windows battery report (HTML) for the tech: written to the system temp
  // folder (overwritten each time, so no customer reports pile up on the stick)
  // and opened in the default browser.
  ipcMain.handle('battery:openReport', async () => {
    if (process.platform !== 'win32') return { ok: false, error: 'Only available on Windows.' };
    const out = path.join(require('os').tmpdir(), 'TM-Toolset-battery-report.html');
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'powercfg.exe');
    try {
      await new Promise((resolve, reject) => {
        require('node:child_process').execFile(exe, ['/batteryreport', '/output', out], { windowsHide: true, timeout: 45000 }, (err) => (err ? reject(err) : resolve()));
      });
      if (!fs.existsSync(out)) return { ok: false, error: 'Windows didn’t write the report.' };
      const e = await shell.openPath(out);
      return e ? { ok: false, error: e } : { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.killed) ? 'Windows took too long to write the report.' : 'Windows couldn’t write the battery report.' };
    }
  });
  ipcMain.handle('battery:list', async () => {
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'battery', 'battery.ps1'),
        timeoutMs: 60000,
      });
      enrichBattery(data);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Drivers & problem devices ----
  ipcMain.handle('devices:list', async () => {
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'devices', 'devices.ps1'),
        timeoutMs: 60000,
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Disk tools: cleanup (scan/clean) + disk-usage explorer ----
  const dtProgress = (kind) => (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('disktools:progress', { kind, msg });
  };
  ipcMain.handle('cleanup:scan', async () => {
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'disktools', 'cleanup.ps1'),
        scriptArgs: ['-Mode', 'scan'],
        onProgress: dtProgress('cleanup'),
        timeoutMs: 300000,
      });
      // The per-user categories belong to the account this (elevated) app runs
      // as, which is not always the person signed in. The page says whose.
      if (data && typeof data === 'object') {
        try { data.account = String(require('node:os').userInfo().username || '').slice(0, 60); } catch { /* leave it out */ }
      }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
  ipcMain.handle('cleanup:clean', async (_evt, args) => {
    const ids = String((args && args.ids) || '');
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'disktools', 'cleanup.ps1'),
        scriptArgs: ['-Mode', 'clean', '-Ids', ids],
        onProgress: dtProgress('cleanup'),
        timeoutMs: 600000,
      });
      tmLog('cleanup', 'clean junk (' + ids + ')', (data && data.error) ? 'error' : 'ok', (data && data.totalFreed != null) ? ('freed ' + data.totalFreed + ' bytes') : '');
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
  ipcMain.handle('disktools:volumes', async () => {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'disktools', 'volumes.ps1'), timeoutMs: 30000 });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
  ipcMain.handle('disktools:usbspeed', async (_evt, args) => {
    const p = String((args && args.path) || '');
    const sizeMB = Number((args && args.sizeMB) || 256) || 256;
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'disktools', 'usbspeed.ps1'),
        scriptArgs: ['-Path', p, '-SizeMB', String(sizeMB)],
        onProgress: dtProgress('usbspeed'),
        timeoutMs: 1800000,
      });
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('disktools:usbspeedCancel', async () => {
    try {
      const tmp = process.env.TEMP || process.env.TMP || require('node:os').tmpdir();
      await fsp.writeFile(path.join(tmp, 'TM-SPEEDTEST.cancel'), 'x');
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('diskusage:scan', async (_evt, args) => {
    const p = String((args && args.path) || 'C:\\');
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'disktools', 'diskusage.ps1'),
        scriptArgs: ['-Path', p],
        onProgress: dtProgress('usage'),
        timeoutMs: 1200000,
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Backup, Imaging & Cloning ----
  const backupProgress = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('backup:progress', msg);
  };

  ipcMain.handle('backup:map', async () => {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'backup', 'map.ps1'), timeoutMs: 90000 });
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Create or apply an image (systemimage / capture / apply) with live output.
  // ---- Guards for the operations that can destroy data ----
  // Nothing here trusts the page for the target or for the confirmation. Main
  // checks every value, refuses the Windows drive and the drive TM Toolset runs
  // from, re-reads the drive map so the question names what is really there,
  // asks in a window of its own (which a web page cannot press), and only then
  // builds the confirmation value the script expects.
  const driveLetterOf = (v) => { const m = /^\s*([A-Za-z]):?\\?\s*$/.exec(String(v == null ? '' : v)); return m ? m[1].toUpperCase() : ''; };
  const rootLetter = (p) => { const m = /^([A-Za-z]):/.exec(String(p || '')); return m ? m[1].toUpperCase() : ''; };
  function ownLetters() {
    const out = new Set();
    for (const p of [process.execPath, (() => { try { return getDataDir(); } catch { return ''; } })(), process.env.PORTABLE_EXECUTABLE_DIR]) {
      const l = rootLetter(p); if (l) out.add(l);
    }
    return out;
  }
  const sysLetter = () => rootLetter(process.env.SystemDrive || 'C:');
  const gbOf = (n) => { const v = Number(n); return Number.isFinite(v) && v > 0 ? (v >= 1e9 ? (v / 1e9).toFixed(v >= 1e10 ? 0 : 1) + ' GB' : Math.round(v / 1e6) + ' MB') : 'unknown size'; };
  const cleanShown = (v) => String(v == null ? '' : v).replace(/[^\x20-\x7E]/g, ' ').trim().slice(0, 60);
  async function liveDriveMap() {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'backup', 'map.ps1'), timeoutMs: 90000 });
      return (data && Array.isArray(data.disks)) ? data.disks : null;
    } catch { return null; }
  }
  function findPartition(disks, diskNo, partNo) {
    const d = (disks || []).find((x) => Number(x && x.number) === diskNo);
    const pt = d && (d.partitions || []).find((x) => Number(x && x.number) === partNo);
    return pt ? { disk: d, part: pt } : null;
  }
  function findByLetter(disks, letter) {
    for (const d of disks || []) for (const pt of (d.partitions || [])) if (String(pt.letter || '').toUpperCase() === letter) return { disk: d, part: pt };
    return null;
  }
  async function askDestructive(message, detail, okLabel) {
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['Cancel', okLabel], defaultId: 0, cancelId: 0, noLink: true,
      title: 'TM Toolset', message, detail,
    });
    return !!(r && r.response === 1);
  }
  const REFUSED = (error) => ({ ok: false, error });
  const CANCELLED = { ok: false, cancelled: true, error: 'Cancelled. Nothing was changed.' };
  const OWN_DRIVE_MSG = 'That is the drive TM Toolset is running from, so it was left alone.';
  const NO_RECHECK_MSG = 'The drives could not be re-checked just now, so nothing was changed. Press Refresh and try again.';

  // An image of a big drive over USB 2 can take most of a day. If one outlives
  // the limit only our PowerShell is stopped: DISM or Windows Backup may still
  // be working on that drive, so no other image or partition job is started on
  // it for a while (restarting the app clears this).
  const IMAGE_LIMIT_MS = 24 * 3600000;
  const imageStill = new Map();
  const imageStillOn = (letter) => { const at = letter && imageStill.get(letter); return !!(at && Date.now() - at < STILL_MS); };
  const imageStillMsg = (letter) => 'Windows may still be working on ' + letter + ': from an image job that ran past its time limit. Leave the PC on, wait until the drive goes quiet, then try again.';
  // What a log line may say about a failure: one of the scripts' short codes or
  // an exit code. A raw error message can hold a path, so it is not logged.
  const scriptFailure = (data) => {
    const code = String((data && data.error) || '');
    if (/^[a-z-]{1,30}$/.test(code)) return 'err ' + code;
    const exit = Number(data && data.exitCode);
    return Number.isInteger(exit) ? 'err exit ' + exit : 'err';
  };

  ipcMain.handle('backup:image', async (_evt, args) => {
    const brBusy = bootRepairRefusal(); if (brBusy) return brBusy;
    const a = args || {};
    const mode = String(a.mode || '');
    if (!['systemimage', 'capture', 'apply'].includes(mode)) return REFUSED('That imaging action is not recognised.');
    const scriptArgs = ['-Mode', mode];
    let busyLetter = ''; // the drive this job writes to
    const pathOk = (v) => typeof v === 'string' && v.length > 2 && v.length < 400 && !/[\u0000-\u001f"<>|*?]/.test(v);
    if (mode === 'systemimage') {
      const tgt = driveLetterOf(a.target);
      if (!tgt) return REFUSED('Choose the drive to save the system image to.');
      const inc = a.source ? driveLetterOf(a.source) : '';
      if (a.source && !inc) return REFUSED('The drive to include is not a valid drive letter.');
      if (imageStillOn(tgt)) return REFUSED(imageStillMsg(tgt));
      busyLetter = tgt;
      if (inc) scriptArgs.push('-Source', inc + ':');
      scriptArgs.push('-Target', tgt + ':');
    } else if (mode === 'capture') {
      const src = driveLetterOf(a.source);
      if (!src) return REFUSED('Choose the drive to capture.');
      if (!pathOk(a.target) || !/\.wim$/i.test(a.target)) return REFUSED('Choose where to save the image. The file name must end in .wim.');
      busyLetter = rootLetter(a.target);
      if (imageStillOn(busyLetter)) return REFUSED(imageStillMsg(busyLetter));
      scriptArgs.push('-Source', src + ':', '-Target', a.target);
      if (a.name) scriptArgs.push('-Name', cleanShown(a.name));
    } else {
      const dest = driveLetterOf(a.applyTo);
      if (!dest) return REFUSED('Pick the drive to restore onto.');
      if (!pathOk(a.target) || !/\.wim$/i.test(a.target)) return REFUSED('Choose a .wim image file to restore.');
      const index = Number(a.index == null ? 1 : a.index);
      if (!Number.isInteger(index) || index < 1 || index > 99) return REFUSED('The image number must be between 1 and 99.');
      if (dest === sysLetter()) return REFUSED('That is the Windows drive of this PC. An image cannot be restored onto it from inside Windows.');
      if (ownLetters().has(dest)) return REFUSED(OWN_DRIVE_MSG);
      if (imageStillOn(dest)) return REFUSED(imageStillMsg(dest));
      busyLetter = dest;
      const disks = await liveDriveMap();
      if (!disks) return REFUSED(NO_RECHECK_MSG);
      const hit = findByLetter(disks, dest);
      if (!hit) return REFUSED('Drive ' + dest + ': is not there any more. Press Refresh and choose again.');
      if (hit.part.protected) return REFUSED('Drive ' + dest + ': is a protected Windows, boot or recovery volume, so it was left alone.');
      const yes = await askDestructive(
        'Restore the image onto ' + dest + ':?',
        'Drive ' + dest + ': ' + (cleanShown(hit.part.label) || 'no label') + ', ' + gbOf(hit.part.sizeBytes) + ', on ' + (cleanShown(hit.disk.model) || 'disk ' + hit.disk.number) + '.\n' +
        'Image: ' + path.basename(a.target) + '\n\n' +
        'Files from the image are written onto this drive and replace any files with the same names. This cannot be undone.',
        'Restore onto ' + dest + ':');
      if (!yes) return CANCELLED;
      scriptArgs.push('-Target', a.target, '-ApplyTo', dest + ':', '-Index', String(index), '-Confirm', dest + ':');
    }
    // Asked again: a boot repair may have started while the question was on screen.
    { const brLate = bootRepairRefusal(); if (brLate) return brLate; }
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'backup', 'image.ps1'),
        scriptArgs,
        onProgress: backupProgress,
        timeoutMs: IMAGE_LIMIT_MS,
      });
      tmLog('backup', mode, (data && data.ok) ? 'ok' : scriptFailure(data), backupLogWhere(a.target || a.applyTo || a.source));
      return { ok: true, data };
    } catch (err) {
      const msg = (err && err.message) || String(err);
      const where = busyLetter ? busyLetter + ':' : '';
      if (/^Timed out/.test(msg)) {
        tmLog('backup', mode, 'timed out', where);
        if (busyLetter) imageStill.set(busyLetter, Date.now());
        return {
          ok: false, timedOut: true,
          error: 'This is taking longer than expected, so TM Toolset stopped waiting. Windows may still be working on ' + (busyLetter ? 'drive ' + busyLetter : 'the drive') + '. Leave the PC on and do not start another image or partition job on that drive.'
            + (mode === 'apply' ? ' The restore is not complete; run it again before using the drive.' : ''),
        };
      }
      tmLog('backup', mode, 'failed', where);
      return { ok: false, error: msg };
    }
  });
  ipcMain.handle('backup:mount', async (_evt, args) => {
    const a = args || {};
    const scriptArgs = ['-Action', String(a.action || 'mount')];
    if (a.imagePath) scriptArgs.push('-ImagePath', String(a.imagePath));
    if (a.index != null) scriptArgs.push('-Index', String(a.index));
    if (a.mountDir)  scriptArgs.push('-MountDir', String(a.mountDir));
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'backup', 'mount.ps1'), scriptArgs, timeoutMs: 300000 });
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('backup:partition', async (_evt, args) => {
    const brBusy = bootRepairRefusal(); if (brBusy) return brBusy;
    const a = args || {};
    const action = String(a.action || '');
    if (!['letter', 'label', 'resize', 'format'].includes(action)) return REFUSED('That drive action is not recognised.');
    const disk = Number(a.disk); const part = Number(a.part);
    if (!Number.isInteger(disk) || disk < 0 || disk > 999 || !Number.isInteger(part) || part < 0 || part > 999) return REFUSED('The disk or partition number is not valid.');
    const scriptArgs = ['-Action', action, '-Disk', String(disk), '-Part', String(part)];
    if (action === 'letter') {
      const nl = driveLetterOf(a.newLetter);
      if (!nl) return REFUSED('Choose a drive letter from A to Z.');
      scriptArgs.push('-NewLetter', nl);
    }
    if (action === 'label' || action === 'format') {
      const lab = String(a.newLabel == null ? '' : a.newLabel).replace(/[^\x20-\x7E]/g, '').replace(/["\\/:*?<>|]/g, '').trim().slice(0, 32);
      if (lab) scriptArgs.push('-NewLabel', lab); // an empty label is the script's default
    }
    if (action === 'resize') {
      const mb = Number(a.sizeMB == null ? 0 : a.sizeMB);
      if (!Number.isInteger(mb) || mb < 0 || mb > 64000000) return REFUSED('The new size is not valid.');
      scriptArgs.push('-SizeMB', String(mb));
    }
    if (action !== 'label') {
      // These can break or wipe a drive, so look at what is really there first.
      const disks = await liveDriveMap();
      if (!disks) return REFUSED(NO_RECHECK_MSG);
      const hit = findPartition(disks, disk, part);
      if (!hit) return REFUSED('That partition is not there any more. Press Refresh and choose again.');
      const letter = String(hit.part.letter || '').toUpperCase();
      if (letter && ownLetters().has(letter)) return REFUSED(OWN_DRIVE_MSG);
      if (imageStillOn(letter)) return REFUSED(imageStillMsg(letter));
      if (action === 'format') {
        const fs_ = ['NTFS', 'EXFAT', 'FAT32', 'REFS'].includes(String(a.fsType || '').toUpperCase()) ? String(a.fsType).toUpperCase() : 'NTFS';
        if (hit.part.protected) return REFUSED('That is a protected Windows, boot or recovery volume, so it was left alone.');
        if (!letter) return REFUSED('That partition has no drive letter. Give it a letter first, then format it.');
        const yes = await askDestructive(
          'Format drive ' + letter + ':?',
          'Drive ' + letter + ': ' + (cleanShown(hit.part.label) || 'no label') + ', ' + gbOf(hit.part.sizeBytes) + ', on ' + (cleanShown(hit.disk.model) || 'disk ' + disk) + '.\n\n' +
          'Everything on this drive will be erased and it will be formatted as ' + fs_ + '. This cannot be undone.',
          'Erase and format ' + letter + ':');
        if (!yes) return CANCELLED;
        scriptArgs.push('-FsType', fs_, '-Confirm', letter + ':');
      }
    }
    // Asked again: a boot repair may have started while the question was on screen.
    { const brLate = bootRepairRefusal(); if (brLate) return brLate; }
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'backup', 'partition.ps1'), scriptArgs, timeoutMs: 1200000 });
      tmLog('partition', action, (data && data.ok) ? 'ok' : scriptFailure(data), 'disk ' + disk + ' part ' + part);
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('backup:pickImage', safe(async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose an image to mount or restore',
      properties: ['openFile'],
      filters: [{ name: 'Disk images', extensions: ['wim', 'vhdx', 'vhd', 'iso'] }, { name: 'All files', extensions: ['*'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  }, true));

  ipcMain.handle('backup:pickSaveWim', safe(async (_evt, args) => {
    const suggested = (String((args && args.name) || 'TM-image').replace(/[^\w.() -]+/g, '_').trim() || 'TM-image') + '.wim';
    const r = await dialog.showSaveDialog(mainWindow, {
      title: 'Save captured image as',
      defaultPath: suggested,
      filters: [{ name: 'Windows image', extensions: ['wim'] }],
    });
    return r.canceled ? null : r.filePath;
  }, true));

  ipcMain.handle('backup:openPath', async (_evt, p) => {
    // Reveal in Explorer rather than shell.openPath (which would EXECUTE/open a
    // renderer-supplied path with its default handler — a confused-deputy risk).
    try {
      const resolved = path.resolve(String(p || ''));
      if (!resolved || !fs.existsSync(resolved)) return false;
      shell.showItemInFolder(resolved);
      return true;
    } catch { return false; }
  });

  // Restarting the PC is asked about here, in a window of the app's own, so a
  // page can never restart a customer's PC by itself.
  ipcMain.handle('backup:bootRecovery', async () => {
    // Restarting in the middle of a boot repair would leave the boot partition half written.
    { const brBusy = bootRepairRefusal(); if (brBusy) return brBusy; }
    try {
      const yes = await askDestructive(
        'Restart this PC into Windows Recovery now?',
        'Save any open work first. The PC restarts a few seconds after you choose Restart.',
        'Restart into recovery');
      if (!yes) return CANCELLED;
      { const brLate = bootRepairRefusal(); if (brLate) return brLate; }
      const sd = spawn(sys32('shutdown.exe'), ['/r', '/o', '/t', '8'], { detached: true, stdio: 'ignore', windowsHide: true });
      sd.on('error', (e) => tmLog('backup', 'restart to recovery', 'failed', e.message));
      sd.unref();
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- One-click workshop backup (TrueNAS / SMB target) ----
  // Distinct channel names (backup:nav*) so they never collide with the imaging
  // handlers above. The live PowerShell output rides the same backup:progress
  // channel, so the existing onProgress listener in the renderer picks it up.
  ipcMain.handle('backup:navGetTarget', async () => {
    try { return { ok: true, data: await settings.getBackupPublic() }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('backup:navSaveTarget', async (_evt, args) => {
    try { return { ok: true, data: await settings.saveBackup(args || {}) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('backup:navTest', async (_evt, args) => {
    try {
      const data = await backupNas.test((args && args.target) || null, backupProgress);
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Every backup that wrote anything to the NAS goes in the register on the
  // stick with the date it should be deleted by (ticket number only, never a
  // name), and the page is told that date so it can show it and note it on the
  // ticket. That includes a run that failed or was stopped part-way: the files
  // it did copy are still on the NAS and must not be forgotten there.
  async function recordNasBackup(stage, job, data) {
    if (!data) return;
    const wroteSomething = data.ok === true || data.timedOut === true
      || (stage === 'image' ? (data.progress != null && Number(data.progress) >= 0) : (Number(data.totalFiles) > 0 || Number(data.totalBytes) > 0));
    if (!wroteSomething) return;
    data.partial = data.ok !== true;
    const infected = !!(job && job.infected === true);
    // The dates are worked out first, so the screen and the ticket note still
    // get the delete-by date when the register cannot be written (stick full
    // or write-protected).
    const now = Date.now();
    let keepDays = 30;
    try { keepDays = (await settings.getBackupPublic()).keepDays; } catch { /* keep the default */ }
    data.takenAt = backupRegister.isoDay(now);
    data.deleteAfter = backupRegister.deleteAfter(now, keepDays);
    data.keepDays = keepDays;
    const report = {};
    // A run that carried on from an earlier backup updates that backup's
    // entry (one entry per backup folder) and its delete-by date runs from
    // this run.
    const resumed = stage === 'files' && data.resumed === true;
    try {
      const entry = backupRegister.add(path.join(getDataDir(), 'backup-register.json'), {
        ticket: job && job.ticketNumber, stage, stamp: data.stamp, bytes: data.totalBytes, keepDays,
        partial: data.partial, infected, resumed, runs: Number(data.runCount),
      }, now, report);
      if (resumed && entry && typeof entry.deleteAfter === 'string') data.deleteAfter = entry.deleteAfter;
      if (report.copiedUnreadable) {
        tmLog('backup', 'register', 'unreadable, copy kept', 'new register started');
        data.registerNote = 'The backup register on the USB stick could not be read. A copy of it was kept on the stick and a new register was started. Check the copy before you delete old backups from the NAS.';
      }
      if (report.dropped) tmLog('backup', 'register', 'trimmed', report.dropped + ' past their delete-by date removed');
    } catch {
      // The backup itself succeeded; never fail it over the register.
      tmLog('backup', 'register', 'failed', 'not updated');
      data.registerNote = 'This backup could not be added to the backup register on the USB stick. Note its delete-by date somewhere else.';
    }
  }
  const nasFailed = async (stage, job, err) => {
    const timedOut = !!(err && err.timedOut);
    // stopped: the script started but ended with no answer (killed or crashed),
    // so part of a backup may be on the NAS.
    const stopped = !timedOut && !!(err && err.mayHaveWritten);
    tmLog('backup', 'nas-' + stage, timedOut ? 'timed out' : (stopped ? 'stopped' : 'failed'), nasLogDetail(job, null));
    const res = { ok: false, timedOut, error: (err && err.message) || String(err) };
    if (timedOut || stopped) {
      // A stage stopped after a day, or one that stopped part-way, may have
      // written to the NAS, so it is registered too (the page notes the
      // delete-by date on the ticket), under the folder the script said it was
      // writing to when it said so, so the next run can carry on from it.
      const stamp = /^\d{4}-\d{2}-\d{2}_\d{6}$/.test(String((err && err.stamp) || '')) ? err.stamp : '';
      const part = { ok: false, timedOut: true, stamp, resumed: !!(stamp && err.resumed === true) };
      await recordNasBackup(stage, job, part);
      Object.assign(res, { partial: true, stopped, stamp, resumed: part.resumed, takenAt: part.takenAt, deleteAfter: part.deleteAfter, keepDays: part.keepDays });
      if (part.registerNote) res.registerNote = part.registerNote;
    }
    return res;
  };

  // Before a file backup: is there already one of this PC for this job on the
  // NAS to carry on from? Copies nothing.
  ipcMain.handle('backup:navFindPrevious', async (_evt, args) => {
    const job = (args && args.job) || {};
    try {
      const data = await backupNas.findPrevious(job);
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('backup:navFiles', async (_evt, args) => {
    const brBusy = bootRepairRefusal(); if (brBusy) return brBusy;
    const job = (args && args.job) || {};
    try {
      const data = await backupNas.runFiles(job, backupProgress);
      tmLog('backup', 'nas-files', (data && data.ok) ? 'ok' : 'error', nasLogDetail(job, data));
      await recordNasBackup('files', job, data);
      return { ok: true, data };
    } catch (err) { return await nasFailed('files', job, err); }
  });

  ipcMain.handle('backup:navImage', async (_evt, args) => {
    const brBusy = bootRepairRefusal(); if (brBusy) return brBusy;
    const job = (args && args.job) || {};
    try {
      const data = await backupNas.runImage(job, backupProgress);
      tmLog('backup', 'nas-image', (data && data.ok) ? 'ok' : ('error' + ((data && data.exitCode) ? ' exit ' + Number(data.exitCode) : '')), nasLogDetail(job, data));
      await recordNasBackup('image', job, data);
      return { ok: true, data };
    } catch (err) { return await nasFailed('image', job, err); }
  });

  // ---- Drivers (offline library, scan/match/fix, Windows Update, catalog) ----
  const driversProgress = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drivers:progress', msg);
  };

  // The page never chooses a folder or a program by itself. A folder is only
  // accepted when the technician picked it in main's own dialog during this
  // run, a library package only when the last library list showed it, and the
  // SDIO program is saved by the dialog handler, never taken from the page.
  const pathKey = (p) => path.resolve(String(p == null ? '' : p)).toLowerCase();
  const pickedFolders = new Set();
  const wasPicked = (p) => typeof p === 'string' && !!p.trim() && pickedFolders.has(pathKey(p));
  const insideDir = (child, dir) => {
    const rel = path.relative(path.resolve(String(dir)), path.resolve(String(child)));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const isFileAt = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const isFolderAt = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  let libFolders = null; // package folders shown by the last library list

  ipcMain.handle('drivers:getLibrary', safe(async () => ({ path: await getDriverLib() })));
  ipcMain.handle('drivers:setLibrary', safe(async (_evt, args) => {
    const p = String((args && args.path) || '').trim();
    if (!p) return { ok: false };
    if (!wasPicked(p) || !isFolderAt(p)) return { ok: false, error: 'Choose the library folder with the Change button.' };
    libFolders = null;
    await updateConfig((cfg) => { cfg.driverLibrary = p; });
    try { await fsp.mkdir(p, { recursive: true }); } catch { /* ignore */ }
    return { ok: true, path: p };
  }));

  ipcMain.handle('drivers:scan', async () => {
    const lib = await getDriverLib();
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'drivers', 'scan.ps1'),
        scriptArgs: ['-Lib', lib],
        timeoutMs: 240000,
      });
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // ---- Start-up drivers check (drivers:startupCheck): reads only, advice only ----
  // Runs only when its button is pressed. It reads this PC's own Windows, so it
  // does not refuse while a boot repair runs (as drivers:scan does not).
  require('./drivers/startup-check').register(ipcMain, { runPowerShellScript, tmLog, progress: driversProgress });

  ipcMain.handle('drivers:library', async (_evt, args) => {
    const a = args || {};
    const action = String(a.action || '');
    if (!['list', 'index', 'harvest', 'import', 'install', 'remove'].includes(action)) return { ok: false, error: 'That library action is not recognised.' };
    const lib = await getDriverLib();
    const scriptArgs = ['-Action', action, '-Lib', lib];
    if (action === 'import') {
      if (!wasPicked(a.source) || !isFolderAt(a.source)) return { ok: false, error: 'Choose the folder to import with the Import a folder button.' };
      scriptArgs.push('-Source', path.resolve(a.source));
    } else if (action === 'install') {
      // One named driver at a time. Without a file, pnputil would add every
      // driver in the library (other PCs' drivers included) to this PC.
      const inf = typeof a.inf === 'string' ? a.inf.trim() : '';
      if (!inf) return { ok: false, error: 'No driver was chosen, so nothing was installed. Press Rescan and choose the driver to install.' };
      if (!/\.inf$/i.test(inf) || !insideDir(inf, lib) || !isFileAt(inf)) return { ok: false, error: 'That driver file is not in the driver library, so it was not installed. On the Library tab press Refresh list, then Rescan and try again.' };
      scriptArgs.push('-Inf', path.resolve(inf));
    } else if (action === 'remove') {
      const target = typeof a.target === 'string' ? a.target.trim() : '';
      if (!target || !libFolders || !libFolders.has(pathKey(target)) || !insideDir(target, lib)) return { ok: false, error: 'That package is not in the library list, so nothing was removed. Press Refresh list and try again.' };
      scriptArgs.push('-Target', path.resolve(target));
    }
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'drivers', 'library.ps1'),
        scriptArgs,
        onProgress: driversProgress,
        timeoutMs: 3600000, // up to 1h (big libraries)
      });
      if (action === 'list') {
        const pkgs = (data && data.summary && Array.isArray(data.summary.packages)) ? data.summary.packages : [];
        libFolders = new Set(pkgs.filter((p) => p && typeof p.folder === 'string' && p.folder).map((p) => pathKey(p.folder)));
      } else if (action === 'remove' && libFolders) {
        libFolders.delete(pathKey(a.target));
      }
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('drivers:wu', async (_evt, args) => {
    const mode = String((args && args.mode) || 'scan');
    if (mode !== 'scan' && mode !== 'install') return { ok: false, error: 'That Windows Update action is not recognised.' };
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'drivers', 'wu.ps1'),
        scriptArgs: ['-Mode', mode],
        onProgress: driversProgress,
        timeoutMs: 1800000,
      });
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('drivers:catalogSearch', async (_evt, args) => {
    try { return { ok: true, results: await catalogSearch(String((args && args.query) || '')) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('drivers:catalogDownload', async (_evt, args) => {
    const a = args || {};
    const lib = await getDriverLib();
    try {
      const r = await catalogDownload(String(a.id || ''), String(a.title || ''), lib, driversProgress);
      await runPowerShellScript({ scriptPath: path.join(__dirname, 'drivers', 'library.ps1'), scriptArgs: ['-Action', 'index', '-Lib', lib], timeoutMs: 900000 }).catch(() => {});
      return { ok: true, destDir: r.destDir, files: r.files.length };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('drivers:openLibrary', safe(async () => {
    const lib = await getDriverLib();
    try { await fsp.mkdir(lib, { recursive: true }); } catch { /* ignore */ }
    // Only ever open a folder: Windows would run a file handed to openPath.
    if (!isFolderAt(lib)) return false;
    shell.openPath(lib);
    return true;
  }));

  ipcMain.handle('drivers:pickFolder', safe(async () => {
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    pickedFolders.add(pathKey(r.filePaths[0]));
    return r.filePaths[0];
  }, true));

  // ---- Snappy Driver Installer integration (bundle + drive via CLI) ----
  ipcMain.handle('drivers:getSdi', safe(async () => {
    const cfg = await readConfig();
    const packs = (cfg.sdioPacks && typeof cfg.sdioPacks === 'string') ? cfg.sdioPacks : path.join(await getDriverLib(), 'SDI-DriverPacks');
    const exe = (cfg.sdioExe && typeof cfg.sdioExe === 'string') ? cfg.sdioExe : '';
    return { exe, packs, exists: !!(exe && fs.existsSync(exe)) };
  }));
  ipcMain.handle('drivers:setSdi', safe(async (_evt, args) => {
    // Only the packs folder is set here, and only to a folder picked in main's
    // dialog. The program is saved by drivers:pickSdiExe.
    const a = args || {};
    if (!wasPicked(a.packs) || !isFolderAt(a.packs)) return { ok: false, error: 'Choose the packs folder with the Change button.' };
    await updateConfig((cfg) => { cfg.sdioPacks = path.resolve(a.packs); });
    return { ok: true };
  }));
  ipcMain.handle('drivers:pickSdiExe', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Locate SDIO (Snappy Driver Installer) executable',
      properties: ['openFile'],
      filters: [{ name: 'SDIO', extensions: ['exe'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const exe = r.filePaths[0];
    if (!/\.exe$/i.test(exe) || !isFileAt(exe)) return { ok: false, error: 'That is not a program (.exe) file, so it was not saved. Choose the SDIO .exe file.' };
    await updateConfig((cfg) => { cfg.sdioExe = exe; });
    return exe;
  });
  ipcMain.handle('drivers:launchSdi', safe(async (_evt, args) => {
    const a = args || {};
    const cfg = await readConfig();
    // The program and folder come from the saved settings only, never from the page.
    const exe = (typeof cfg.sdioExe === 'string' ? cfg.sdioExe : '').trim();
    const packs = ((typeof cfg.sdioPacks === 'string' && cfg.sdioPacks.trim()) || path.join(await getDriverLib(), 'SDI-DriverPacks')).trim();
    if (!exe || !/\.exe$/i.test(exe) || !isFileAt(exe)) return { ok: false, error: 'not-found' };
    try { await fsp.mkdir(packs, { recursive: true }); } catch { /* ignore */ }
    const sdioArgs = ['-drp_dir:' + packs, '-index_dir:' + path.join(packs, 'indexes')];
    if (a.mode === 'checkupdates') sdioArgs.push('-checkupdates');
    try {
      spawn(exe, sdioArgs, { cwd: path.dirname(exe), detached: true, stdio: 'ignore', windowsHide: false }).unref();
      return { ok: true, packs };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }));

  // Built-in BitTorrent driverpack fetch (aria2 + 7za) -> extract -> re-index.
  // List the packs available in the torrent (idx / name / category / size).
  ipcMain.handle('drivers:packsList', async () => {
    const lib = await getDriverLib();
    packCancelled = false;
    try {
      const r = await driverpacks.listPacks(lib, driversProgress, (c) => { packChild = c; });
      return { ok: true, files: r.files };
    } catch (err) {
      if (packCancelled) return { ok: false, cancelled: true };
      return { ok: false, error: (err && err.message) || String(err) };
    } finally { packChild = null; }
  });

  // Download every pack in a category scope (['lan','wlan'], ['massstorage'], ['*'] ...).
  ipcMain.handle('drivers:packsFetch', async (_evt, args) => {
    const lib = await getDriverLib();
    const scope = Array.isArray(args && args.scope) ? args.scope : [];
    packCancelled = false;
    try {
      const r = await driverpacks.downloadByScope({ lib, scope, onProgress: driversProgress, onChild: (c) => { packChild = c; } });
      await addPackScope(scope.indexOf('*') >= 0 ? ['*'] : (r.categories || scope));
      driversProgress('Re-indexing the library…');
      await reindexDriverLib(lib);
      return { ok: true, data: r };
    } catch (err) {
      if (packCancelled) return { ok: true, data: { cancelled: true } };
      return { ok: false, error: (err && err.message) || String(err) };
    } finally { packChild = null; }
  });

  // Download a specific set of packs chosen in the picker (by file name).
  ipcMain.handle('drivers:packsDownload', async (_evt, args) => {
    const lib = await getDriverLib();
    const names = Array.isArray(args && args.names) ? args.names : [];
    packCancelled = false;
    try {
      const r = await driverpacks.downloadByNames({ lib, names, onProgress: driversProgress, onChild: (c) => { packChild = c; } });
      await addPackScope(r.categories || []);
      driversProgress('Re-indexing the library…');
      await reindexDriverLib(lib);
      return { ok: true, data: r };
    } catch (err) {
      if (packCancelled) return { ok: true, data: { cancelled: true } };
      return { ok: false, error: (err && err.message) || String(err) };
    } finally { packChild = null; }
  });

  // Check for updates within the remembered scope and fetch anything new.
  ipcMain.handle('drivers:packsUpdate', async () => {
    const lib = await getDriverLib();
    const cfg = await readConfig();
    const scope = Array.isArray(cfg.packsScope) ? cfg.packsScope : [];
    if (!scope.length) return { ok: true, data: { checked: 0, added: 0, noscope: true } };
    packCancelled = false;
    try {
      const r = await driverpacks.checkUpdates({ lib, scope, onProgress: driversProgress, onChild: (c) => { packChild = c; } });
      if (r.added) { driversProgress('Re-indexing the library…'); await reindexDriverLib(lib); }
      return { ok: true, data: r };
    } catch (err) {
      if (packCancelled) return { ok: true, data: { cancelled: true } };
      return { ok: false, error: (err && err.message) || String(err) };
    } finally { packChild = null; }
  });

  ipcMain.handle('drivers:getPacksAuto', async () => {
    const cfg = await readConfig();
    return { auto: !!cfg.packsAuto, scope: Array.isArray(cfg.packsScope) ? cfg.packsScope : [] };
  });
  ipcMain.handle('drivers:setPacksAuto', async (_evt, args) => {
    const auto = !!(args && args.auto);
    await updateConfig((cfg) => { cfg.packsAuto = auto; });
    return { ok: true, auto };
  });

  ipcMain.handle('drivers:packsCancel', async () => {
    packCancelled = true;
    try { if (packChild) packChild.kill(); } catch { /* ignore */ }
    return { ok: true };
  });

  // ---- Networking (status, gotchas, ping, discovery, speed) ----
  const netProgress = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('net:progress', msg);
  };
  const netScript = (scriptArgs, onProgress, timeoutMs) => runPowerShellScript({
    scriptPath: path.join(__dirname, 'net', 'net.ps1'), scriptArgs, onProgress, timeoutMs: timeoutMs || 60000,
  });
  ipcMain.handle('net:info', async () => {
    try { return { ok: true, data: await netScript(['-Action', 'info']) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  // Private (RFC 1918) IPv4 ranges: the only networks the LAN scan may sweep.
  const isPrivateV4 = (ip) => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
    if (!m) return false;
    const a = Number(m[1]), b = Number(m[2]);
    if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  };
  ipcMain.handle('net:ping', async (_evt, args) => {
    try {
      let target = String((args && args.target) || '').trim();
      if (!target) {
        // Blank means "ping my gateway", as the hint under the box says.
        const info = await netScript(['-Action', 'info']);
        target = String((info && info.gateway) || '').trim();
        if (!target) return { ok: true, data: { ok: false, error: 'no-target' } };
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/.test(target)) {
        return { ok: false, code: 'bad-target', error: 'That does not look like an address or a name. Type an IP address, a website name or a PC name, for example 8.8.8.8 or google.com.' };
      }
      return { ok: true, data: await netScript(['-Action', 'ping', '-Target', target]) };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('net:discover', async () => {
    try {
      // Only ever sweep a private LAN. On a public address or a full-tunnel VPN
      // the "/24 around this PC" would be somebody else's network.
      const info = await netScript(['-Action', 'info']);
      const ip = String((info && info.ipv4) || '').trim();
      if (!ip || /^169\.254\./.test(ip)) return { ok: true, data: { ok: false, error: 'no-subnet' } };
      if (!isPrivateV4(ip)) {
        return { ok: false, code: 'not-private', error: 'This PC\'s address (' + cleanShown(ip) + ') is not on a private network, so the scan was not run. Turn off any VPN, or connect to the home or office network, then try again.' };
      }
      return { ok: true, data: await netScript(['-Action', 'discover'], netProgress, 180000) };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  // Changes a Windows firewall profile, so main asks first in a window of its
  // own, naming the networks it has just read for itself.
  ipcMain.handle('net:setprivate', async () => {
    try {
      let names = null;
      try {
        const info = await netScript(['-Action', 'info']);
        if (info && Array.isArray(info.profiles)) {
          names = info.profiles.filter((p) => p && p.category === 'Public').map((p) => cleanShown(p.name) || 'Unnamed network');
        }
      } catch { names = null; }
      if (names && !names.length) return { ok: true, data: { ok: true, changed: [] } };
      const yes = await askDestructive(
        names && names.length === 1 ? 'Set the network "' + names[0] + '" to Private?' : 'Set this PC\'s Public networks to Private?',
        (names && names.length > 1 ? 'Networks that will change: ' + names.join(', ') + '.\n\n' : '')
          + 'Only do this on a home or office network you trust. It allows file and printer sharing and network discovery.',
        'Set to Private',
      );
      if (!yes) return CANCELLED;
      return { ok: true, data: await netScript(['-Action', 'setprivate']) };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('net:speed', async () => {
    try { return { ok: true, data: await netspeed.speedTest(netProgress) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  // DNS/Wi-Fi extras run from a SEPARATE script (netdiag.ps1) so a bug there
  // can never break the core net.ps1 features above.
  const netdiagScript = (scriptArgs, onProgress, timeoutMs) => runPowerShellScript({
    scriptPath: path.join(__dirname, 'net', 'netdiag.ps1'), scriptArgs, onProgress, timeoutMs: timeoutMs || 60000,
  });
  ipcMain.handle('net:wifi', async () => {
    try { return { ok: true, data: await netdiagScript(['-Action', 'wifi'], null, 30000) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('net:dnsbench', async () => {
    try { return { ok: true, data: await netdiagScript(['-Action', 'dnsbench'], netProgress, 60000) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // ---- Thermals (ACPI zones + nvidia-smi GPU + best-effort fans; honest/limited) ----
  const thermalProgress = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('thermal:progress', msg);
  };
  ipcMain.handle('thermal:read', async () => {
    try {
      return { ok: true, data: await runPowerShellScript({
        scriptPath: path.join(__dirname, 'thermal', 'thermal.ps1'), scriptArgs: ['-Action', 'read'], onProgress: thermalProgress, timeoutMs: 30000,
      }) };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  // The 3-minute load test before and after a clean-out (thermal/load.js holds every limit).
  require('./thermal/load').register(ipcMain, {
    window: () => mainWindow,
    tmLog,
    read: () => runPowerShellScript({ scriptPath: path.join(__dirname, 'thermal', 'thermal.ps1'), scriptArgs: ['-Action', 'read'], timeoutMs: 30000 }),
    // Not during a boot repair: a thermal trip would cut it off half way through.
    refuse: bootRepairRefusal,
  });

  // ---- BIOS / UEFI firmware bench ----
  const biosProgress = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bios:progress', msg);
  };
  function getFirmwareDir() { const d = path.join(getDataDir(), 'Firmware'); try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ } return d; }

  ipcMain.handle('bios:info', async () => {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'bios', 'info.ps1'), timeoutMs: 60000 });
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('bios:pickDump', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a BIOS/UEFI dump to read',
      properties: ['openFile'],
      filters: [{ name: 'Firmware images', extensions: ['bin', 'rom', 'fd', 'cap', 'wph', 'fl1'] }, { name: 'All files', extensions: ['*'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('bios:parse', async (_evt, args) => {
    const p = String((args && args.path) || '');
    const bad = p ? biosFileProblem(p) : 'no-file';
    if (bad) return { ok: false, error: bad };
    try { return { ok: true, data: biosparse.parseFirmware(p) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Parse + expert advisor: verdict, confidence, findings, guided next steps.
  ipcMain.handle('bios:analyze', async (_evt, args) => {
    const p = String((args && args.path) || '');
    const bad = p ? biosFileProblem(p) : 'no-file';
    if (bad) return { ok: false, error: bad };
    try {
      const parsed = biosparse.parseFirmware(p);
      return { ok: true, data: { parse: parsed, advice: biosanalyze.analyze(parsed) } };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Neutralise / clean the Intel ME region of a dump with bundled me_cleaner.
  ipcMain.handle('bios:cleanME', async (_evt, args) => {
    const inPath = String((args && args.path) || '');
    if (!inPath || !fs.existsSync(inPath)) return { ok: false, error: 'no-input' };
    const py = path.join(__dirname, 'bios', 'bin', 'python', 'python.exe');
    const mc = path.join(__dirname, 'bios', 'bin', 'me_cleaner.py');
    if (!fs.existsSync(py) || !fs.existsSync(mc)) return { ok: false, error: 'tool-missing' };
    const out = inPath.replace(/\.(bin|rom|fd|cap|wph|fl1)$/i, '') + '.cleaned.bin';
    const a = [mc, '-S'];
    if (args && args.truncate) a.push('-t');
    if (args && args.relocate) a.push('-r');
    a.push('-O', out, inPath);
    return new Promise((resolve) => {
      let log = '';
      let child;
      try { child = spawn(py, a, { windowsHide: true }); }
      catch (e) { resolve({ ok: false, error: e.message }); return; }
      const feed = (d) => { const t = d.toString(); log += t; biosProgress(t.replace(/\s+$/, '')); };
      child.stdout.on('data', feed);
      child.stderr.on('data', feed);
      child.on('error', (e) => resolve({ ok: false, error: e.message }));
      child.on('close', (code) => { tmLog('bios', 'clean ME region', code === 0 ? 'ok' : ('exit ' + code), path.extname(String(inPath || '')).toLowerCase() || 'file'); resolve({ ok: code === 0, code, out: code === 0 ? out : '', log }); });
    });
  });

  // Full firmware tree/report via bundled UEFIExtract, shown in-app.
  ipcMain.handle('bios:uefiReport', async (_evt, args) => {
    const inPath = String((args && args.path) || '');
    if (!inPath || !fs.existsSync(inPath)) return { ok: false, error: 'no-input' };
    const exe = path.join(__dirname, 'bios', 'bin', 'UEFIExtract.exe');
    if (!fs.existsSync(exe)) return { ok: false, error: 'tool-missing' };
    // A report left by an earlier run must never be shown as this run's result:
    // remove it first, and afterwards accept only a report written by this run.
    const rep = inPath + '.report.txt';
    const startedMs = Date.now();
    try { fs.unlinkSync(rep); } catch { /* no earlier report, or it could not be removed (checked by date below) */ }
    return new Promise((resolve) => {
      let child;
      try { child = spawn(exe, [inPath, 'report'], { cwd: path.dirname(exe), windowsHide: true }); }
      catch (e) { resolve({ ok: false, error: e.message }); return; }
      let err = '';
      child.stderr.on('data', (d) => { err += d.toString(); });
      child.on('error', (e) => resolve({ ok: false, error: e.message }));
      child.on('close', async (code) => {
        try {
          let fresh = false;
          try { fresh = fs.statSync(rep).mtimeMs >= startedMs - 2000; } catch { fresh = false; }
          if (fresh) {
            let txt = await fsp.readFile(rep, 'utf8');
            const cap = 400000;
            const truncated = txt.length > cap;
            if (truncated) txt = txt.slice(0, cap);
            resolve({ ok: true, report: txt, truncated, reportPath: rep });
          } else {
            resolve({ ok: false, error: (err.trim() || ('UEFIExtract produced no report for this file (exit ' + code + '). The file may not be a UEFI image.')) });
          }
        } catch (e) { resolve({ ok: false, error: e.message }); }
      });
    });
  });

  // Firmware diff + pre-flash safety cross-check.
  ipcMain.handle('bios:diff', async (_evt, args) => {
    const a = String((args && args.a) || ''); const b = String((args && args.b) || '');
    const bad = biosFileProblem(a) || biosFileProblem(b);
    if (bad) return { ok: false, error: bad };
    try { return { ok: true, data: biosdiff.diff(a, b) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('bios:preflight', async (_evt, args) => {
    const t = String((args && args.target) || ''); const c = String((args && args.candidate) || '');
    const bad = biosFileProblem(t) || biosFileProblem(c);
    if (bad) return { ok: false, error: bad };
    try { return { ok: true, data: biosdiff.preflight(t, c) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('bios:bitlocker', async () => {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'bios', 'bitlocker.ps1'), timeoutMs: 60000 });
      // The computer name goes with the keys, so a saved key file or ticket note
      // can be matched to the PC it belongs to.
      if (data && typeof data === 'object') { try { data.computer = String(require('node:os').hostname() || '').replace(/[^\x20-\x7E]/g, '').slice(0, 63); } catch { data.computer = ''; } }
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('bios:saveText', async (_evt, args) => {
    const name = (String((args && args.name) || 'TM-notes').replace(/[^\w.() -]+/g, '_').slice(0, 80) || 'TM-notes') + '.txt';
    try {
      // Start in the portable data folder when TM Toolset runs from a USB stick,
      // so the file is not saved on the PC being worked on by default.
      let defaultPath = name;
      try { const dir = getDataDir(); if (path.dirname(dir) === path.dirname(process.execPath)) defaultPath = path.join(dir, name); } catch { /* keep the plain name */ }
      const picked = await dialog.showSaveDialog(mainWindow, { title: 'Save', defaultPath, filters: [{ name: 'Text', extensions: ['txt'] }] });
      if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };
      await fsp.writeFile(picked.filePath, String((args && args.text) || ''), 'utf8');
      return { ok: true, path: picked.filePath };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Component authenticity (RAM / disk reported specs + heuristic flags).
  ipcMain.handle('diag:authenticity', async () => {
    try { return { ok: true, data: await runPowerShellScript({ scriptPath: path.join(__dirname, 'diagnose', 'authenticity.ps1'), timeoutMs: 60000 }) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  // The full result is kept in main for Ask Claude; the page gets short texts.
  ipcMain.handle('diag:events', async () => {
    askPages.clear('events');
    try {
      // keepEvents holds each source's whole message in main; the page gets the shortened copy.
      return { ok: true, data: askPages.keepEvents(await runPowerShellScript({ scriptPath: path.join(__dirname, 'diagnose', 'events.ps1'), timeoutMs: 120000 })) };
    }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('diag:memtestResult', async () => {
    try { return { ok: true, data: await runPowerShellScript({ scriptPath: path.join(__dirname, 'diagnose', 'memtest.ps1'), scriptArgs: ['-Action', 'result'], timeoutMs: 60000 }) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('diag:memtestLaunch', async () => {
    try { const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'diagnose', 'memtest.ps1'), scriptArgs: ['-Action', 'launch'], timeoutMs: 30000 }); tmLog('diag', 'memtest', 'launch', JSON.stringify(data || {})); return { ok: true, data }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // ---- Debloat (installed software + bloat flags + uninstall) ----
  const debloatProgress = (msg) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('debloat:progress', msg); };
  // Only a program that the last list showed can be uninstalled, so the page
  // cannot name a registry key or package the technician never saw.
  let debloatKnown = null;
  ipcMain.handle('debloat:list', async () => {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'debloat', 'list.ps1'), timeoutMs: 120000 });
      debloatKnown = new Set(((data && Array.isArray(data.apps)) ? data.apps : []).filter((x) => x && x.key).map((x) => String(x.kind) + '|' + String(x.key)));
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('debloat:uninstall', async (_evt, args) => {
    const kind = String((args && args.kind) || ''); const key = String((args && args.key) || '');
    if (kind !== 'appx' && kind !== 'win32') return { ok: false, error: 'That kind of program is not recognised.' };
    if (!key || key.length > 200 || /[\\/\u0000-\u001f"]/.test(key) || key.includes('..')) return { ok: false, error: 'That program could not be identified, so nothing was removed.' };
    if (!debloatKnown || !debloatKnown.has(kind + '|' + key)) return { ok: false, error: 'That program is not in the list TM Toolset last read, so nothing was removed. Scan the installed software again and retry.' };
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'debloat', 'uninstall.ps1'), scriptArgs: ['-Kind', kind, '-Key', key], onProgress: debloatProgress, timeoutMs: 900000 });
      tmLog('debloat', 'uninstall ' + kind, (data && data.ok) ? 'ok' : ('err ' + ((data && data.error) || (data && data.exitCode))), key);
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // ---- Privacy & telemetry hardening (scan + apply) ----
  const privacyProgress = (msg) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('privacy:progress', msg); };
  ipcMain.handle('privacy:scan', async () => {
    try { return { ok: true, data: await runPowerShellScript({ scriptPath: path.join(__dirname, 'privacy', 'privacy.ps1'), scriptArgs: ['-Action', 'scan'], onProgress: privacyProgress, timeoutMs: 120000 }) }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('privacy:apply', async (_evt, args) => {
    const ids = Array.isArray(args && args.ids) ? args.ids.filter((x) => /^[a-z]+$/i.test(String(x))).join(',') : '';
    if (!ids) return { ok: false, error: 'No settings were selected.' };
    const scriptArgs = ['-Action', 'apply', '-Ids', ids];
    if (args && args.restorePoint) scriptArgs.push('-RestorePoint');
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'privacy', 'privacy.ps1'), scriptArgs, onProgress: privacyProgress, timeoutMs: 600000 });
      tmLog('privacy', 'apply', (data && data.ok) ? ('applied ' + ((data.applied || []).length) + ', failed ' + ((data.failed || []).length)) : 'err', ids);
      return { ok: true, data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Launch the bundled UEFITool GUI (optionally on a dump).
  ipcMain.handle('bios:openUefiTool', async (_evt, args) => {
    const inPath = String((args && args.path) || '');
    const exe = path.join(__dirname, 'bios', 'bin', 'UEFITool.exe');
    if (!fs.existsSync(exe)) return { ok: false, error: 'tool-missing' };
    try { spawn(exe, inPath && fs.existsSync(inPath) ? [inPath] : [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('bios:importFirmware', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Add a firmware file to your library',
      properties: ['openFile'],
      filters: [{ name: 'Firmware images', extensions: ['bin', 'rom', 'fd', 'cap', 'wph', 'fl1', 'exe', 'zip'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
    try {
      const src = r.filePaths[0];
      const dest = path.join(getFirmwareDir(), path.basename(src));
      await fsp.copyFile(src, dest);
      return { ok: true, path: dest };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  ipcMain.handle('bios:openFirmwareDir', async () => { shell.openPath(getFirmwareDir()); return true; });

  // Extract an OEM BIOS package (HP/Dell/Lenovo self-extracting exe, zip, cab…)
  // recursively with the bundled 7za, and surface the firmware image(s) inside.
  ipcMain.handle('bios:extractPackage', safe(async () => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose the OEM BIOS package you downloaded',
      properties: ['openFile'],
      filters: [{ name: 'BIOS packages', extensions: ['exe', 'zip', 'cab', '7z', 'msi', 'rar', 'bin', 'fd', 'cap', 'rom'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true };
    const src = picked.filePaths[0];
    const sevenZa = path.join(__dirname, 'bios', 'bin', '7za.exe');
    if (!fs.existsSync(sevenZa)) return { ok: false, error: 'tool-missing' };

    const FW = ['.bin', '.fd', '.cap', '.rom', '.fl1', '.fl2', '.wph', '.bio'];
    const ARC = ['.exe', '.zip', '.cab', '.7z', '.msi', '.rar'];
    const base = path.basename(src).replace(/\.[^.]+$/, '').replace(/[^\w.() -]+/g, '_');
    const root = path.join(getFirmwareDir(), 'extracted_' + base + '_' + Date.now());
    await fsp.mkdir(root, { recursive: true });
    const found = [];
    const seen = new Set();

    async function sevenExtract(file, outDir) {
      await fsp.mkdir(outDir, { recursive: true });
      biosProgress('Extracting ' + path.basename(file) + ' …');
      await new Promise((resolve) => {
        let c;
        try { c = spawn(sevenZa, ['x', file, '-o' + outDir, '-y', '-bso0', '-bsp0'], { windowsHide: true }); }
        catch { resolve(); return; }
        c.on('error', () => resolve());
        c.on('close', () => resolve());
      });
    }
    async function walkAndRecurse(dir, depth) {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { await walkAndRecurse(p, depth); continue; }
        const ext = path.extname(e.name).toLowerCase();
        let sz = 0; try { sz = fs.statSync(p).size; } catch { /* ignore */ }
        if (FW.includes(ext) && sz >= 65536) {
          const key = e.name.toLowerCase() + ':' + sz;
          if (!seen.has(key)) { seen.add(key); found.push({ name: e.name, size: sz, path: p }); }
        } else if (ARC.includes(ext) && depth < 3 && sz > 0) {
          const sub = p + '__x';
          await sevenExtract(p, sub);
          await walkAndRecurse(sub, depth + 1);
        }
      }
    }
    try {
      await sevenExtract(src, root);
      await walkAndRecurse(root, 1);
      found.sort((a, b) => b.size - a.size);
      biosProgress('Done — found ' + found.length + ' firmware image(s).');
      return { ok: true, root, files: found };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  }));

  // ---- Board Identity Vault (serial / UUID / MAC / asset tag) ----
  function getIdentityDir() { const d = path.join(getDataDir(), 'Identity'); try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ } return d; }
  ipcMain.handle('bios:identityCapture', async (_evt, args) => {
    try {
      const data = await runPowerShellScript({ scriptPath: path.join(__dirname, 'bios', 'identity.ps1'), timeoutMs: 60000 });
      if (!data || data.ok !== true) return { ok: false, error: 'capture-failed' };
      data.ticket = String((args && args.note) || '').replace(/[^\x20-\x7E]/g, '').trim();
      const tk = data.ticket ? (data.ticket.replace(/[^\w.() -]+/g, '_').slice(0, 20) + '_') : '';
      const label = freeFileLabel(getIdentityDir(), (tk + [data.sysVendor, data.sysModel, data.systemSerial].filter(Boolean).join(' ')).replace(/[^\w.() -]+/g, '_').trim().slice(0, 90) || ('identity_' + Date.now()), '.json');
      data.label = label;
      const file = path.join(getIdentityDir(), label + '.json');
      await fsp.writeFile(file, JSON.stringify(data, null, 2), 'utf8');
      data._file = file;
      return { ok: true, card: data };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('bios:identityList', async () => {
    const dir = getIdentityDir();
    try {
      const files = (await fsp.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.json'));
      const cards = [];
      for (const f of files) {
        try { const c = JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8')); c._file = path.join(dir, f); cards.push(c); } catch { /* skip */ }
      }
      cards.sort((a, b) => ('' + (b.captured || '')).localeCompare('' + (a.captured || '')));
      return { ok: true, cards };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('bios:identityDelete', async (_evt, args) => {
    const file = String((args && args.file) || '');
    try {
      const dir = path.resolve(getIdentityDir());
      const full = path.resolve(file);
      // Confine strictly to a .json file INSIDE the Identity folder. A plain
      // startsWith(dir) was foolable by a sibling prefix (e.g. "<dir>-backup\x")
      // and this handler runs elevated — match the feedback-audio guard.
      if (full !== dir && !full.startsWith(dir + path.sep)) return { ok: false, error: 'bad-target' };
      if (path.extname(full).toLowerCase() !== '.json') return { ok: false, error: 'bad-target' };
      if (fs.existsSync(full)) await fsp.unlink(full);
      return { ok: true };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('bios:identityOpenDir', async () => { shell.openPath(getIdentityDir()); return true; });

  // Save an identity card built from an analysed dump.
  ipcMain.handle('bios:identitySave', async (_evt, args) => {
    const c = (args && args.card) || {};
    const note = String((args && args.note) || '').replace(/[^\x20-\x7E]/g, '').trim();
    const card = {
      ok: true, source: 'firmware dump', captured: new Date().toISOString().slice(0, 19),
      sysVendor: c.vendor || '', sysModel: c.model || '', boardProduct: c.model || '',
      systemSerial: c.serial || '', uuid: c.uuid || '',
      macs: c.mac ? [{ name: 'Onboard NIC (from GbE region)', mac: c.mac }] : [],
      candidates: Array.isArray(c.candidates) ? c.candidates : [], ticket: note,
    };
    const tk = note ? (note.replace(/[^\w.() -]+/g, '_').slice(0, 20) + '_') : '';
    const label = freeFileLabel(getIdentityDir(), (tk + [card.sysVendor, card.sysModel, card.systemSerial].filter(Boolean).join(' ')).replace(/[^\w.() -]+/g, '_').trim().slice(0, 90) || ('dump_' + Date.now()), '.json');
    card.label = label;
    try {
      const file = path.join(getIdentityDir(), label + '.json');
      await fsp.writeFile(file, JSON.stringify(card, null, 2), 'utf8');
      card._file = file;
      return { ok: true, card };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });

  // Xgpro (XGecu programmer software) integration — locate + launch.
  ipcMain.handle('bios:getXgpro', safe(async () => {
    const cfg = await readConfig();
    const exe = (cfg.xgproExe && typeof cfg.xgproExe === 'string') ? cfg.xgproExe : '';
    return { exe, exists: !!(exe && fs.existsSync(exe)) };
  }));
  ipcMain.handle('bios:pickXgpro', safe(async () => {
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Locate Xgpro.exe (XGecu programmer software)', properties: ['openFile'], filters: [{ name: 'Xgpro', extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    await updateConfig((cfg) => { cfg.xgproExe = r.filePaths[0]; });
    return r.filePaths[0];
  }, true));
  ipcMain.handle('bios:launchXgpro', safe(async () => {
    const cfg = await readConfig();
    const exe = (cfg.xgproExe || '').trim();
    if (!exe || !fs.existsSync(exe)) return { ok: false, error: 'not-found' };
    try { spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  }));

  // ---- Licensing ----
  // A settings file that cannot be read (a failing stick, say) is reported as
  // such: it is never shown as "no licence".
  const licFail = (e) => { const error = safeError(e); return { ok: false, error, reason: 'The licence could not be checked. ' + error }; };
  ipcMain.handle('license:status', async () => { try { return await licenseStatus(); } catch (e) { return licFail(e); } });
  ipcMain.handle('license:machineId', async () => { try { return { id: getMachineId() }; } catch (e) { return licFail(e); } });
  ipcMain.handle('license:activate', async (_evt, args) => {
   try {
    const key = String((args && args.key) || '').trim();
    const email = String((args && args.email) || '').trim();
    const payload = licensing.verifyLicense(key);
    if (!payload) return { ok: false, reason: 'That licence key is not valid. Check you pasted all of it.' };
    // Per-user model: the e-mail typed in must match the one baked into the key.
    if (payload.email && email && payload.email.toLowerCase() !== email.toLowerCase()) {
      return { ok: false, reason: 'That e-mail does not match this licence key.' };
    }
    if (payload.email && !email) return { ok: false, reason: 'Enter the e-mail address your licence was issued to.' };
    const mid = getMachineId();
    if (payload.machine && payload.machine !== mid) return { ok: false, reason: 'This licence is locked to a different machine (ID ' + payload.machine + ').' };
    if (payload.expires && Date.now() > Date.parse(payload.expires)) return { ok: false, reason: 'That licence expired on ' + payload.expires + '.' };
    await updateConfig((cfg) => { cfg.license = key; });
    // Never log the licensee's email or name (privacy invariant). Record only
    // non-PII licence metadata so the activity log stays free of personal data.
    tmLog('license', 'activated', 'ok', (payload.expires ? 'exp ' + payload.expires : 'licensed'));
    return { ok: true, status: await licenseStatus() };
   } catch (e) { const f = licFail(e); f.reason = 'The licence could not be saved. ' + f.error; return f; }
  });
  ipcMain.handle('license:deactivate', async () => {
    try {
      await updateConfig((cfg) => { delete cfg.license; });
      return { ok: true, status: await licenseStatus() };
    } catch (e) { const f = licFail(e); f.reason = 'The licence could not be removed. ' + f.error; return f; }
  });

  // ---- Power Signatures (PLD USB-C meter): port selection + signature library ----
  // Bring the window to the front when a device is plugged into the meter
  // (opt-in). Respects a minimised window — just flashes the taskbar instead.
  ipcMain.handle('power:focusApp', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    try {
      if (mainWindow.isMinimized()) { mainWindow.flashFrame(true); return { ok: true, minimized: true }; }
      mainWindow.setAlwaysOnTop(true);
      mainWindow.show();
      mainWindow.focus();
      if (mainWindow.moveTop) mainWindow.moveTop();
      setTimeout(() => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(false); } catch { /* ignore */ } }, 500);
    } catch { /* ignore */ }
    return { ok: true };
  });
  ipcMain.handle('power:selectPort', async (_evt, args) => {
    const id = String((args && args.id) || '');
    if (serialSelectCb) { try { serialSelectCb(id); } catch { /* ignore */ } serialSelectCb = null; }
    return { ok: true };
  });
  ipcMain.handle('power:cancelPort', async () => {
    if (serialSelectCb) { try { serialSelectCb(''); } catch { /* ignore */ } serialSelectCb = null; }
    return { ok: true };
  });
  function sigDir() { const d = path.join(getDataDir(), 'power-signatures'); try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ } return d; }
  // A signature id must be a plain slug — never a path. Without this, an id like
  // "..\\..\\tools" would resolve out of power-signatures onto other .json files
  // (including the secrets-bearing config), so get/save/delete reject anything else.
  function validSigId(id) { const s = String(id == null ? '' : id); return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null; }
  ipcMain.handle('power:listSigs', async () => {
    try {
      const d = sigDir();
      const files = (await fsp.readdir(d)).filter((f) => f.endsWith('.json'));
      const out = [];
      for (const f of files) {
        try { const s = JSON.parse(await fsp.readFile(path.join(d, f), 'utf8')); out.push({ id: s.id, label: s.label, device: s.device, fault: s.fault, created: s.created, durationMs: s.durationMs, samples: Array.isArray(s.samples) ? s.samples.length : 0 }); } catch { /* skip */ }
      }
      out.sort((a, b) => String(b.created).localeCompare(String(a.created)));
      return { ok: true, items: out };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('power:getSig', async (_evt, args) => {
    const id = validSigId(args && args.id); if (!id) return { ok: false, error: 'bad-id' };
    try { const s = JSON.parse(await fsp.readFile(path.join(sigDir(), id + '.json'), 'utf8')); return { ok: true, sig: s }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('power:saveSig', async (_evt, args) => {
    try {
      const s = (args && args.sig) || {};
      s.id = validSigId(s.id) || ('sig' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
      s.created = s.created || new Date().toISOString();
      await fsp.writeFile(path.join(sigDir(), s.id + '.json'), JSON.stringify(s));
      tmLog('power', 'saved signature', 'ok', '');
      return { ok: true, id: s.id };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('power:deleteSig', async (_evt, args) => {
    const id = validSigId(args && args.id); if (!id) return { ok: false, error: 'bad-id' };
    try { await fsp.unlink(path.join(sigDir(), id + '.json')); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('power:openDir', async () => { shell.openPath(sigDir()); return { ok: true }; });
  ipcMain.handle('power:exportCsv', async (_evt, args) => {
    try {
      const name = ((args && args.name) || 'power-capture').replace(/[^\w.-]+/g, '_');
      const r = await dialog.showSaveDialog(mainWindow, { title: 'Export capture as CSV', defaultPath: name + '.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
      const rows = (args && args.rows) || [];
      const n0 = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
      let csv = 'time_ms,volts,amps,marker\n';
      for (const s of rows) csv += [n0(s.t), n0(s.v), n0(s.a), (s.marker ? '"' + String(s.marker).replace(/[\r\n]+/g, ' ').replace(/"/g, '""') + '"' : '')].join(',') + '\n';
      await fsp.writeFile(r.filePath, csv, 'utf8');
      return { ok: true, path: r.filePath };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('power:importCsv', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, { title: 'Import a capture CSV', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
      const txt = await fsp.readFile(r.filePaths[0], 'utf8');
      const rows = [];
      const lines = txt.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i].trim(); if (!ln) continue;
        const parts = ln.split(',');
        const t = parseFloat(parts[0]); const v = parseFloat(parts[1]); const a = parseFloat(parts[2]);
        if (!Number.isFinite(t) || !Number.isFinite(v) || !Number.isFinite(a)) continue; // skips header
        const row = { t, v, a };
        // The fourth column is the marker the export wrote. It may hold commas,
        // so it is everything after the third comma, not just the next field.
        let marker = parts.length > 3 ? parts.slice(3).join(',').trim() : '';
        if (marker.length >= 2 && marker[0] === '"' && marker[marker.length - 1] === '"') marker = marker.slice(1, -1);
        marker = marker.replace(/""/g, '"').slice(0, 200);
        if (marker) row.marker = marker;
        rows.push(row);
      }
      return { ok: true, rows, name: path.basename(r.filePaths[0]) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- Self-update ----
  ipcMain.handle('updates:check', async () => { try { return { ok: true, info: await checkForUpdate() }; } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; } });
  ipcMain.handle('updates:apply', async () => { try { return await applyUpdate(); } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; } });
  ipcMain.handle('updates:repo', async () => ({ repo: await getUpdateRepo() }));

  // ---- Activity log viewer ----
  ipcMain.handle('logs:read', async () => {
    try {
      const f = path.join(getLogsDir(), 'activity.log');
      if (!fs.existsSync(f)) return { ok: true, text: '', lines: 0, sessionStart: SESSION_START };
      const t = await fsp.readFile(f, 'utf8');
      const lines = t.split(/\r?\n/).filter(Boolean);
      return { ok: true, text: lines.slice(-1000).reverse().join('\n'), lines: lines.length, sessionStart: SESSION_START };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('logs:clear', async () => {
    try { await fsp.writeFile(path.join(getLogsDir(), 'activity.log'), ''); tmLog('app', 'activity log cleared', 'ok'); return { ok: true }; }
    catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  });
  ipcMain.handle('logs:openDir', async () => { shell.openPath(getLogsDir()); return true; });

  // ---- Board-level repair (boardview + PDF viewers, reference library) ----
  function brBin(name) { return path.join(__dirname, 'boardrepair', 'bin', name); }
  function getBoardLibDir() { const d = path.join(getDataDir(), 'BoardRepair'); try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ } return d; }
  ipcMain.handle('board:openBoardview', async (_evt, args) => {
    const p = String((args && args.path) || ''); const exe = brBin('openboardview.exe');
    if (!fs.existsSync(exe)) return { ok: false, error: 'tool-missing' };
    try { spawn(exe, (p && fs.existsSync(p)) ? [p] : [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' }).unref(); tmLog('board', 'open boardview', 'launched', path.extname(p).toLowerCase()); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('board:openPdf', async (_evt, args) => {
    const p = String((args && args.path) || ''); const exe = brBin('SumatraPDF.exe');
    if (!fs.existsSync(exe)) return { ok: false, error: 'tool-missing' };
    try { spawn(exe, (p && fs.existsSync(p)) ? [p] : [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('board:pick', async (_evt, args) => {
    const kind = (args && args.kind) || 'any';
    const filters = kind === 'pdf' ? [{ name: 'PDF', extensions: ['pdf'] }]
      : (kind === 'board' ? [{ name: 'Boardview', extensions: ['brd', 'bdv', 'bvr', 'fz', 'cad', 'cst', 'asc', 'bv', 'obv', 'gcad'] }]
        : [{ name: 'Reference', extensions: ['pdf', 'brd', 'bdv', 'bvr', 'fz', 'cad', 'cst', 'asc', 'bv', 'obv'] }]);
    filters.push({ name: 'All files', extensions: ['*'] });
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a file', properties: ['openFile'], filters });
    return r.canceled ? null : r.filePaths[0];
  });
  // The folder inside the board library for a model name. The name is cleaned,
  // and anything that would land outside the library ('..', a name starting or
  // ending in a dot or space) is refused: null. An empty name is the library itself.
  const BOARD_NAME_MSG = 'That model name cannot be used as a folder name. Use letters and numbers, and do not start or end it with a dot.';
  function boardGroupDir(name) {
    const base = path.resolve(getBoardLibDir());
    const group = String(name == null ? '' : name).replace(/[^\w.() -]+/g, '_').trim();
    if (!group) return { dir: base, group: '' };
    if (group === '.' || group === '..' || /^[. ]|[. ]$/.test(group) || group.length > 100) return null;
    const dir = path.resolve(base, group);
    if (!dir.startsWith(base + path.sep) || path.dirname(dir) !== base) return null;
    return { dir, group };
  }
  ipcMain.handle('board:import', async (_evt, args) => {
   try {
    const where = boardGroupDir(args && args.model);
    if (!where) return { ok: false, error: BOARD_NAME_MSG };
    const model = where.group;
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Add reference file(s)', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Reference', extensions: ['pdf', 'brd', 'bdv', 'bvr', 'fz', 'cad', 'cst', 'asc', 'bv', 'obv'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths.length) return { ok: false, cancelled: true };
    const dest = where.dir;
    try {
      await fsp.mkdir(dest, { recursive: true });
      let n = 0;
      for (const f of r.filePaths) { try { await fsp.copyFile(f, path.join(dest, path.basename(f))); n++; } catch { /* skip */ } }
      tmLog('board', 'import reference', 'ok', n + ' file(s)' + (model ? (' -> ' + model) : ''));
      return { ok: true, count: n };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
   } catch (err) { return { ok: false, error: safeError(err) }; }
  });
  ipcMain.handle('board:importFolder', async (_evt, args) => {
   try {
    const named = boardGroupDir(args && args.model);
    if (!named) return { ok: false, error: BOARD_NAME_MSG };
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a folder of schematics/boardviews to import', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
    const src = r.filePaths[0];
    // No model typed: the picked folder's own name, or "Imported" if that cannot be used.
    const where = named.group ? named : ((() => { const w = boardGroupDir(path.basename(src)); return w && w.group ? w : null; })() || boardGroupDir('Imported'));
    const group = where.group;
    const dest = where.dir;
    const exts = new Set(['.pdf', '.brd', '.brd2', '.bdv', '.bvr', '.fz', '.cad', '.cst', '.asc', '.bv', '.obv', '.gcad']);
    try {
      await fsp.mkdir(dest, { recursive: true });
      let n = 0;
      const stack = [src];
      while (stack.length) {
        const d = stack.pop();
        let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const e of ents) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { stack.push(p); continue; }
          if (!exts.has(path.extname(e.name).toLowerCase())) continue;
          let out = path.join(dest, e.name);
          try { if (fs.existsSync(out)) out = path.join(dest, path.parse(e.name).name + '_' + n + path.extname(e.name)); await fsp.copyFile(p, out); n++; } catch { /* skip */ }
          if (n >= 5000) break;
        }
        if (n >= 5000) break;
      }
      tmLog('board', 'import folder', 'ok', n + ' file(s)');
      return { ok: true, count: n, group };
    } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
   } catch (err) { return { ok: false, error: safeError(err) }; }
  });
  ipcMain.handle('board:list', async () => {
    const base = getBoardLibDir();
    const out = [];
    (function walk(dir, group) {
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, e.name);
        else { let sz = 0; try { sz = fs.statSync(p).size; } catch { /* ignore */ } out.push({ name: e.name, path: p, group: group || '(unfiled)', ext: path.extname(e.name).toLowerCase().replace('.', ''), size: sz }); }
      }
    })(base, '');
    return { ok: true, files: out };
  });
  ipcMain.handle('board:openLibDir', async () => { shell.openPath(getBoardLibDir()); return true; });

  // ---- Startup items (list + toggle) ----
  // Only an item that the last list showed can be switched, and main uses its
  // own copy of that item, so the page cannot name any other task or value.
  let startupKnown = null;
  ipcMain.handle('startup:list', async () => {
    try {
      const data = await startup.runList();
      startupKnown = new Map();
      for (const it of ((data && Array.isArray(data.items)) ? data.items : [])) if (it && it.id) startupKnown.set(String(it.id), it);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
  ipcMain.handle('startup:toggle', async (_evt, args) => {
    const id = String((args && args.item && args.item.id) || '');
    const item = id && startupKnown ? startupKnown.get(id) : null;
    if (!item) return { ok: false, message: 'That start-up item is not in the list TM Toolset last read, so nothing was changed. Press Refresh and try again.' };
    return startup.toggle(item, !!(args && args.enable));
  });

  // ---- Elevation (administrator) ----
  ipcMain.handle('app:version', async () => {
    try { return app.getVersion(); } catch { return ''; }
  });
  ipcMain.handle('app:isElevated', async () => isElevated());
  ipcMain.handle('app:relaunchElevated', async () => {
    // Restarting would cut a running job short.
    if (jobsRunning()) return { ok: false, error: JOB_RUNNING_MSG, reason: JOB_RUNNING_MSG };
    try {
      // Launch a fully-detached helper via `cmd /c start`, so it is owned by the
      // shell (not this app) and survives our exit. It waits for us to close
      // (releasing the single-instance lock) then relaunches elevated via UAC.
      const inner = `Start-Sleep -Milliseconds 1000; ${elevatedStartCommand([])}`;
      const helper = spawn(
        sys32('cmd.exe'),
        ['/c', 'start', '', '/min', powershellPath(), '-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', psEncoded(inner)],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      // A failed start (for example a missing program) arrives as an 'error'
      // event, not an exception. Without a listener it would crash the app.
      helper.on('error', (e) => tmLog('app', 'relaunch as administrator', 'failed', e.message));
      helper.unref();
      setTimeout(() => app.quit(), 300);
      return true;
    } catch (e) {
      return false;
    }
  });

  // ---- Surface / file-system scan (online, needs admin) ----
  ipcMain.handle('scan:surface', async () => {
    const refused = scanner.winpeRefusal(); // TM Rescue: this would check the rescue system's drives
    if (refused) return { ok: false, code: refused.code, error: refused.error + ' ' + refused.detail };
    const onProgress = (msg) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('scan:surface-progress', msg);
    };
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'scanner', 'surface.ps1'),
        onProgress,
        timeoutMs: 1800000, // up to 30 minutes for large drives
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Apple devices (iOS/iPadOS over USB via libimobiledevice) ----
  ipcMain.handle('idevice:status', async () => {
    try { return await idevice.status(); }
    catch (err) { return { toolsPresent: false, message: (err && err.message) || String(err), devices: [] }; }
  });
  // The UDID must look like one and must be a device that is connected right
  // now (asked afresh here), so the page cannot hand the tools anything else.
  ipcMain.handle('idevice:read', async (_evt, args) => {
    const fail = (msg) => ({ ok: false, reason: msg, error: msg });
    try {
      const udid = args && args.udid;
      if (typeof udid !== 'string' || !/^[0-9A-Fa-f-]{24,64}$/.test(udid)) {
        return fail('That device could not be identified. Unplug it, plug it back in, then press Read device.');
      }
      const connected = await idevice.listDevices();
      if (connected.indexOf(udid) < 0) {
        return fail('That device is no longer connected. Plug it back in, unlock it, then press Read device.');
      }
      const res = await idevice.readDevice(udid);
      if (res && res.ok === false && res.reason && !res.error) res.error = res.reason;
      return res;
    } catch (err) { return fail((err && err.message) || String(err)); }
  });
  // Install the libimobiledevice tools from a zip the technician has downloaded
  // and vetted (we never silently fetch unverified binaries). The zip is checked
  // for unsafe paths, and only the .exe/.dll files that sit beside
  // ideviceinfo.exe are copied into the portable idevice-bin folder. The zip's
  // SHA-256 is shown in a confirmation window before anything is unpacked, and
  // written to the activity log, so the technician can compare it with the
  // published one.
  ipcMain.handle('idevice:install', async () => {
    const fail = (msg) => ({ ok: false, reason: msg, error: msg });
    let tmp = null;
    try {
      const pick = await dialog.showOpenDialog(mainWindow, {
        title: 'Select the libimobiledevice tools (.zip)',
        properties: ['openFile'],
        filters: [{ name: 'Zip archive', extensions: ['zip'] }, { name: 'All files', extensions: ['*'] }],
      });
      if (pick.canceled || !pick.filePaths || !pick.filePaths[0]) return { ok: false, canceled: true };
      const zip = pick.filePaths[0];
      const fileName = path.basename(zip);
      const sha256 = await sha256File(zip);
      try { await assertSafeArchive(zip); }
      catch (e) {
        const unsafe = /unsafe path/i.test((e && e.message) || '');
        tmLog('idevice', 'install', 'refused', (unsafe ? 'unsafe path in ' : 'could not list ') + fileName + ' sha256 ' + sha256);
        return fail(unsafe
          ? 'That zip has an unsafe file path in it and was refused. Nothing was installed.'
          : 'That file could not be opened as a zip, so nothing was installed. Pick the libimobiledevice tools .zip and try again.');
      }
      // These programs will be run by an app that has administrator rights, so
      // show what is about to be installed, with its SHA-256, before anything
      // is unpacked. Asked in a window of main's own.
      const go = await askDestructive(
        'Install Apple device tools from this zip?',
        'File: ' + cleanShown(fileName) + '\n\nSHA-256:\n' + sha256
          + '\n\nOnly install a zip you downloaded yourself from the libimobiledevice release page. If that page publishes a SHA-256 for the file, check that it matches the one above.'
          + ' TM Toolset runs these tools with administrator rights.',
        'Install',
      );
      if (!go) { tmLog('idevice', 'install', 'cancelled', fileName + ' sha256 ' + sha256); return { ok: false, canceled: true }; }
      tmp = path.join(app.getPath('temp'), 'tmts-idev-' + Date.now());
      await fsp.mkdir(tmp, { recursive: true });
      await run7z(['x', zip, '-o' + tmp, '-y']);
      // What was unpacked must be the file whose SHA-256 was shown and agreed to.
      if ((await sha256File(zip)) !== sha256) {
        tmLog('idevice', 'install', 'refused', fileName + ' changed after it was confirmed (was sha256 ' + sha256 + ')');
        return fail('That zip changed while it was being installed, so nothing was installed. Pick the file again and check its SHA-256.');
      }
      // Find the folder(s) that hold ideviceinfo.exe (the zip may nest them).
      const homes = [];
      const walk = async (d, depth) => {
        const ents = await fsp.readdir(d, { withFileTypes: true });
        if (ents.some((e) => e.isFile() && /^ideviceinfo\.exe$/i.test(e.name))) homes.push({ dir: d, depth });
        for (const ent of ents) if (ent.isDirectory()) await walk(path.join(d, ent.name), depth + 1);
      };
      await walk(tmp, 0);
      if (!homes.length) {
        tmLog('idevice', 'install', 'refused', 'no ideviceinfo.exe in ' + fileName + ' sha256 ' + sha256);
        return fail('That zip does not contain ideviceinfo.exe, so nothing was installed. Download the libimobiledevice Windows tools zip and try again.');
      }
      // Several copies (for example 32-bit and 64-bit folders): prefer 64-bit, then the shallowest.
      const is64 = (h) => (/(x64|win64|amd64|x86_64)/i.test(path.relative(tmp, h.dir)) ? 0 : 1);
      homes.sort((a, b) => (is64(a) - is64(b)) || (a.depth - b.depth) || a.dir.localeCompare(b.dir));
      const home = homes[0].dir;
      const found = (await fsp.readdir(home, { withFileTypes: true }))
        .filter((e) => e.isFile() && /\.(exe|dll)$/i.test(e.name)).map((e) => e.name);
      const dest = idevice.installDir();
      await fsp.mkdir(dest, { recursive: true });
      for (const name of found) await fsp.copyFile(path.join(home, name), path.join(dest, name));
      const verify = idevice.verifyDir(dest);
      tmLog('idevice', 'install', verify.ok ? 'ok' : 'incomplete', 'copied ' + found.length + ' files from ' + fileName + ' sha256 ' + sha256);
      const out = { ok: verify.ok, installed: found.length, dest, missing: verify.missing, file: fileName, sha256 };
      if (!verify.ok) out.error = out.reason = 'That zip did not contain all the required tools.';
      return out;
    } catch (err) {
      return fail((err && err.message) || String(err));
    } finally {
      if (tmp) { try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
  });
  ipcMain.handle('idevice:openToolsDir', async () => {
    try { const d = idevice.installDir(); await fsp.mkdir(d, { recursive: true }); await shell.openPath(d); return { ok: true, dir: d }; }
    catch (err) { return { ok: false, reason: (err && err.message) || String(err) }; }
  });

  // Lightweight connect/disconnect watcher: poll the UDID list and push changes.
  // One poll at a time: idevice_id can hang for several seconds when usbmuxd is
  // stuck, and the timer must not stack a new process on top of each hung one.
  ipcMain.handle('idevice:watch', async (_evt, args) => {
    const on = !!(args && args.on);
    stopIdeviceWatch();
    if (!on) return { ok: true, watching: false };
    // Start from "unknown" so the first poll always tells the page what is
    // connected now (the list may have changed while the watcher was off).
    _idevLast = null;
    const tick = async () => {
      if (_idevBusy) return;
      if (!mainWindow || mainWindow.isDestroyed()) { stopIdeviceWatch(); return; }
      _idevBusy = true;
      try {
        const list = await idevice.listDevices();
        const sig = list.join(',');
        if (sig !== _idevLast) {
          _idevLast = sig;
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('idevice:devices', list);
        }
      } catch { /* ignore */ }
      finally { _idevBusy = false; }
    };
    _idevTimer = setInterval(tick, 2500);
    tick();
    return { ok: true, watching: true };
  });

  // ---- Settings (Syncro credentials) ----
  ipcMain.handle('settings:get', async () => settings.getPublic());
  ipcMain.handle('settings:save', async (_evt, payload) => settings.save(payload || {}));
  ipcMain.handle('settings:test', async (_evt, payload) => {
    const stored = await settings.getForApi();
    const typedSub = String((payload && payload.subdomain) || '').trim();
    const typedToken = (payload && typeof payload.token === 'string') ? payload.token.trim() : '';
    const subdomain = typedSub || stored.subdomain;
    // The saved token is only ever used with the saved subdomain. Testing a
    // different one needs the token pasted, so it cannot be sent elsewhere.
    if (!typedToken && typedSub && stored.token && syncro.syncroHost(typedSub) &&
        syncro.syncroHost(typedSub) !== syncro.syncroHost(stored.subdomain)) {
      return { ok: false, message: 'To test a different subdomain, paste the API token as well. The saved token is only used with the saved subdomain.' };
    }
    return syncro.testConnection({ subdomain, token: typedToken || stored.token });
  });

  // ---- Intake / QC checklists: per-ticket, portable sidecar JSON ----
  function checklistPath() { return path.join(getDataDir(), 'checklists.json'); }
  async function readChecklists() {
    const p = checklistPath();
    let raw;
    try { raw = await fsp.readFile(p, 'utf8'); } catch { return { version: 1, tickets: {} }; } // no file yet
    try { const j = JSON.parse(raw); return (j && j.tickets) ? j : { version: 1, tickets: {} }; }
    catch (e) {
      // An EXISTING file failed to parse (torn/corrupt write). Back it up rather
      // than discard a technician's logged intake/QC state.
      try { await fsp.copyFile(p, p + '.corrupt-' + Date.now() + '.bak'); } catch { /* ignore */ }
      require('./stale-files').sweep(p).catch(() => {}); // newest recovery copy only
      tmLog('checklist', 'read', 'corrupt', (e && e.message) || 'JSON parse failed');
      return { version: 1, tickets: {} };
    }
  }
  async function writeChecklists(db) {
    // Atomic: temp file then rename, so a crash or stick-pull mid-write can
    // never truncate checklists.json to empty.
    const p = checklistPath();
    const tmp = p + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try { await fsp.writeFile(tmp, JSON.stringify(db), 'utf8'); await fsp.rename(tmp, p); return true; }
    catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } tmLog('checklist', 'write', 'failed', (e && e.message) || ''); return false; }
  }
  // What may be stored is decided by checklist-store.js: ticket id as the key,
  // ticks and short notes only, no customer name, nothing without a ticket,
  // and nothing older than 90 days. Reading the file cleans it and writes the
  // cleaned copy back, so old entries really leave the stick.
  const checklistStore = require('./checklist-store');
  // One read-change-write at a time: a save still in flight when the ticket
  // changes can no longer overlap the next one and lose it or tear the file.
  const checklistSerial = require('./parts/parts-db').makeSerial();
  async function readCleanChecklists() {
    const raw = await readChecklists();
    const { db, changed } = checklistStore.clean(raw, Date.now());
    if (changed) await writeChecklists(db);
    return db;
  }
  ipcMain.handle('checklist:get', async (_evt, args) => {
    const key = checklistStore.validKey(args && args.ticketId);
    if (!key) return { ok: true, key: null, data: null }; // no ticket: nothing is kept
    return checklistSerial(async () => {
      const db = await readCleanChecklists();
      return { ok: true, key, data: db.tickets[key] || null };
    });
  });
  ipcMain.handle('checklist:save', async (_evt, args) => {
    const key = checklistStore.validKey(args && args.ticketId);
    if (!key) return { ok: false, error: 'Load a ticket first. A checklist is only saved against a ticket.' };
    const raw = (args && args.data && typeof args.data === 'object') ? args.data : null;
    if (!raw) return { ok: false, error: 'There was nothing to save.' };
    return checklistSerial(async () => {
      const db = await readCleanChecklists();
      const stamp = checklistStore.saveStamp(db, Date.now());
      const entry = checklistStore.sanitizeEntry(Object.assign({}, raw, { updatedAt: stamp }), stamp);
      if (checklistStore.isEmpty(entry)) delete db.tickets[key];
      else db.tickets[key] = entry;
      const ok = await writeChecklists(db);
      return ok ? { ok: true, key } : { ok: false, key, error: 'The checklist could not be saved on the USB stick.' };
    });
  });
  // Delete one ticket's checklist, or ({ all: true }) every saved checklist.
  ipcMain.handle('checklist:delete', async (_evt, args) => {
    const all = !!(args && args.all === true);
    const key = all ? '' : checklistStore.validKey(args && args.ticketId);
    if (!all && !key) return { ok: false, error: 'No ticket is loaded, so there is no saved checklist to delete.' };
    return checklistSerial(async () => {
      const db = await readCleanChecklists();
      const before = Object.keys(db.tickets).length;
      if (all) db.tickets = {}; else delete db.tickets[key];
      const removed = before - Object.keys(db.tickets).length;
      const ok = await writeChecklists(db);
      if (ok) tmLog('checklist', all ? 'delete all' : 'delete', 'ok', removed + ' removed');
      return ok ? { ok: true, data: { removed } } : { ok: false, error: 'The checklist could not be deleted from the USB stick.' };
    });
  });

  // ---- Guided jobs: where a job got to on THIS PC (step ticks only) ----
  // Kept on the stick in jobs.json, keyed by this machine's id. The renderer
  // cannot choose which PC's entry it reads or writes, and jobs-store rebuilds
  // every entry from a strict shape, so no customer details can be stored.
  let _jobsStore = null;
  function jobsStore() {
    if (!_jobsStore) {
      _jobsStore = require('./jobs-store').create({
        file: path.join(getDataDir(), 'jobs.json'),
        // A random salt for the serial and ticket fingerprints (Windows reinstall
        // carry-on). Stays on this stick; never synced, shown or logged.
        saltFile: path.join(getDataDir(), 'jobs-salt'),
        meaningful: (s) => require('./syncro-agent').meaningfulSerial(s),
        onError: (what, detail) => tmLog('jobs', what, 'failed', detail),
      });
    }
    return _jobsStore;
  }
  // This PC's BIOS serial, read once per run and only kept when it is real
  // (never "To be filled by O.E.M."). Used only to make the salted fingerprint.
  let _jobsSerialP = null;
  function jobsSerial(waitMs) {
    if (!_jobsSerialP) {
      const sa = require('./syncro-agent');
      _jobsSerialP = sa.thisPcIdentity().then((id) => {
        const s = String((id && id.serial) || '').trim();
        if (!sa.meaningfulSerial(s)) { _jobsSerialP = null; return ''; } // read again next time
        return s;
      }).catch(() => { _jobsSerialP = null; return ''; });
    }
    const p = _jobsSerialP;
    return Promise.race([p, new Promise((res) => setTimeout(() => res(''), waitMs))]);
  }
  const jobsTicketOf = (a) => { const t = a && (typeof a.ticketId === 'number' ? String(a.ticketId) : a.ticketId); return typeof t === 'string' && /^\d{1,12}$/.test(t) ? t : ''; };
  ipcMain.handle('jobs:get', async () => {
    jobsSerial(0); // start reading the serial for the next save
    try { return { ok: true, data: await jobsStore().get(getMachineId()) }; }
    catch (e) { tmLog('jobs', 'get', 'failed', (e && e.message) || ''); return { ok: false, error: 'The saved job for this PC could not be read.' }; }
  });
  ipcMain.handle('jobs:save', async (_evt, args) => {
    try {
      const serial = await jobsSerial(3000);
      return await jobsStore().save(getMachineId(), args && args.data, { serial, ticketId: jobsTicketOf(args) });
    } catch (e) { tmLog('jobs', 'save', 'failed', (e && e.message) || ''); return { ok: false, error: 'The job could not be saved on the USB stick.' }; }
  });
  ipcMain.handle('jobs:clear', async () => {
    try { return await jobsStore().clear(getMachineId()); }
    catch (e) { tmLog('jobs', 'clear', 'failed', (e && e.message) || ''); return { ok: false, error: 'The saved job could not be removed from the USB stick.' }; }
  });
  // After Windows is reinstalled: a job saved on this same PC (serial
  // fingerprint) for this same ticket (ticket fingerprint), under the machine
  // id Windows had before. Only the step list comes back; never a serial.
  ipcMain.handle('jobs:findMoved', async (_evt, args) => {
    try {
      const ticketId = jobsTicketOf(args);
      if (!ticketId) return { ok: true, data: { found: false } };
      const serial = await jobsSerial(20000);
      if (!serial) return { ok: true, data: { found: false } };
      const r = await jobsStore().findMoved(getMachineId(), { serial, ticketId });
      return { ok: true, data: r.found ? { found: true, entry: r.entry } : { found: false } };
    } catch (e) { tmLog('jobs', 'find moved', 'failed', (e && e.message) || ''); return { ok: false, error: 'The USB stick could not be checked for an earlier job.' }; }
  });
  ipcMain.handle('jobs:adoptMoved', async (_evt, args) => {
    try {
      const ticketId = jobsTicketOf(args);
      if (!ticketId) return { ok: false, error: 'Pick the ticket in the top bar first.' };
      const serial = await jobsSerial(20000);
      if (!serial) return { ok: false, error: 'This PC’s serial number could not be read, so the earlier job cannot be matched to it.' };
      const r = await jobsStore().adoptMoved(getMachineId(), { serial, ticketId });
      if (!r.ok) return { ok: false, error: r.error };
      // The job record for the ticket moves with it, so the report covers the whole job.
      try {
        const jr = require('./job-record-store');
        await jr.createFileStore({ file: path.join(getDataDir(), jr.FILE), machineId: getMachineId, onError: (what) => tmLog('jobrec', what, 'failed') })
          .rehome(ticketId, r.entry.job + ':' + r.entry.startedAt, r.from);
      } catch (e) { tmLog('jobs', 'move job record', 'failed', (e && e.message) || ''); }
      tmLog('jobs', 'carried on after reinstall', 'ok', Object.keys(r.entry.steps || {}).length + ' steps');
      return { ok: true, data: r.entry };
    } catch (e) { tmLog('jobs', 'adopt moved', 'failed', (e && e.message) || ''); return { ok: false, error: 'The earlier job could not be moved to this PC.' }; }
  });

  // ---- Parts & Quotes: shop pricing + per-shop price/URL overrides (portable) ----
  ipcMain.handle('parts:get', async () => {
    const cfg = await readConfig();
    const p = (cfg.parts && typeof cfg.parts === 'object') ? cfg.parts : {};
    return {
      settings: Object.assign({ shopFee: 35, markupValue: 15, markupType: 'amount', includeVat: true }, p.settings || {}),
      prices: (p.prices && typeof p.prices === 'object') ? p.prices : {},
      urls: (p.urls && typeof p.urls === 'object') ? p.urls : {},
      laptopCost: (p.laptopCost && typeof p.laptopCost === 'object') ? p.laptopCost : {},
      // Supplier toggles: only the ones the tech has turned OFF are stored (default on).
      laptopSuppliers: (p.laptopSuppliers && typeof p.laptopSuppliers === 'object') ? p.laptopSuppliers : {},
      // Labour and services price list (prices only); the starter list until one is saved.
      services: quoteCheck.partsGetServices(p),
    };
  });
  // In-app live supplier price comparison for the Parts tab.
  ipcMain.handle('parts:search', async (_evt, args) => {
    try {
      const partsSuppliers = require('./parts/suppliers');
      let ebay = null, target = null;
      try { const c = await settings.getEbayForApi(); if (c && c.appId && c.certId) ebay = c; } catch { /* no keys */ }
      try { const c = await settings.getTargetForApi(); if (c && c.account && c.security) target = c; } catch { /* no keys */ }
      const queries = (args && (args.queries || args.query)) || '';
      return await partsSuppliers.searchAll((args && args.suppliers) || [], queries, { ebay, target });
    } catch (e) {
      return { ok: false, items: [], perSupplier: [], message: (e && e.message) || 'Search failed.' };
    }
  });
  // ---- Parts search history (business intelligence: what you look up, how often) ----
  function historyPath() { return path.join(getDataDir(), 'parts-history.json'); }
  async function readHistory() { try { const j = JSON.parse(await fsp.readFile(historyPath(), 'utf8')); return (j && typeof j === 'object') ? j : {}; } catch { return {}; } }
  // Temp file then rename, so a cut-off write cannot leave half a file.
  async function writeHistory(obj) {
    const p = historyPath();
    const tmp = p + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try { await fsp.writeFile(tmp, JSON.stringify(obj), 'utf8'); await fsp.rename(tmp, p); return true; }
    catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } tmLog('parts', 'history write', 'failed', (e && e.code) || ''); return false; }
  }
  // What may be stored (text lengths, part types, how many records) is decided
  // in parts/parts-db.js. One change at a time, so two lookups cannot overlap.
  const partsStore = require('./parts/parts-db');
  const historySerial = partsStore.makeSerial();
  ipcMain.handle('parts:historyGet', async () => { const h = await readHistory(); return Object.values(h); });
  ipcMain.handle('parts:historyClear', async () => {
    try { const ok = await historySerial(() => writeHistory({})); return ok ? { ok: true } : { ok: false, error: 'The search history could not be cleared on the USB stick. Check the stick is plugged in and not full, then try again.' }; }
    catch { return { ok: false, error: 'The search history could not be cleared. Try again.' }; }
  });
  ipcMain.handle('parts:historyLog', async (_evt, args) => {
    try {
      if (!args || !Array.isArray(args.items) || !args.items.length) return { ok: true };
      const ok = await historySerial(async () => writeHistory(partsStore.logHistory(await readHistory(), args, new Date())));
      return ok ? { ok: true } : { ok: false, error: 'The lookup could not be added to the search history on the USB stick.' };
    } catch { return { ok: false, error: 'The lookup could not be added to the search history.' }; }
  });

  // eBay developer keys (for reliable live eBay prices)
  ipcMain.handle('ebay:get', async () => settings.getEbayPublic());
  ipcMain.handle('ebay:save', async (_evt, a) => settings.saveEbay(a || {}));
  ipcMain.handle('ebay:test', async () => {
    const c = await settings.getEbayForApi();
    if (!c.appId || !c.certId) return { ok: false, message: 'Enter both the App ID and Cert ID first.' };
    return require('./parts/suppliers').testEbay(c);
  });

  // Target Components XML keys (for live trade stock + price in the parts finder)
  ipcMain.handle('target:get', async () => settings.getTargetPublic());
  ipcMain.handle('target:save', async (_evt, a) => settings.saveTarget(a || {}));
  ipcMain.handle('target:test', async () => {
    const c = await settings.getTargetForApi();
    if (!c.account || !c.security) return { ok: false, message: 'Enter both the account code and the XML security code first.' };
    return require('./parts/suppliers').testTarget(c);
  });

  // ---- PC Builder (in-shop builds from live Target stock) ----
  const pcbTarget = require('./parts/target');
  pcbTarget.init(getDataDir());
  const PCB_MARKUPS = { cpu: 6, gpu: 6, mb: 12, mem: 15, ssd: 12, psu: 20, case: 25, cool: 25, os: 10 };
  const PCB_DEFAULTS = { markupPct: 15, markups: PCB_MARKUPS, buildFee: 83.33, includeVat: true, whoBuilds: 'us', cardFeePct: 2, warrantyPct: 1.5, targetBuildFee: 35, targetCarriage: 6, carriageFreeOver: 500, handout: { phone: '', email: '', address: '', website: '', validDays: 7 }, delivery: { contact: '', company: '', line1: '', line2: '', town: '', postcode: '', phone: '', email: '' } };
  async function readPcbSettings() {
    const cfg = await readConfig();
    const p = (cfg.pcb && typeof cfg.pcb === 'object') ? cfg.pcb : {};
    // Older settings had one markup for every part. A shop that changed it from the old 15% default keeps that
    // figure on every part type; otherwise the researched per-part defaults apply.
    const legacy = !(p.markups && typeof p.markups === 'object') && Number.isFinite(Number(p.markupPct)) && Number(p.markupPct) !== 15 ? Number(p.markupPct) : null;
    const base = legacy == null ? PCB_MARKUPS : Object.fromEntries(Object.keys(PCB_MARKUPS).map((k) => [k, legacy]));
    return Object.assign({}, PCB_DEFAULTS, p, { markups: Object.assign({}, base, (p.markups && typeof p.markups === 'object') ? p.markups : {}), handout: Object.assign({}, PCB_DEFAULTS.handout, (p.handout && typeof p.handout === 'object') ? p.handout : {}), delivery: Object.assign({}, PCB_DEFAULTS.delivery, p.delivery || {}) });
  }
  const pcbCreds = async () => { try { return await settings.getTargetForApi(); } catch { return {}; } };
  ipcMain.handle('pcb:catalog', async (_evt, a) => {
    try { const r = await pcbTarget.catalog(await pcbCreds(), String((a && a.slot) || ''), !!(a && a.force)); return r.ok ? { ok: true, data: r } : { ok: false, error: r.message || 'Could not load parts.', code: r.code || '' }; }
    catch (e) { return { ok: false, error: (e && e.message) || 'Could not load parts.' }; }
  });
  ipcMain.handle('pcb:check', async (_evt, a) => {
    try { const r = await pcbTarget.stockCheck(await pcbCreds(), Array.isArray(a && a.codes) ? a.codes : []); return r.ok ? { ok: true, data: r.items } : { ok: false, error: r.message }; }
    catch (e) { return { ok: false, error: (e && e.message) || 'Check failed.' }; }
  });
  ipcMain.handle('pcb:image', async (_evt, a) => {
    try { const r = await pcbTarget.image(String((a && a.url) || '')); return r.ok ? { ok: true, data: r.data } : { ok: false, error: r.message }; }
    catch { return { ok: false, error: 'Image failed.' }; }
  });
  ipcMain.handle('pcb:basket', async (_evt, a) => {
    try {
      const s = await readPcbSettings();
      const r = await pcbTarget.basketCreate(await pcbCreds(), { lines: (a && a.lines) || [], ref: (a && a.ref) || 'TM build', delivery: s.delivery });
      if (r.ok) tmLog('pcb', 'basket', 'created', 'Target basket ' + (r.ordnum || '?') + ', ' + ((a && a.lines) || []).length + ' lines');
      return r.ok ? { ok: true, data: r } : { ok: false, error: r.message };
    } catch (e) { return { ok: false, error: (e && e.message) || 'Basket failed.' }; }
  });
  ipcMain.handle('pcb:getSettings', async () => {
    try { const s = await readPcbSettings(); const t = await settings.getTargetPublic(); return { ok: true, data: Object.assign(s, { hasKeys: !!(t && t.hasKeys) }) }; }
    catch (e) { return { ok: false, error: (e && e.message) || 'Could not read settings.' }; }
  });
  ipcMain.handle('pcb:saveSettings', async (_evt, a) => {
    try {
      // Read, change and write inside the settings lock, so a key or other
      // setting saved at the same moment is not written over.
      const next = await updateConfig(async (cfg) => {
        const cur = await readPcbSettings(); const x = a || {};
        const n = (v, lo, hi, d) => { const f = parseFloat(v); return isFinite(f) ? Math.min(hi, Math.max(lo, f)) : d; };
        const str = (v, max) => String(v == null ? '' : v).slice(0, max);
        const next = {
          markupPct: n(x.markupPct, 0, 200, cur.markupPct),
          buildFee: n(x.buildFee, 0, 2000, cur.buildFee),
          includeVat: x.includeVat === undefined ? cur.includeVat : !!x.includeVat,
          markups: Object.assign({}, cur.markups),
          whoBuilds: x.whoBuilds === 'target' ? 'target' : x.whoBuilds === 'us' ? 'us' : cur.whoBuilds,
          cardFeePct: n(x.cardFeePct, 0, 10, cur.cardFeePct),
          warrantyPct: n(x.warrantyPct, 0, 20, cur.warrantyPct),
          targetBuildFee: n(x.targetBuildFee, 0, 500, cur.targetBuildFee),
          targetCarriage: n(x.targetCarriage, 0, 100, cur.targetCarriage),
          carriageFreeOver: n(x.carriageFreeOver, 0, 5000, cur.carriageFreeOver),
          delivery: Object.assign({}, cur.delivery),
          handout: Object.assign({}, cur.handout),
        };
        if (x.handout && typeof x.handout === 'object') {
          for (const [k, max] of [['phone', 40], ['email', 80], ['address', 160], ['website', 80]]) if (x.handout[k] !== undefined) next.handout[k] = str(x.handout[k], max).replace(/[\u0000-\u001f]/g, ' ');
          if (x.handout.validDays !== undefined) next.handout.validDays = Math.round(n(x.handout.validDays, 1, 60, cur.handout.validDays || 7));
        }
        if (x.markups && typeof x.markups === 'object') for (const k of Object.keys(PCB_MARKUPS)) if (x.markups[k] !== undefined) next.markups[k] = n(x.markups[k], 0, 200, next.markups[k]);
        if (x.delivery && typeof x.delivery === 'object') for (const k of Object.keys(PCB_DEFAULTS.delivery)) if (x.delivery[k] !== undefined) next.delivery[k] = str(x.delivery[k], 60);
        cfg.pcb = next;
        return next;
      });
      return { ok: true, data: next };
    } catch (e) { return { ok: false, error: (e && e.message) || 'Could not save settings.' }; }
  });

  // ---- PC Builder: saved builds, history, customer handout PDF ----
  // Builds hold customer names: stored only in pcb-builds.json on the stick,
  // never synced, uploaded or logged (logs carry counts only).
  const pcbBuilds = require('./parts/pcb-builds');
  const pcbStore = pcbBuilds.createStore(getDataDir());
  // Once per start: clear out cut-off writes and old recovery copies left
  // beside the data files (they hold the same data as the files themselves).
  // Saved builds are swept by their own store.
  (async () => {
    const stale = require('./stale-files');
    for (const f of [getConfigPath(), checklistPath(), partsDbPath(), historyPath(), path.join(getDataDir(), require('./ask/saved').FILE)]) { try { await stale.sweep(f); } catch { /* best effort */ } }
  })().catch(() => { /* best effort */ });
  ipcMain.handle('pcb:builds:list', async () => {
    try { const db = await pcbStore.list(); return { ok: true, data: { saved: db.saved, history: db.history } }; }
    catch { return { ok: false, error: 'Could not read saved builds.' }; }
  });
  ipcMain.handle('pcb:builds:save', async (_evt, a) => {
    try { const r = await pcbStore.save(a || {}); tmLog('pcb', 'build', 'saved', 'Saved a build'); return { ok: true, data: r }; }
    catch (e) { return { ok: false, error: (e && /^(Give|There)/.test(e.message || '') && e.message) || 'Could not save the build.' }; }
  });
  ipcMain.handle('pcb:builds:delete', async (_evt, a) => {
    try { const ok = await pcbStore.remove(String((a && a.id) || '')); return ok ? { ok: true } : { ok: false, error: 'That build was not found.' }; }
    catch { return { ok: false, error: 'Could not delete the build.' }; }
  });
  ipcMain.handle('pcb:builds:record', async (_evt, a) => {
    try { const r = await pcbStore.record(a || {}); return { ok: true, data: r }; }
    catch { return { ok: false, error: 'Could not add to the build history.' }; }
  });
  let handoutBusy = false;
  ipcMain.handle('pcb:handout', async (_evt, a) => {
    if (handoutBusy) return { ok: false, error: 'A handout is already being made.' };
    handoutBusy = true;
    const tmp = path.join(require('os').tmpdir(), 'tm-handout-' + crypto.randomBytes(6).toString('hex') + '.html');
    let win = null;
    try {
      const d = pcbBuilds.cleanHandout(a || {});
      const s = await readPcbSettings(); const h = s.handout || {};
      d.shop = { name: d.shop.name, phone: h.phone || '', email: h.email || '', address: h.address || '', website: h.website || '' };
      d.validDays = Math.round(Math.min(60, Math.max(1, Number(h.validDays) || 7)));
      // Logo: an uploaded one (already in d.logo), else a Branding preset's bundled file,
      // else the TM logo, but only for the TM brand: another shop's name prints as text.
      if (!d.logo) {
        const preset = a && typeof a.logoFile === 'string' && /^logo-[a-z0-9-]+\.svg$/.test(a.logoFile) ? a.logoFile : '';
        const isTm = !d.shop.name || d.shop.name === 'Technical Merritt Computer Services';
        const file = preset || (isTm ? 'logo-light.svg' : '');
        if (file) { try { d.logo = 'data:image/svg+xml;base64,' + (await fsp.readFile(path.join(__dirname, '..', 'renderer', file))).toString('base64'); } catch { /* text name instead */ } }
      }
      // Product photos come only from Target's image hosts, through the same capped fetcher as the builder.
      const images = {};
      await Promise.all(d.parts.filter((p) => p.imageUrl).map(async (p) => { try { const r = await pcbTarget.image(p.imageUrl); if (r && r.ok) images[p.imageUrl] = r.data; } catch { /* no photo */ } }));
      await fsp.writeFile(tmp, pcbBuilds.handoutHtml(d, images), 'utf8');
      // Render in a hidden, sandboxed window with scripts off and no navigation.
      win = new BrowserWindow({ show: false, width: 800, height: 1130, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false } });
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await Promise.race([win.loadFile(tmp), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
      const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
      win.destroy(); win = null;
      // The page holds the customer's name: remove it before the save dialog waits on the user.
      await fsp.rm(tmp, { force: true }).catch(() => {});
      const picked = await dialog.showSaveDialog(mainWindow, { title: 'Save customer handout', defaultPath: path.join(app.getPath('documents'), pcbBuilds.handoutFileName(d.customer, d.date)), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
      await fsp.writeFile(picked.filePath, pdf);
      tmLog('pcb', 'handout', 'saved', 'Customer handout PDF saved');
      shell.openPath(picked.filePath).catch(() => {});
      return { ok: true, data: { path: picked.filePath } };
    } catch (e) {
      return { ok: false, error: e && e.message === 'timeout' ? 'Making the PDF took too long. Try again.' : 'Could not make the PDF.' };
    } finally {
      handoutBusy = false;
      if (win) { try { win.destroy(); } catch { /* ignore */ } }
      fsp.rm(tmp, { force: true }).catch(() => {});
    }
  });

  // ---- Shared part-number database (harvest + pin, synced via GitHub) ----
  function partsDbPath() { return path.join(getDataDir(), 'parts-db.json'); }
  async function readPartsDb() {
    const p = partsDbPath();
    let raw;
    try { raw = await fsp.readFile(p, 'utf8'); } catch { return { version: 1, entries: {} }; } // no file yet
    try { const j = JSON.parse(raw); return (j && j.entries) ? j : { version: 1, entries: {} }; }
    catch (e) {
      // An EXISTING file failed to parse (torn/corrupt write). Don't silently
      // discard it — back it up and log, so a bad DB can be recovered.
      try { await fsp.copyFile(p, p + '.corrupt-' + Date.now() + '.bak'); } catch { /* ignore */ }
      require('./stale-files').sweep(p).catch(() => {}); // newest recovery copy only
      tmLog('partsdb', 'read', 'corrupt', (e && e.message) || 'JSON parse failed');
      return { version: 1, entries: {} };
    }
  }
  async function writePartsDb(db) {
    // Atomic: write a temp file then rename over the original, so a crash or a
    // stick-pull mid-write can never truncate parts-db.json to empty.
    const p = partsDbPath();
    const tmp = p + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try { await fsp.writeFile(tmp, JSON.stringify(db), 'utf8'); await fsp.rename(tmp, p); return true; }
    catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } tmLog('partsdb', 'write', 'failed', (e && e.message) || ''); return false; }
  }
  // Every change to parts-db.json (pin, remove, the merge after a download)
  // re-reads the file and writes it inside this queue, so a pin made while
  // GitHub is still answering a sync is never overwritten by the older copy.
  // The network calls themselves stay outside the queue.
  const partsDbSerial = partsStore.makeSerial();
  const PARTSDB_NET_TIMEOUT_MS = 30000;
  const PARTSDB_MAX_BYTES = 20 * 1024 * 1024;
  const PARTSDB_UNREADABLE = 'The shared part-number database on GitHub could not be read, so nothing was uploaded or changed. Check that parts-db.json in the update repository is valid JSON, then sync again.';
  const PARTSDB_SAVE_FAILED = 'The part-number database could not be saved on the USB stick. Check the stick is plugged in and not full, then try again.';
  // Download the shared copy. Only a missing file (404) counts as "empty": a
  // file that is there but cannot be read is an error, never an empty database,
  // because the next upload would replace everyone's numbers with this stick's.
  async function fetchRemotePartsDb(token) {
    const repo = await getUpdateRepo();
    const headers = { 'User-Agent': 'TMToolset', Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = 'token ' + token;
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), PARTSDB_NET_TIMEOUT_MS);
    try {
      const r = await fetch('https://api.github.com/repos/' + repo + '/contents/parts-db.json?ref=' + UPDATE_BRANCH, { headers, signal: ac.signal });
      if (r.status === 404) return { ok: true, db: { version: 1, entries: {} }, sha: null };
      if (!r.ok) return { ok: false, status: r.status };
      let j = null;
      try { j = await r.json(); } catch { /* handled below */ }
      const sha = (j && typeof j === 'object' && !Array.isArray(j) && typeof j.sha === 'string' && /^[a-f0-9]{40,64}$/.test(j.sha)) ? j.sha : '';
      if (!sha) return { ok: false, unreadable: true, error: PARTSDB_UNREADABLE };
      let text = '';
      if (typeof j.content === 'string' && j.content.trim() && (j.encoding == null || j.encoding === 'base64')) {
        text = Buffer.from(j.content, 'base64').toString('utf8');
      } else {
        // Over 1 MB GitHub leaves the content out. Fetch that exact version by
        // its id, so the text and the sha used for the upload always match.
        const b = await fetch('https://api.github.com/repos/' + repo + '/git/blobs/' + sha, { headers: Object.assign({}, headers, { Accept: 'application/vnd.github.raw' }), signal: ac.signal });
        if (!b.ok) return { ok: false, status: b.status };
        const len = parseInt((b.headers && b.headers.get && b.headers.get('content-length')) || '', 10);
        if (Number.isFinite(len) && len > PARTSDB_MAX_BYTES) return { ok: false, unreadable: true, error: PARTSDB_UNREADABLE };
        text = await b.text();
        if (text.length > PARTSDB_MAX_BYTES) return { ok: false, unreadable: true, error: PARTSDB_UNREADABLE };
      }
      const db = partsStore.parseRemote(text);
      if (!db) return { ok: false, unreadable: true, error: PARTSDB_UNREADABLE };
      return { ok: true, db, sha };
    } catch { return { ok: false, error: 'GitHub could not be reached. Check the internet connection, then sync again.' }; }
    finally { clearTimeout(timer); }
  }
  function partsDbRemoteProblem(got, hasToken) {
    if (got && got.error) return got.error;
    const st = (got && got.status) || 0;
    if (st === 401 || (st === 403 && hasToken)) return 'GitHub refused the saved token (HTTP ' + st + '). Check the GitHub token in Settings, Supplier accounts, then sync again.';
    if (st === 403 || st === 429) return 'GitHub is limiting requests from this connection (HTTP ' + st + '). Try again in a few minutes, or save a GitHub token in Settings, Supplier accounts.';
    return 'GitHub answered HTTP ' + (st || '?') + ' when asked for the shared part-number database. Try again in a minute.';
  }
  // Download, merge into the local file, and (with a token, when this stick
  // holds something the shared copy does not) upload the result.
  // -> { ok, db, uploaded, pending, message }
  //    ok: the download and local merge worked; uploaded: an upload was made;
  //    pending: this stick still holds changes that are not on GitHub.
  async function syncPartsDb(token, attempt) {
    const got = await fetchRemotePartsDb(token);
    if (!got.ok) return { ok: false, db: await readPartsDb(), uploaded: false, pending: false, message: partsDbRemoteProblem(got, !!token) };
    const step = await partsDbSerial(async () => {
      const local = await readPartsDb();
      const merged = partsStore.mergePartsDb(got.db, local);
      const changed = !partsStore.sameContent(merged, got.db);
      merged.updated = changed ? new Date().toISOString() : (got.db.updated || local.updated || new Date().toISOString());
      const wrote = await writePartsDb(merged);
      return { merged, changed, wrote };
    });
    if (!step.wrote) return { ok: false, db: await readPartsDb(), uploaded: false, pending: step.changed, message: PARTSDB_SAVE_FAILED };
    if (!step.changed) return { ok: true, db: step.merged, uploaded: false, pending: false, message: '' };
    if (!token) return { ok: true, db: step.merged, uploaded: false, pending: true, message: 'No GitHub token is saved, so your own changes stay on this stick. Add one in Settings, Supplier accounts, to share them.' };
    const repo = await getUpdateRepo();
    const body = { message: 'Update parts-db.json', content: Buffer.from(JSON.stringify(step.merged, null, 2), 'utf8').toString('base64'), branch: UPDATE_BRANCH };
    if (got.sha) body.sha = got.sha;
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), PARTSDB_NET_TIMEOUT_MS);
    try {
      const p = await fetch('https://api.github.com/repos/' + repo + '/contents/parts-db.json', { method: 'PUT', headers: { Authorization: 'token ' + token, 'User-Agent': 'TMToolset', 'Content-Type': 'application/json', Accept: 'application/vnd.github+json' }, body: JSON.stringify(body), signal: ac.signal });
      if (p.status >= 200 && p.status < 300) return { ok: true, db: step.merged, uploaded: true, pending: false, message: '' };
      // 409: another device uploaded in between. Fetch again and retry once.
      if (p.status === 409 && !attempt) { clearTimeout(timer); return syncPartsDb(token, 1); }
      let msg = 'GitHub answered HTTP ' + p.status + ' to the upload. Your changes are saved on this stick; sync again in a minute.';
      if (p.status === 401 || p.status === 403 || p.status === 404) msg = 'GitHub refused the upload (HTTP ' + p.status + '). Check the GitHub token in Settings, Supplier accounts, has “Contents: read and write” on the update repository. Your changes are saved on this stick.';
      if (p.status === 409) msg = 'Another device updated the shared database at the same moment. Your changes are saved on this stick; sync again to upload them.';
      return { ok: true, db: step.merged, uploaded: false, pending: true, message: msg };
    } catch { return { ok: true, db: step.merged, uploaded: false, pending: true, message: 'GitHub could not be reached for the upload. Your changes are saved on this stick; sync again when the internet is back.' }; }
    finally { clearTimeout(timer); }
  }
  // Syncro agent installer links are NOT synced anywhere: the update repo is
  // public, and an account-wide installer link must never be published. The
  // link lives only in tools.json on the USB stick.
  ipcMain.handle('partsdb:get', async () => readPartsDb());

  // ---- Battery cross-reference (battery-packs.json): read-only, kept apart from
  // parts-db.json so older app versions, which rewrite parts-db.json on sync, can
  // never drop it. Order: this session's copy -> GitHub -> last downloaded copy ->
  // the copy bundled with the app.
  let batteryPacks = null; let batteryPacksAt = 0;
  const BATTERY_TTL_MS = 6 * 60 * 60 * 1000;
  // Keep only well-formed entries, so one bad commit to battery-packs.json can't break the finder.
  function cleanBatteryPacks(j) {
    if (!j || typeof j !== 'object' || !j.packs || typeof j.packs !== 'object' || Array.isArray(j.packs) || !j.models || typeof j.models !== 'object' || Array.isArray(j.models)) return null;
    const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    // Ids are plain codes; anything else (including prototype names such as
    // "constructor") is dropped, and references are checked as own properties.
    const PACK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
    const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const packs = {};
    for (const [id, p] of Object.entries(j.packs)) {
      if (!p || typeof p !== 'object' || !PACK_ID.test(id) || RESERVED.has(id)) continue;
      const codes = Array.isArray(p.codes) ? p.codes.filter((c) => typeof c === 'string' && c.length && c.length <= 40).slice(0, 80) : [];
      const primary = str(p.primary, 40) || codes[0]; if (!primary) continue;
      packs[id] = { primary, codes, cells: num(p.cells), volts: num(p.volts), wh: num(p.wh), confidence: num(p.confidence), sources: Array.isArray(p.sources) ? p.sources.filter((x) => typeof x === 'string' && /^https:\/\//.test(x)).slice(0, 10) : [] };
    }
    const models = {};
    for (const [id, m] of Object.entries(j.models)) {
      if (!m || typeof m !== 'object' || !MODEL_ID.test(id) || RESERVED.has(id)) continue;
      const list = Array.isArray(m.packs) ? m.packs.filter((e) => e && typeof e === 'object' && typeof e.pack === 'string' && own(packs, e.pack)).map((e) => ({ pack: e.pack, role: e.role === 'alternative' ? 'alternative' : 'standard', confidence: num(e.confidence), differs: str(e.differs, 600) })) : [];
      models[id] = { packs: list, note: str(m.note, 2000) };
    }
    return { version: num(j.version) || 1, updated: str(j.updated, 40), packs, models, unverified: Array.isArray(j.unverified) ? j.unverified.filter((x) => typeof x === 'string').slice(0, 500) : [] };
  }
  function batteryPacksPath() { return path.join(getDataDir(), 'battery-packs.json'); }
  async function fetchBatteryPacks() {
    const repo = await getUpdateRepo();
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10000);
    try {
      const r = await fetch('https://api.github.com/repos/' + repo + '/contents/battery-packs.json?ref=' + UPDATE_BRANCH, { headers: { 'User-Agent': 'TMToolset', Accept: 'application/vnd.github.raw' }, signal: ac.signal });
      if (!r.ok) return null;
      const max = 5 * 1024 * 1024;
      const len = parseInt(r.headers.get('content-length') || '', 10); if (isFinite(len) && len > max) return null;
      const reader = r.body && r.body.getReader ? r.body.getReader() : null; let text;
      if (reader) { const chunks = []; let total = 0; for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > max) { try { await reader.cancel(); } catch { /* ignore */ } return null; } chunks.push(Buffer.from(value)); } text = Buffer.concat(chunks).toString('utf8'); }
      else { text = await r.text(); if (Buffer.byteLength(text) > max) return null; }
      return cleanBatteryPacks(JSON.parse(text));
    } catch { return null; } finally { clearTimeout(t); }
  }
  ipcMain.handle('batterypacks:get', async (_evt, a) => {
    try {
      const force = !!(a && a.force);
      if (batteryPacks && !force && Date.now() - batteryPacksAt < BATTERY_TTL_MS) return { ok: true, data: batteryPacks };
      const remote = await fetchBatteryPacks();
      if (remote) {
        batteryPacks = remote; batteryPacksAt = Date.now();
        try { const p = batteryPacksPath(); const tmp = p + '.tmp-' + process.pid; await fsp.writeFile(tmp, JSON.stringify(remote), 'utf8'); await fsp.rename(tmp, p); } catch { /* cache is best-effort */ }
        return { ok: true, data: remote };
      }
      if (batteryPacks) return { ok: true, data: batteryPacks };
      try { const j = JSON.parse(await fsp.readFile(batteryPacksPath(), 'utf8')); const c = cleanBatteryPacks(j); if (c) { batteryPacks = c; batteryPacksAt = Date.now() - BATTERY_TTL_MS + 10 * 60 * 1000; return { ok: true, data: c }; } } catch { /* no download yet */ }
      try { const j = JSON.parse(await fsp.readFile(path.join(__dirname, 'parts', 'battery-packs.json'), 'utf8')); const c = cleanBatteryPacks(j); if (c) { batteryPacks = c; batteryPacksAt = Date.now() - BATTERY_TTL_MS + 10 * 60 * 1000; return { ok: true, data: c }; } } catch { /* not bundled */ }
      return { ok: false, error: 'Battery cross-reference not available.' };
    } catch (e) { return { ok: false, error: (e && e.message) || 'Battery cross-reference failed.' }; }
  });
  // "Sync part numbers now" and the automatic sync when the Parts tab opens:
  // download, merge, and upload anything this stick has that GitHub does not.
  ipcMain.handle('partsdb:sync', async () => {
    try {
      const { token } = await settings.getGithubForApi();
      return await syncPartsDb(token);
    } catch (e) {
      tmLog('partsdb', 'sync', 'failed', (e && e.code) || '');
      return { ok: false, db: await readPartsDb().catch(() => ({ version: 1, entries: {} })), uploaded: false, pending: false, message: 'The part-number database could not be synced. Check the USB stick is plugged in, then try again.' };
    }
  });
  ipcMain.handle('partsdb:test', async () => {
    const { token } = await settings.getGithubForApi();
    if (!token) return { ok: false, message: 'Enter a GitHub token first.' };
    const repo = await getUpdateRepo();
    try {
      const r = await fetch('https://api.github.com/repos/' + repo, { headers: { Authorization: 'token ' + token, 'User-Agent': 'TMToolset', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) return { ok: false, message: 'Token rejected (HTTP ' + r.status + ').' };
      const j = await r.json();
      if (j && j.permissions && j.permissions.push) return { ok: true, message: 'Token verified — database sync is on.' };
      return { ok: false, message: 'Token works but has no write access to the repo — give it Contents: read & write.' };
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { ok: false, message: 'GitHub did not answer within 20 seconds. Check the internet connection and try again.' };
      return { ok: false, message: (e && e.message) || 'test failed' };
    }
  });
  // Pin and remove: everything from the page is checked by cleanPin() before
  // it is stored or uploaded (the update repository is public).
  async function partsDbChange(a, forRemove) {
    const pin = partsStore.cleanPin(a, { forRemove });
    if (!pin.ok) return { ok: false, message: pin.message };
    const local = await partsDbSerial(async () => {
      const db = await readPartsDb();
      const r = forRemove ? partsStore.applyRemove(db, pin) : partsStore.applyPin(db, pin);
      if (!r.ok) return r;
      return (await writePartsDb(db)) ? { ok: true } : { ok: false, message: PARTSDB_SAVE_FAILED };
    });
    if (!local.ok) return { ok: false, message: local.message, db: await readPartsDb() };
    let pushed = false; let pushMsg = '';
    const { token } = await settings.getGithubForApi();
    if (token) { const r = await syncPartsDb(token); pushed = !!(r.ok && !r.pending); pushMsg = pushed ? '' : (r.message || 'The upload did not finish.'); }
    return { ok: true, db: await readPartsDb(), pushed, pushMsg, hasToken: !!token };
  }
  ipcMain.handle('partsdb:pin', async (_evt, a) => {
    try { return await partsDbChange(a, false); }
    catch (e) { tmLog('partsdb', 'pin', 'failed', (e && e.code) || ''); return { ok: false, message: 'The part number could not be pinned. Check the USB stick is plugged in, then try again.' }; }
  });
  // A removal is recorded as well as applied, so a sync with a copy that still
  // holds the number (GitHub, another stick) does not bring it back.
  ipcMain.handle('partsdb:remove', async (_evt, a) => {
    try { return await partsDbChange(a, true); }
    catch (e) { tmLog('partsdb', 'remove', 'failed', (e && e.code) || ''); return { ok: false, message: 'The part number could not be removed. Check the USB stick is plugged in, then try again.' }; }
  });
  ipcMain.handle('github:get', async () => settings.getGithubPublic());
  ipcMain.handle('github:save', async (_evt, a) => settings.saveGithub(a || {}));

  // Detect THIS machine's make/model (+ internal panel EDID) for "find the part for this PC".
  ipcMain.handle('parts:thisPc', async () => {
    try {
      return await runPowerShellScript({ scriptPath: path.join(__dirname, 'parts', 'thispc.ps1'), timeoutMs: 20000 });
    } catch (e) {
      return { ok: false, message: (e && e.message) || 'Could not read this PC.' };
    }
  });
  // The saved block is rebuilt from known fields only (numbers within range,
  // http/https links, short keys); see cleanPartsSave in parts/parts-db.js.
  // A map that is sent replaces the stored one (that is how deletes work).
  // The services list is checked and saved with them (quote-check.js), so a
  // save of one can never overwrite the other.
  ipcMain.handle('parts:save', async (_evt, args) => {
    try {
      await updateConfig((cfg) => { cfg.parts = quoteCheck.mergePartsSave(partsStore, args, cfg.parts); });
      return { ok: true };
    } catch (e) {
      if (e && e.code === 'BAD_SERVICES') return { ok: false, error: 'The labour and services list was not in the right shape, so nothing was saved. Open the Parts & Quotes tab again and retry.' };
      tmLog('parts', 'save', 'failed', (e && e.code) || '');
      return { ok: false, error: 'The Parts settings could not be saved on the USB stick. Check the stick is plugged in and not full, then try again.' };
    }
  });

  // ---- Emsisoft deploy (partner API: create workspace + installer links) ----
  ipcMain.handle('emsisoft:get', async () => emsisoft && settings.getEmsisoftPublic());
  ipcMain.handle('emsisoft:save', async (_evt, payload) => settings.saveEmsisoft(payload || {}));
  ipcMain.handle('emsisoft:test', async (_evt, payload) => {
    const stored = await settings.getEmsisoftForApi();
    const key = (payload && payload.key) || stored.key;
    return emsisoft.testConnection({ key });
  });
  ipcMain.handle('emsisoft:products', async () => ({ ok: true, products: emsisoft.PRODUCTS }));
  ipcMain.handle('emsisoft:listLicences', async (_evt, args) => {
    const { key } = await settings.getEmsisoftForApi();
    if (!key) return { ok: false, message: 'Add your Emsisoft API key in the Settings tab first.' };
    return emsisoft.listLicences({ key, product: args && args.product });
  });
  ipcMain.handle('emsisoft:findWorkspace', async (_evt, args) => {
    const { key } = await settings.getEmsisoftForApi();
    if (!key) return { ok: false, message: 'Add your Emsisoft API key in the Settings tab first.' };
    return emsisoft.findWorkspace({ key, name: args && args.name });
  });
  ipcMain.handle('emsisoft:getLinks', async (_evt, args) => {
    const { key } = await settings.getEmsisoftForApi();
    if (!key) return { ok: false, message: 'Add your Emsisoft API key in the Settings tab first.' };
    const res = await emsisoft.getLinks({ key, name: args && args.name, guid: args && args.guid, pgGuid: args && args.pgGuid });
    tmLog('emsisoft', 'get links', res.ok ? ('ok ' + (res.guid || '')) : 'failed', emsisoft.traceStatusLines(res.trace));
    return res;
  });
  ipcMain.handle('emsisoft:listPolicyTemplates', async () => {
    const { key } = await settings.getEmsisoftForApi();
    if (!key) return { ok: false, message: 'Add your Emsisoft API key in the Settings tab first.' };
    return emsisoft.listPolicyTemplates({ key });
  });
  ipcMain.handle('emsisoft:deploy', async (_evt, args) => {
    const { key } = await settings.getEmsisoftForApi();
    if (!key) return { ok: false, message: 'Add your Emsisoft API key in the Settings tab first.' };
    // Default policy template (from Settings) unless the call overrides it.
    let template = (args && args.template) || null;
    if (!template) {
      try { const pub = await settings.getEmsisoftPublic(); const pt = pub.defaults && pub.defaults.policyTemplate; if (pt && pt.guid) template = { guid: pt.guid, name: pt.name }; } catch { /* ignore */ }
    }
    const res = await emsisoft.deploy({
      key,
      name: args && args.name,
      customerEmail: args && args.customerEmail,
      licence: args && args.licence,
      template,
    });
    const lic = (args && args.licence) || {};
    // Ids and HTTP statuses only: never the workspace (customer) name or reply bodies.
    tmLog('emsisoft', 'deploy ' + String(lic.type || '?').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20), res.ok ? ('ok' + (res.guid ? ' ' + res.guid : '')) : 'failed', emsisoft.traceStatusLines(res.trace));
    return res;
  });

  // ---- Download an Emsisoft installer to the Downloads folder (no auto-install) ----
  ipcMain.handle('emsisoft:download', async (_evt, args) => {
    const url = String((args && args.url) || '');
    let u;
    try { u = new URL(url); } catch { return { ok: false, message: 'Invalid download link.' }; }
    if (u.protocol !== 'https:' || u.username || u.password) return { ok: false, message: 'That link isn’t a secure Emsisoft download.' };
    if (!/(^|\.)emsisoft\.com$/i.test(u.hostname)) return { ok: false, message: 'That link isn’t an Emsisoft download.' };
    let destDir; try { destDir = app.getPath('downloads'); } catch { destDir = app.getPath('temp'); }
    const fname = emsisoftFileName(u.pathname);
    const destPath = path.join(destDir, fname);
    // Belt and braces: the file must land directly in the Downloads folder.
    if (path.dirname(path.resolve(destPath)) !== path.resolve(destDir)) return { ok: false, message: 'That download has an unusual file name, so it was not saved.' };
    const onProgress = (pct, received, total) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('emsisoft:download-progress', { pct, received, total }); };
    try {
      await downloadToFile(u.href, destPath, onProgress, { httpsOnly: true });
      tmLog('emsisoft', 'download installer', 'ok', fname);
      return { ok: true, path: destPath, name: fname };
    } catch (e) {
      tmLog('emsisoft', 'download installer', 'failed', (e && e.message) || String(e));
      return { ok: false, message: (e && e.message) || String(e) };
    }
  });
  ipcMain.handle('emsisoft:reveal', async (_evt, args) => {
    const p = String((args && args.path) || '');
    try { if (p) shell.showItemInFolder(p); return { ok: true }; } catch (e) { return { ok: false, message: (e && e.message) || String(e) }; }
  });

  // ---- Scam recovery (scam:*, scamLib:*, scamCases:*): one register; fixes are off in this version ----
  // Before every module that posts to Syncro, so they all get the gate.
  let scamStoreHook = null;
  {
    const sc = require('./scam-ipc').register(ipcMain, {
      getDataDir, settings, syncro, tmLog, runPowerShellScript, powershellPath, shell, dialog, BrowserWindow, app,
      askDestructive, readConfig, brandName, exportDefaultPath, scanner, getWindow: () => mainWindow, isWinPE: IS_WINPE,
    });
    scamGate = sc.gateForPc;
    isScamBusy = sc.isBusy;
    scamStoreHook = sc.store;
    // Old closed jobs, old case records and any left-over PDF pages: tidied a little after start-up (counts only in the log).
    setTimeout(() => { sc.pruneOnStart().catch(() => {}); }, 8000).unref();
  }
  const scamGateDep = () => scamGate();

  // ---- PC monitor in the header (monitor:*): readings only, nothing saved or logged ----
  try {
    pcMonitor.register(ipcMain, {
      app, powerMonitor: require('electron').powerMonitor, readConfig, updateConfig, isWinPE: IS_WINPE,
      jobsRunning: () => jobsRunning() || loadTestRunning(), getWindow: () => mainWindow,
    });
  } catch { /* the app starts without the monitor */ }

  // ---- Low-spec PC (lowspec:*): idle readings, a short list of reversible changes, the result ----
  try {
    lowSpec.register(ipcMain, {
      app, powerMonitor: require('electron').powerMonitor, powerSaveBlocker: require('electron').powerSaveBlocker, isWinPE: IS_WINPE, getDataDir, getMachineId, tmLog,
      getWindow: () => mainWindow, monitor: pcMonitor,
      // Is another job running? `mine` is how many of Low-spec PC's own questions to Windows are in flight.
      jobsRunning: (mine) => {
        try { return (psActiveCount() - (Number(mine) || 0)) > 0 || !!packChild || !!isBootBusy() || !!isBootRepairBusy() || !!isRestoreBusy() || !!isScamBusy() || _updateBusy || loadTestRunning(); } catch { return true; }
      },
      // What the guided job on this PC already knows was done (counts and program names it holds already).
      jobFacts: async () => {
        const j = await jobsStore().get(getMachineId());
        if (!j || !j.job) return null;
        const out = { job: j.job, startedAt: j.startedAt, part: j.part && j.part.kind ? j.part.kind : '', changes: null, updates: null };
        try {
          const jr = require('./job-record-store');
          const recs = jr.createFileStore({ file: path.join(getDataDir(), jr.FILE), machineId: getMachineId, onError: (what) => tmLog('jobrec', what, 'failed') });
          const hit = await recs.findRun(j.job + ':' + j.startedAt);
          const got = hit ? await recs.get(hit.ticketId) : null;
          const rec = got && got.ok && got.data ? got.data : got && got.changes ? got : null;
          if (rec && rec.changes) {
            out.changes = { debloat: rec.changes.debloat, cleanup: rec.changes.cleanup, startup: rec.changes.startup };
            out.updates = rec.after && rec.after.updates ? rec.after.updates : null;
          }
        } catch { /* not recorded */ }
        return out;
      },
    });
  } catch { /* the app starts without Low-spec PC */ }

  // ---- Ask Claude (ask:*): questions about this PC, refused while a scam job is open ----
  require('./ask/ask-ipc').register(ipcMain, {
    settings, syncro, tmLog, runPowerShellScript, getDataDir, brandName, askDestructive, pages: askPages,
    scamGate: scamGateDep, isWinPE: IS_WINPE, isPackaged: app.isPackaged, execPath: process.execPath, env: process.env,
    // The Performance page: the header monitor's own copy of its readings, or null. The page never sends them.
    performance: () => pcMonitor.askSnapshot(),
  });

  // ---- Is this PC already in Syncro, and which open ticket is it here for? (no arguments) ----
  require('./syncro-thispc-ipc').register(ipcMain, { syncro, syncroAgent, settings, tmLog });
  // ---- Ticket panel and labour timer (syncro:ticket*, syncro:timer*) ----
  require('./syncro-ticket-ipc').register(ipcMain, { settings, syncro, tmLog, scamGate: scamGateDep });
  // ---- TM Rescue home (rescue:*): TM Toolset inside WinPE ----
  require('./rescue/rescue-ipc').register(ipcMain, { app, shell, settings, syncro, tmLog, runPowerShellScript, sys32, jobsRunning, isWinPE: IS_WINPE, scamGate: scamGateDep });
  // Create ticket for a walk-in (Group C): search first, create on confirm, one ticket per request.
  require('./syncro-create-ipc').register(ipcMain, { settings, syncro, tmLog, scamGate: scamGateDep });
  // ---- Save this PC to Syncro without duplicates (syncro:findAssets, syncro:saveAsset) ----
  require('./syncro-asset-ipc').register(ipcMain, { settings, syncro, syncroAgent, tmLog, scamGate: scamGateDep });
  // ---- Settings > Data on this stick (stickdata:summary, stickdata:delete) ----
  require('./stickdata-ipc').register(ipcMain, { getDataDir, askDestructive, tmLog, settings, pcbStore, jobsStore, checklistSerial, historySerial, scamStore: scamStoreHook });
  // ---- Boot repair (bootRepair:*): rebuild a customer drive's boot files, bench or rescue stick ----
  {
    const br = require('./bootrepair/bootrepair-ipc').register(ipcMain, {
      runPowerShellScript, powershellPath, killTree, getDataDir, askDestructive, dialog, shell, tmLog, ownLetters,
      getWindow: () => mainWindow, isPackaged: app.isPackaged, execPath: process.execPath,
      // Any other job (a backup image, a partition change, a boot stick, a script) blocks a repair.
      otherDiskJob: () => otherJobsRunning(),
      // Load storage drivers: refused while a Boot drive job runs; its list goes in a locked temp folder.
      isBootBusy: () => isBootBusy(),
      lockedDir: () => bootLockedDir('tm-drv-'),
    });
    isBootRepairBusy = br.isBusy;
    bootRepairBusyKind = br.busyKind;
    placeBootFixLauncher = br.placeLauncher;
  }
  // ---- Issue Scanner cards: Windows 11 readiness and the security check (scan:card*) ----
  require('./scanner/cards-ipc').register(ipcMain, { settings, syncro, tmLog, scanner, dialog, readConfig, brandName, exportDefaultPath, getWindow: () => mainWindow, scamGate: scamGateDep });
  // ---- Microsoft 365 sign-in, only for adding report PDFs to Syncro tickets (ms:*) ----
  // Inert until the client and tenant IDs are saved and someone signs in.
  const msAuth = require('./ms-auth').createMsAuth({ readConfig, updateConfig, openExternal: (u) => shell.openExternal(u), log: tmLog });
  require('./ms-auth').register(ipcMain, msAuth, { log: tmLog });
  // ---- Stored backups on the NAS and Restore files (backup:nav*Stored, backup:navCount, backup:restore*) ----
  // Restore files writes to this PC's drive, so it refuses while a boot repair runs.
  // (NAS delete and the list only touch the NAS, so they carry on.) A restore counts
  // as a job from the moment it is accepted, not only once its PowerShell has started,
  // so a boot repair asked for in between refuses too.
  {
    const st = require('./backup/stored-ipc').register(ipcMain, { getDataDir, settings, tmLog, shell, safe, backupProgress, diskBusy: bootRepairRefusal });
    if (st && typeof st.restoreBusy === 'function') isRestoreBusy = st.restoreBusy;
  }
  // ---- Customer report and its per-ticket job record (jobrec:*, report:snapshot/scanFacts/backupHeld/branding/setTechnician/attachToTicket) ----
  require('./report-ipc').register(ipcMain, { getDataDir, getMachineId, readConfig, updateConfig, readPcbSettings, brandName, exportDefaultPath, dialog, BrowserWindow, app, shell, scanner, runPowerShellScript, tmLog, getWindow: () => mainWindow,
    msAuth, getSyncro: () => settings.getForApi(), lookupTicket: (o) => syncro.lookupTicket(o), syncro, scamGate: scamGateDep });

  // ---- Look up a ticket by its human number (→ id + customer) ----
  ipcMain.handle('syncro:lookup', async (_evt, args) => {
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    return syncro.lookupTicket({ subdomain, token, number: args && args.number });
  });

  // ---- List recent live tickets so the tech can pick one instead of typing ----
  ipcMain.handle('syncro:listTickets', async (_evt, args) => {
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    return syncro.listActiveTickets({ subdomain, token, limit: (args && args.limit) || 50 });
  });

  // ---- Fetch a customer (email + name) for the Emsisoft deploy pre-fill ----
  ipcMain.handle('syncro:getCustomer', async (_evt, args) => {
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    return syncro.getCustomer({ subdomain, token, customerId: args && args.customerId });
  });

  // ---- Post an Issue Scan as a comment on an existing Syncro ticket ----
  ipcMain.handle('syncro:postScan', async (_evt, args) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    // Built from main's own copy of the last scan, never from an object the page sends.
    const result = scanner.getLastResult();
    if (!result) return { ok: false, message: 'There is no scan to send yet. Run an Issue Scan first.' };
    const body = syncro.buildFindingsComment(result, await brandName());
    return syncro.postComment({
      subdomain,
      token,
      ticketId: args && args.ticketId,
      hidden: !(args && args.hidden === false),
      subject: 'TM Toolset Issue Scan',
      body,
    });
  });

  // ---- Post an arbitrary HTML note (from any tab) to the active ticket ----
  ipcMain.handle('syncro:postNote', async (_evt, args) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    return syncro.postComment({
      subdomain,
      token,
      ticketId: args && args.ticketId,
      subject: (args && args.subject) || 'TM Toolset',
      body: (args && args.body) || '',
      hidden: !(args && args.hidden === false),
    });
  });

  ipcMain.handle('syncro:upsertProduct', async (_evt, args) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    return syncro.upsertProduct({
      subdomain,
      token,
      name: args && args.name,
      priceRetail: args && args.priceRetail,
      priceCost: args && args.priceCost,
      description: args && args.description,
    });
  });

  // Add a part to a ticket as a billable line item, keeping the catalogue
  // product in sync (upsert first for a product_id + current price; the line
  // item still goes on even if the token can't manage products).
  // Every argument is checked before any request (quote-check.js): ticket id
  // digits only, at most 30 lines, names 1 to 200 characters, quantity 1 to 99,
  // price and cost 0 to 100,000, taxable true or false. The estimate's customer
  // is read from Syncro's own copy of the ticket, never taken from the page.
  // Both refuse first while a scam job is open on this PC.
  const scamGated = (fn) => async (evt, args) => { const r = await scamGate(); return r || fn(evt, args); };
  ipcMain.handle('syncro:addTicketPart', scamGated(safe(quoteCheck.ticketPartHandler({ settings, syncro }))));
  ipcMain.handle('syncro:createEstimate', scamGated(safe(quoteCheck.estimateHandler({ settings, syncro }))));

  // ---- Install the Syncro RMM agent on this PC for the active ticket's customer ----
  // Nothing here trusts a customer NAME from the renderer. The customer is
  // re-confirmed with Syncro before installing; Syncro's assets for this PC are
  // snapshotted; and afterwards Syncro is asked which customer it actually
  // filed this PC under, ignoring anything that was already there before. Only
  // that answer is shown as "Confirmed". Logs record ids only, never names.
  const NO_LINK_MSG = 'No account-wide Syncro installer link is saved. Paste it from ' + syncroAgent.ACCOUNT_LINK_HELP + '. It is kept on this USB stick only.';
  const OLD_LINK_MSG = 'An old installer link that was tied to one customer has been removed, because it enrolled every PC to that customer. ';
  // The customer's top-level policy folder, which Syncro's installer must be
  // given with the customer id (see syncro-agent.js). No folder, no install.
  const agentFolderFor = async ({ subdomain, token, custId, name, nothing }) => {
    const f = await syncro.agentFolder({ subdomain, token, customerId: custId });
    if (f.ok) return f;
    const why = f.reason === 'auth'
      ? 'Syncro would not list ' + name + '’s policy folders: the API token needs the policy folders permission. In Syncro go to Admin, then API Tokens, open this token, tick the permission to list policy folders, then try again.'
      : f.reason === 'offline'
        ? 'Could not reach Syncro to look up ' + name + '’s policy folder. Check the internet connection, then try again.'
        : f.reason === 'http404'
          ? 'Syncro did not recognise TM Toolset’s request for policy folders (HTTP 404). Tell the developer, as this needs a fix in TM Toolset.'
          : f.reason === 'notFound'
            ? noDot(f.message) + '. Open ' + name + ' in Syncro and check they have one top-level policy folder, then try again.'
            : 'Syncro’s reply about ' + name + '’s policy folders could not be used: ' + noDot(f.message).replace(/^Syncro returned /, 'it returned ') + '. Try again in a moment; if it keeps happening, tell the developer.';
    tmLog('syncro-agent', 'policy folder', 'not found for customer #' + custId, f.reason || '');
    return { ok: false, message: why + ' Syncro’s installer needs it, or it files the PC under the installer link’s default customer. ' + nothing };
  };
  const noDot = (m) => String(m || '').trim().replace(/[.\s]+$/, '');
  const agentSafe = (fn) => async (evt, args) => {
    try { return await fn(evt, args); } catch (e) {
      tmLog('syncro-agent', 'agent handler', 'failed', (e && e.code) || '');
      return { ok: false, verdict: 'failed', message: 'Something went wrong (' + noDot((e && e.message) || e) + '). If an install was running, check this PC’s asset in Syncro before handing it back. Then check the USB stick is plugged in and this PC has free disk space, and try again.' };
    }
  };
  ipcMain.handle('agent:get', agentSafe(async () => {
    const { a } = await loadAgentStore();
    const has = !!pickAgentLink(a);
    return { ok: true, installed: syncroAgent.isInstalled(), hasLink: has, savedCount: has ? 1 : 0, removedOld: a._removed > 0 };
  }));
  ipcMain.handle('agent:forCustomer', agentSafe(async (_evt, args) => {
    const custId = String((args && args.customerId) || '').trim();
    const { a } = await loadAgentStore();
    const url = pickAgentLink(a);
    let host = '';
    try { if (url) host = new URL(url).hostname; } catch { /* ignore */ }
    // Whether a Syncro agent is really here: its Windows service, not just files
    // (leftovers from an earlier install made this look "already present").
    let agentState = 'unknown';
    try { agentState = (await syncroAgent.agentState()).state || 'unknown'; } catch { agentState = 'unknown'; }
    const installed = agentState === 'running' || agentState === 'stopped' || agentState === 'leftovers' || (agentState === 'unknown' && syncroAgent.isInstalled());
    // Old parts but no running agent: is there anything to uninstall in
    // Settings > Apps? (Read-only. 'unknown' keeps the usual advice.)
    let uninstallEntry = null;
    if (agentState === 'leftovers' || agentState === 'stopped') {
      try { uninstallEntry = (await syncroAgent.uninstallEntry()).state || 'unknown'; } catch { uninstallEntry = 'unknown'; }
    }
    return { ok: true, hasLink: !!url, host, customerId: custId, installed, agentState, uninstallEntry, removedOld: a._removed > 0 };
  }));
  // Save the ACCOUNT-WIDE installer link. A per-customer link is refused: it
  // hard-codes one customer and ignores --customerid.
  ipcMain.handle('agent:setLink', agentSafe(async (_evt, args) => {
    const raw = String((args && args.link) || '').trim();
    if (args && args.clearAll) {
      await updateConfig((cfg) => { const a = getAgentStore(cfg); a.links = {}; a.lastUrl = null; cfg.syncroAgent = a; });
      return { ok: true, cleared: true };
    }
    if (!raw) return { ok: false, message: 'Paste the account-wide installer link from ' + syncroAgent.ACCOUNT_LINK_HELP + '.' };
    const link = syncroAgent.parseInstallerLink(raw);
    if (!link.ok) return link;
    if (link.customerId || isPerCustomerLink(link.url)) {
      return {
        ok: false,
        error: 'per_customer_link',
        message: 'That link is for one customer only. It ignores the ticket and enrols every PC to that customer, so it was not saved. Paste the account-wide link from ' + syncroAgent.ACCOUNT_LINK_HELP + '.',
      };
    }
    const removed = await updateConfig((cfg) => {
      const a = getAgentStore(cfg);
      a.links = { generic: link.url };
      a.lastUrl = link.url;
      cfg.syncroAgent = a;
      return a._removed;
    });
    if (removed) tmLog('syncro-agent', 'removed old installer link(s)', removed + ' per-customer or invalid link(s) removed', '');
    return { ok: true, host: new URL(link.url).hostname };
  }));

  // All Syncro assets that could be this PC. Fails (ok:false) unless EVERY
  // query succeeded, so decisions are never made on partial data.
  async function agentAssetSearch({ subdomain, token, ident }) {
    const queries = [];
    if (syncroAgent.meaningfulSerial(ident.serial)) queries.push(ident.serial);
    else for (const h of ident.hostnames) queries.push(h);
    if (!queries.length) return { ok: false, message: 'this PC has no usable serial number or name to look it up by' };
    const seen = new Map();
    for (const q of queries) {
      const r = await syncro.searchAssets({ subdomain, token, query: q });
      if (!r.ok) return r;
      for (const x of r.assets) seen.set(String(x.id), x);
    }
    return { ok: true, assets: [...seen.values()] };
  }

  // After the install: ask Syncro, comparing with the snapshot. Waits up to
  // ~3.5 minutes for the PC to appear, then keeps watching 30 seconds more
  // (4 matching rounds in a row) so a second, wrong-customer asset cannot slip
  // in behind a matching one.
  // Progress goes out as { phase: 'check', message, deadline, totalMs } so the
  // window can show a countdown. The deadline is re-worked every round from the
  // rounds still to go, so slow Syncro replies push it back rather than leave
  // the countdown at zero.
  const AGENT_CHECK_ROUNDS = 24, AGENT_CHECK_GAP_MS = 10000;
  async function confirmAgentCustomer({ subdomain, token, ident, before, custId, onProgress, waitMessage }) {
    let lastErr = '', confirmed = null, settleRounds = 0, everSeen = false;
    const totalMs = AGENT_CHECK_ROUNDS * AGENT_CHECK_GAP_MS;
    const tell = (message, roundsLeft, withTotal) => {
      if (onProgress) onProgress({ phase: 'check', message, deadline: Date.now() + Math.max(0, roundsLeft) * AGENT_CHECK_GAP_MS, totalMs: withTotal ? totalMs : 0 });
    };
    const waitMsg = waitMessage || 'Waiting for this PC to show up in Syncro so TM Toolset can confirm the customer.';
    tell(waitMsg, AGENT_CHECK_ROUNDS, true);
    for (let i = 0; i < AGENT_CHECK_ROUNDS; i++) {
      const r = await agentAssetSearch({ subdomain, token, ident });
      if (!r.ok) {
        if (r.authError) return { status: 'unknown', reason: noDot(r.message) };
        lastErr = noDot(r.message);
      } else {
        lastErr = '';
        const pick = syncroAgent.pickAsset({ before, after: r.assets, serial: ident.serial, hostnames: ident.hostnames, expectedCustomerId: custId });
        if (pick.status === 'mismatch') return pick;
        if (pick.status === 'confirmed') {
          everSeen = true;
          confirmed = pick;
          if (++settleRounds >= 4) return confirmed;
          tell('Found this PC in Syncro under the customer on the ticket. Double-checking for 30 seconds that nothing else turns up.', Math.min(AGENT_CHECK_ROUNDS - i, 4 - settleRounds), false);
        } else if (confirmed) {
          // It matched before and now nothing matches: not a stable answer.
          confirmed = null; settleRounds = 0;
        }
      }
      if (!confirmed) tell(waitMsg, AGENT_CHECK_ROUNDS - i, true);
      await new Promise((res) => setTimeout(res, AGENT_CHECK_GAP_MS));
    }
    if (everSeen) return { status: 'unknown', reason: 'this PC appeared in Syncro, but the result did not stay the same long enough to confirm' };
    return { status: 'unknown', reason: lastErr ? ('Syncro could not be searched: ' + lastErr) : 'no new asset for this PC has appeared in Syncro yet' };
  }

  ipcMain.handle('agent:install', agentSafe(async (_evt, args) => {
    // Enrolling the PC in Syncro is a Syncro write too: refused while a scam job is open on this PC.
    const scamRefused = await scamGate(); if (scamRefused) return Object.assign({ verdict: 'refused' }, scamRefused);
    const custId = String((args && args.customerId) || '').trim();
    const ticketNo = String((args && args.ticketNumber) || '').trim().replace(/^#/, '');
    const fail = (message, extra) => Object.assign({ ok: false, verdict: 'refused', message }, extra || {});
    if (!/^\d{1,12}$/.test(custId) || !/^\d{1,12}$/.test(ticketNo)) return fail('Pick a ticket first so the agent enrols the right customer. Nothing was installed.');
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return fail('Set up the Syncro connection in Settings first. The installer checks the customer with Syncro before and after installing, so it will not run without it. Nothing was installed.');

    // 1. Re-confirm, with Syncro, that this ticket belongs to this customer.
    const t = await syncro.lookupTicket({ subdomain, token, number: ticketNo });
    if (!t.ok) return fail('Could not confirm ticket #' + ticketNo + ' with Syncro (' + noDot(t.message) + '). Nothing was installed. Check the internet connection and the Syncro settings, then try again.');
    if (String(t.ticket.customerId) !== custId) return fail('In Syncro, ticket #' + ticketNo + ' now belongs to a different customer from the one shown here. Nothing was installed. Pick the ticket again and retry.');
    // 2. The customer's names as Syncro holds them — the only names we compare against.
    const c = await syncro.getCustomer({ subdomain, token, customerId: custId });
    const expectedName = c.ok && c.customer ? String(c.customer.name || '').trim() : '';
    const expectedNames = c.ok && c.customer && Array.isArray(c.customer.names) && c.customer.names.length ? c.customer.names : (expectedName ? [expectedName] : []);
    if (!expectedName) return fail('Could not confirm the customer with Syncro (' + (c.ok ? 'no name on record' : noDot(c.message)) + '). Nothing was installed. Check the Syncro settings, then try again.');
    // 3. The account-wide link only.
    const { a } = await loadAgentStore();
    const url = pickAgentLink(a);
    if (!url) return fail((a._removed ? OLD_LINK_MSG : '') + NO_LINK_MSG + ' Nothing was installed.', { needsLink: true });
    // 3b. The customer's own policy folder.
    const folder = await agentFolderFor({ subdomain, token, custId, name: expectedName, nothing: 'Nothing was installed.' });
    if (!folder.ok) return fail(folder.message);
    // 4. Snapshot what Syncro already holds for this PC. Without it the result
    //    afterwards could not be trusted, so no snapshot means no install.
    const ident = await syncroAgent.thisPcIdentity();
    const snap = await agentAssetSearch({ subdomain, token, ident });
    if (!snap.ok) return fail('Could not check Syncro’s existing assets for this PC (' + noDot(snap.message) + '), so the result could not be confirmed afterwards. Nothing was installed. Check the Syncro token has the Assets permission and the internet connection, then try again.');
    const before = syncroAgent.snapshotAssets(snap.assets, ident);

    // Structured progress: { phase, message, deadline?, totalMs? }. 'install'
    // covers download, signature check and the installer (the window cannot be
    // closed then); 'check' is the Syncro after-check (it can).
    const sendProgress = (p) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:progress', p); };
    const onProgress = (msg) => sendProgress(msg && typeof msg === 'object' ? msg : { phase: 'install', message: String(msg || '') });
    const destDir = path.join(app.getPath('temp'), 'tm-syncro-agent');
    const run = await syncroAgent.installForCustomer({ url, customerId: custId, folderId: folder.folderId, expectedNames, destDir, onProgress });
    const base = { ticketNumber: ticketNo, customerId: custId, expectedName };

    if (!run.ok && run.verdict === 'refused' && run.bakedCustomer && run.bakedCustomer.id) {
      // Name the customer the download was built for only as Syncro holds it.
      const bc = await syncro.getCustomer({ subdomain, token, customerId: run.bakedCustomer.id });
      if (bc.ok && bc.customer && bc.customer.name) run.message = run.message.replace('(customer #' + run.bakedCustomer.id + ')', '(' + bc.customer.name + ', customer #' + run.bakedCustomer.id + ' in Syncro)');
    }
    // What Syncro's installer last printed, for the technician's window only.
    // Never logged (it can name the customer); the page leaves it out while
    // PC Builder's Customer view is showing.
    const said = [syncroAgent.installerSaid(run.installerOutput), run.logSaid ? 'Syncro’s log: ' + run.logSaid : ''].filter(Boolean).join(' / ');
    const saidField = said ? { installerSaid: said } : {};
    const pcName = (ident.hostnames && ident.hostnames[0]) || '';
    const findBy = [pcName ? 'name ' + pcName : '', syncroAgent.meaningfulSerial(ident.serial) ? 'serial number ' + String(ident.serial).trim() : ''].filter(Boolean).join(', ');
    const exitText = run.exitCode == null ? 'no exit code' : 'exit code ' + run.exitCode;

    // 4b. Syncro's installer failed, or finished without a running agent: say so
    //     now rather than wait minutes for a PC that cannot appear. One quick
    //     look at Syncro first (no waiting): if this PC has turned up anyway, the
    //     full after-check below decides, exactly as before. An installer error
    //     with an agent running (or a state that could not be read) always gets
    //     the full after-check: that agent can still report this PC to Syncro.
    let failedButSeen = false, failedButRunning = false;
    // An installer error while a Syncro agent is (or may be) running on this PC:
    // that agent can still report this PC to Syncro, possibly under another
    // customer, and Syncro lists a new asset only a few minutes after install.
    // One quick look is not enough then, so the full after-check runs.
    if (run.installerFailed === 'exit' && (run.agentState === 'running' || !run.agentState || run.agentState === 'unknown')) failedButRunning = true;
    if (run.installerFailed && !failedButRunning) {
      const look = await agentAssetSearch({ subdomain, token, ident });
      const pick = look.ok ? syncroAgent.pickAsset({ before, after: look.assets, serial: ident.serial, hostnames: ident.hostnames, expectedCustomerId: custId }) : null;
      if (pick && (pick.status === 'mismatch' || pick.status === 'confirmed')) {
        failedButSeen = true;
      } else {
        const st = run.agentState || 'unknown';
        const others = (pick && pick.others) || [];
        tmLog('syncro-agent', 'install agent', 'FAILED (ticket customer #' + custId + '): ' + (run.installerFailed === 'exit' ? 'installer ' + exitText : 'agent not running after the installer finished'),
          'agent service: ' + st + (others.length ? '; older asset(s) for this PC under other customers: ' + others.map((x) => '#' + x.id).join(', ') : '') + (look.ok ? '' : '; Syncro not searched'));
        let msg = run.installerFailed === 'exit'
          ? 'Syncro’s installer stopped with an error (' + exitText + '). Nothing is confirmed in Syncro.'
          : 'Syncro’s installer finished, but the Syncro agent is not running on this PC, so it cannot appear in Syncro. Nothing is confirmed in Syncro.';
        const removeOld = 'remove the old agent (Settings > Apps > Syncro; it may ask for the uninstall code shown in the asset’s policy in Syncro, and if it will not uninstall, use the removal tool on Syncro’s “Uninstall Syncro Agents” help page), restart the PC, then install again';
        if (st === 'running') {
          msg += ' A Syncro agent is running on this PC (it may be one from an earlier install). Before handing the PC back, open Assets & RMM in Syncro, find this PC' + (findBy ? ' (' + findBy + ')' : '') + ' and check its customer is ' + expectedName + ', the customer on ticket #' + ticketNo + '. If it is under anyone else, ' + removeOld + '.';
        } else if (st === 'stopped') {
          msg += ' The Syncro service is on this PC but it is not running. Restart the PC and try again. If it fails again, ' + removeOld + '.';
        } else if (st === 'leftovers') {
          // Nothing in Settings > Apps to uninstall: do not send them looking for it.
          let entry = 'unknown';
          try { entry = (await syncroAgent.uninstallEntry()).state || 'unknown'; } catch { entry = 'unknown'; }
          if (entry === 'none') msg += ' Files from an earlier Syncro agent install (possibly an earlier attempt on this PC) are here, which can make Syncro’s installer skip the install, but there is nothing to uninstall in Settings > Apps. Restart the PC and try again. If it fails again, use Download installer and run it yourself, or use the removal tool on Syncro’s “Uninstall Syncro Agents” help page, restart the PC, then install again.';
          else msg += ' Parts of an earlier Syncro agent install are on this PC, which can make Syncro’s installer skip the install. To fix it, ' + removeOld + '.';
        } else if (st === 'none') {
          msg += ' No Syncro service was set up. Check the internet connection (the installer downloads more files from Syncro while it runs) and that antivirus or a firewall is not blocking Syncro, then try again. On a PC without .NET 4.6.2 or later, restart it first.';
        } else {
          msg += ' TM Toolset could not check the Syncro service on this PC. Check the internet connection and that antivirus is not blocking Syncro, then try again.';
        }
        if (others.length) msg += ' Syncro also still holds this PC under another customer (' + others.map((x) => 'asset #' + x.id).join(', ') + '): check it in Syncro before handing the PC back.';
        if (!look.ok) msg += ' Syncro could not be searched just now, so check this PC’s asset in Syncro before handing it back.';
        else msg += ' If this PC does turn up in Syncro later, check which customer it is under before handing it back.';
        return Object.assign({}, base, saidField, { ok: false, verdict: 'failed', exitCode: run.exitCode == null ? null : run.exitCode, agentState: st, message: msg });
      }
    }

    if (!run.ok && run.verdict !== 'stopped' && !failedButSeen && !failedButRunning) {
      tmLog('syncro-agent', 'install agent', 'not installed (ticket customer #' + custId + ')', run.verdict === 'refused' ? 'refused by a safety check' : '');
      return Object.assign({}, base, run, { ok: false, verdict: run.verdict || 'failed' });
    }

    // 5. Ask Syncro which customer it actually filed this PC under.
    const waitMessage = run.verdict === 'stopped'
      ? 'The installer was stopped. Checking whether Syncro filed this PC under any customer anyway.'
      : failedButSeen
        ? 'Syncro’s installer reported a problem, but this PC has shown up in Syncro. Checking which customer Syncro filed it under.'
        : failedButRunning
          ? 'Syncro’s installer stopped with an error (' + exitText + '), but ' + (run.agentState === 'running' ? 'a Syncro agent is running on this PC' : 'TM Toolset could not check whether a Syncro agent is running on this PC') + ', so it may still report this PC to Syncro. Waiting for this PC to show up in Syncro so TM Toolset can confirm the customer.'
        : (run.installedLocally ? 'The agent is installed. ' : 'The installer has finished. ') + 'Waiting for this PC to show up in Syncro so TM Toolset can confirm the customer.';
    const failNote = (failedButSeen || failedButRunning) ? (run.installerFailed === 'exit' ? 'Syncro’s installer stopped with an error (' + exitText + '). ' : 'The Syncro agent was not running on this PC when TM Toolset checked. ') : '';
    const v = await confirmAgentCustomer({ subdomain, token, ident, before, custId, onProgress, waitMessage });
    let otherName = '';
    if (v.status === 'mismatch') {
      otherName = v.asset.customerName;
      if (!otherName && v.asset.customerId) { const oc = await syncro.getCustomer({ subdomain, token, customerId: v.asset.customerId }); if (oc.ok && oc.customer) otherName = oc.customer.name; }
      otherName = otherName || (v.asset.customerId ? 'customer #' + v.asset.customerId : 'no customer (or one TM Toolset could not read)');
    }

    if (run.verdict === 'stopped') {
      tmLog('syncro-agent', 'install agent', 'STOPPED: installer named a different or unreadable customer (ticket customer #' + custId + ')', 'after-check: ' + v.status + (v.asset ? ' asset #' + v.asset.id : ''));
      const said = run.reportedName ? 'said it was for “' + run.reportedName + '”' : 'printed a customer name that could not be read';
      let msg = 'Stopped. Syncro’s installer ' + said + ', but ticket #' + ticketNo + ' is for ' + expectedName + ', so TM Toolset closed the installer.';
      if (v.status === 'mismatch') msg += ' Syncro has already filed this PC (asset #' + v.asset.id + ') under ' + otherName + ': open that asset in Syncro and move it to the right customer or delete it.';
      else if (v.status === 'confirmed') msg += ' Syncro shows this PC (asset #' + v.asset.id + ') under ' + (v.asset.customerName || expectedName) + ' anyway; check it and its policy in Syncro.';
      else msg += ' Check Syncro in case an asset was still created.';
      if (run.installedLocally) msg += ' The Syncro agent is on this PC: uninstall it before handing the PC back.';
      msg += ' Then check the installer link in Settings.';
      return Object.assign({}, base, { ok: false, verdict: v.status === 'mismatch' ? 'mismatch' : 'stopped', reportedName: run.reportedName, assetId: v.asset && v.asset.id, message: msg });
    }

    if (v.status === 'confirmed' && v.others && v.others.length) {
      const list = v.others.map((x) => 'asset #' + x.id + ' under ' + (x.customerName || (x.customerId ? 'customer #' + x.customerId : 'no customer'))).join('; ');
      tmLog('syncro-agent', 'install agent', 'UNCONFIRMED: new asset #' + v.asset.id + ' under customer #' + custId + ', but older asset(s) for this PC under other customers: ' + v.others.map((x) => '#' + x.id + '/cust #' + x.customerId).join(', '), '');
      return Object.assign({}, base, {
        ok: false, verdict: 'unconfirmed', assetId: v.asset.id, otherCustomerAssets: v.others.length,
        message: 'Syncro filed this PC as asset #' + v.asset.id + ' under ' + (v.asset.customerName || expectedName) + ', the customer on ticket #' + ticketNo + ', but Syncro also still holds this PC under another customer (' + list + '). Delete or move the old asset in Syncro so this PC is only under one customer, then check its policy.',
      });
    }
    if (v.status === 'confirmed') {
      const asset = v.asset;
      const name = asset.customerName || expectedName;
      tmLog('syncro-agent', 'install agent', 'CONFIRMED in Syncro: asset #' + asset.id + ' is under customer #' + custId, '');
      return Object.assign({}, base, {
        ok: true, verdict: 'confirmed', assetId: asset.id, syncroCustomerName: name,
        message: 'Confirmed in Syncro: this PC (asset #' + asset.id + ') is filed under ' + name + ', the customer on ticket #' + ticketNo + '. Check its policy in Syncro if you need remote access straight away.' +
          (failNote ? ' ' + failNote + 'Check the Syncro agent is running on this PC.' : ''),
      });
    }
    if (v.status === 'mismatch') {
      const ids = v.assets.map((x) => 'asset #' + x.id).join(', ');
      const dflt = syncroAgent.linkDefaultCustomer(url);
      const dfltNote = dflt && String(dflt.customerId) === String(v.asset.customerId) ? ' That is the installer link’s default customer, so Syncro’s installer did not take the customer TM Toolset gave it.' : '';
      tmLog('syncro-agent', 'install agent', 'MISMATCH in Syncro: ' + ids + ' (asset #' + v.asset.id + ' under customer #' + v.asset.customerId + '), ticket customer #' + custId, '');
      return Object.assign({}, base, {
        ok: false, verdict: 'mismatch', assetId: v.asset.id, syncroCustomerId: v.asset.customerId, syncroCustomerName: otherName,
        message: 'Wrong customer. Syncro filed this PC (asset #' + v.asset.id + ') under ' + otherName + ', not ' + expectedName + ' from ticket #' + ticketNo + '.' + dfltNote + ' Do not hand this PC back yet. In Syncro, tick asset #' + v.asset.id + ' in Assets & RMM, choose Bulk Actions, then Change Customer…, pick ' + expectedName + ' and their policy folder, and save.',
      });
    }
    tmLog('syncro-agent', 'install agent', 'UNCONFIRMED (ticket customer #' + custId + ')', run.timedOut ? 'installer timed out' : ((failedButSeen || failedButRunning) ? 'installer ' + (run.installerFailed === 'exit' ? exitText : 'agent not running') : ''));
    // How to find this PC's asset in Syncro: by its name (findBy, above), and by
    // its serial when the BIOS has a real one.
    return Object.assign({}, base, saidField, {
      ok: false, verdict: 'unconfirmed', installedLocally: !!run.installedLocally,
      message: (run.timedOut ? 'The installer took more than 8 minutes and was closed. ' : '') + failNote +
        (run.installedLocally
          ? 'The Syncro agent is installed on this PC, but '
          : run.agentState === 'unknown' && !run.timedOut && !failedButSeen
            ? 'The installer ran, but TM Toolset could not check whether the Syncro service is running, and '
            : 'The installer ran, but the Syncro service has not started yet (on a PC without .NET 4.6.2 or later it needs a reboot to finish), and ') +
        'TM Toolset could not confirm which customer Syncro filed this PC under (' + v.reason + '). Nothing is confirmed. ' +
        'Check the asset in Syncro before handing the PC back: open Assets & RMM, find this PC' + (findBy ? ' (' + findBy + ')' : '') +
        ' and check its customer is ' + expectedName + ', the customer on ticket #' + ticketNo + ', then check its policy. ' +
        'If it is not listed, look under Pending Approval in Assets & RMM: Syncro holds new PCs there when asset approval is turned on.',
    });
  }));

  // ---- Download the installer for the technician to run themselves ----
  // The same checks as Install agent up to and including the download: the
  // ticket's customer is re-confirmed with Syncro, only the account-wide link is
  // used, and prepare() refuses per-customer downloads, checks it is a Windows
  // program and that it is validly signed by Syncro (Servably). Then it is saved
  // to Downloads > TM Toolset - Syncro agent with a .cmd that runs it for this
  // customer id, and File Explorer opens with the .cmd selected. Nothing is run.
  // The link, the full folder path and customer names are never logged or put
  // in the files; the page gets names of files and folders only.
  let agentDownloading = false;
  ipcMain.handle('agent:download', agentSafe(async (_evt, args) => {
    const custId = String((args && args.customerId) || '').trim();
    const ticketNo = String((args && args.ticketNumber) || '').trim().replace(/^#/, '');
    const fail = (message, extra) => Object.assign({ ok: false, verdict: 'refused', message }, extra || {});
    if (!/^\d{1,12}$/.test(custId) || !/^\d{1,12}$/.test(ticketNo)) return fail('Pick a ticket first so the installer is for the right customer. Nothing was saved.');
    if (agentDownloading) return fail('The installer is already being downloaded. Wait for it to finish.');
    // Set before the first await, so two clicks cannot both get past the check.
    agentDownloading = true;
    try {
      const { subdomain, token } = await settings.getForApi();
      if (!subdomain || !token) return fail('Set up the Syncro connection in Settings first. TM Toolset checks the customer with Syncro before saving the installer. Nothing was saved.');
      // 1. Re-confirm, with Syncro, that this ticket belongs to this customer.
      const t = await syncro.lookupTicket({ subdomain, token, number: ticketNo });
      if (!t.ok) return fail('Could not confirm ticket #' + ticketNo + ' with Syncro (' + noDot(t.message) + '). Nothing was saved. Check the internet connection and the Syncro settings, then try again.');
      if (String(t.ticket.customerId) !== custId) return fail('In Syncro, ticket #' + ticketNo + ' now belongs to a different customer from the one shown here. Nothing was saved. Pick the ticket again and retry.');
      // 2. The customer's name as Syncro holds it, for the technician's window only.
      const c = await syncro.getCustomer({ subdomain, token, customerId: custId });
      const expectedName = c.ok && c.customer ? String(c.customer.name || '').trim() : '';
      if (!expectedName) return fail('Could not confirm the customer with Syncro (' + (c.ok ? 'no name on record' : noDot(c.message)) + '). Nothing was saved. Check the Syncro settings, then try again.');
      // 3. The account-wide link only.
      const { a } = await loadAgentStore();
      const url = pickAgentLink(a);
      if (!url) return fail((a._removed ? OLD_LINK_MSG : '') + NO_LINK_MSG + ' Nothing was saved.', { needsLink: true });
      const folder = await agentFolderFor({ subdomain, token, custId, name: expectedName, nothing: 'Nothing was saved.' });
      if (!folder.ok) return fail(folder.message);
      // 4. Download and check it (prepare refuses a per-customer link or download).
      const sendProgress = (p) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:progress', p); };
      const onProgress = (msg) => sendProgress({ phase: 'download', message: String((msg && msg.message) || msg || '') });
      const destDir = path.join(app.getPath('temp'), 'tm-syncro-agent');
      const prep = await syncroAgent.prepare({ url, destDir, onProgress, customerId: custId });
      const saved = (m) => String(m || '').replace(/https?:\/\/\S+/gi, 'the installer link')
        .replace(/It was not saved and nothing was installed/g, 'It was not saved').replace(/ and nothing was installed/g, ' and nothing was saved').replace(/Nothing was installed\./g, 'Nothing was saved.').replace(/nothing was installed/g, 'nothing was saved');
      if (!prep.ok) {
        if (prep.bakedCustomer && prep.bakedCustomer.id) {
          const bc = await syncro.getCustomer({ subdomain, token, customerId: prep.bakedCustomer.id });
          if (bc.ok && bc.customer && bc.customer.name) prep.message = String(prep.message || '').replace('(customer #' + prep.bakedCustomer.id + ')', '(' + bc.customer.name + ', customer #' + prep.bakedCustomer.id + ' in Syncro)');
        }
        tmLog('syncro-agent', 'download installer', 'not saved (ticket customer #' + custId + ')', prep.verdict === 'refused' ? 'refused by a safety check' : '');
        return Object.assign({ ok: false, verdict: prep.verdict || 'failed', message: saved(prep.message) || 'The installer could not be downloaded. Nothing was saved.' }, prep.needsLink ? { needsLink: true } : {});
      }
      // 5. Save it where the technician can find it, then show it in File Explorer.
      const downloadsDir = app.getPath('downloads');
      let out;
      try {
        out = syncroAgentSave.saveForTechnician({ prep, downloadsDir, customerId: custId, folderId: folder.folderId, ticketNumber: ticketNo });
      } catch (e) {
        tmLog('syncro-agent', 'download installer', 'not saved (ticket customer #' + custId + ')', (e && e.code) || '');
        const why = e && e.code === 'CHANGED' ? noDot(e.message) : 'it could not be written to the Downloads folder (' + ((e && e.code) || 'unknown error') + ')';
        return { ok: false, verdict: 'failed', message: 'The installer was checked, but ' + why + '. Nothing was saved. If an older copy is open or running, close it, check there is free disk space, then try again.' };
      }
      try { shell.showItemInFolder(out.cmdPath); } catch { /* the message still says where it is */ }
      tmLog('syncro-agent', 'download installer', 'saved for ticket customer #' + custId, '');
      return { ok: true, data: { folder: 'Downloads > ' + out.folderName, cmdName: out.cmdName, exeName: out.exeName, ticketNumber: ticketNo, customerId: custId, expectedName } };
    } finally {
      agentDownloading = false;
    }
  }));

  // ---- Repairs (DISM/SFC/chkdsk/WU/network/DNS/temp) with live output ----
  ipcMain.handle('repairs:run', async (_evt, args) => {
    const action = String((args && args.action) || '');
    if (!REPAIR_ACTIONS.includes(action)) return { ok: false, error: 'That repair is not recognised, so nothing was run.' };
    const onProgress = (msg) => {
      if (action === 'sfc') msg = unspaceWide(msg);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('repairs:progress', { action, msg });
    };
    try {
      const data = await runPowerShellScript({
        scriptPath: path.join(__dirname, 'repairs', 'repairs.ps1'),
        scriptArgs: ['-Action', action],
        onProgress,
        timeoutMs: 2400000, // up to 40 min (DISM can be slow)
      });
      tmLog('repairs', action, (data && data.ok) ? 'ok' : ('exit ' + (data && data.exitCode)), (data && data.error) || '');
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });

  // ---- Asset types + create a customer asset from this machine ----
  ipcMain.handle('syncro:assetTypes', async () => {
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    return syncro.listAssetTypes({ subdomain, token });
  });

  // Before creating, ask Syncro whether an asset with this serial number is
  // already there, so one PC does not end up as two assets (or under two
  // customers). The page can only carry on by sending force: true, which it
  // does after the technician has read the message and chosen to.
  ipcMain.handle('syncro:createAsset', async (_evt, args) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const { subdomain, token } = await settings.getForApi();
    if (!subdomain || !token) return { ok: false, message: 'Configure Syncro in the Settings tab first.' };
    const serial = String((args && args.serial) || '').trim();
    const cid = syncro.cleanId(args && args.customerId);
    if (!(args && args.force === true) && cid && syncroAgent.meaningfulSerial(serial)) {
      let found = null;
      try { found = await syncro.searchAssets({ subdomain, token, query: serial }); } catch { found = null; }
      if (!found || !found.ok) {
        return { ok: false, checkFailed: true, canForce: true, message: 'Syncro could not be checked for an asset that already has this serial number' + (found && found.message ? ' (' + found.message + ')' : '') + '. Creating it now could make a duplicate.' };
      }
      const same = (found.assets || []).filter((a) => String(a.serial || '').trim().toLowerCase() === serial.toLowerCase());
      const mine = same.find((a) => String(a.customerId) === cid);
      if (mine) return { ok: false, exists: true, canForce: true, assetId: mine.id, message: 'This serial number is already in Syncro as asset #' + mine.id + ' for this customer.' };
      // The id only: another customer's name is never sent to the page.
      if (same.length) return { ok: false, otherCustomer: true, canForce: true, assetId: same[0].id, message: 'Syncro already has this serial number under a different customer (asset #' + same[0].id + '). Check it in Syncro before creating another.' };
    }
    return syncro.createAsset({
      subdomain,
      token,
      customerId: args && args.customerId,
      name: args && args.name,
      assetTypeId: args && args.assetTypeId,
      serial: args && args.serial,
      properties: (args && args.properties) || {},
    });
  });
}

// Run elevated by default: if we're not admin, relaunch via UAC BEFORE taking the
// single-instance lock (so the elevated copy can take it cleanly). If the user
// cancels UAC we fall through and run non-elevated — the in-app banner still
// offers a manual retry, so nothing is lost. Wrapped so any failure here can
// never stop the app from starting.
// A rescue system (WinPE, such as Medicat's "Mini Windows 10") has no graphics
// driver stack for Chromium, so draw without the GPU there. It already runs
// everything as SYSTEM, so the elevation relaunch below is skipped too: that
// relaunch would otherwise look for powershell.exe, and in a rescue system C: is
// usually the customer's own Windows.
const IS_WINPE = (() => { try { return require('./bootrepair/rules').isWinPE(process.platform, process.env, fs.existsSync); } catch { return false; } })();
if (IS_WINPE) { try { app.disableHardwareAcceleration(); } catch { /* best effort */ } }

let _elevating = false;
try {
  if (process.platform === 'win32' && !IS_WINPE && !process.argv.includes('--tm-elevated') && !isElevated()) {
    _elevating = relaunchElevatedSync();
  }
} catch { _elevating = false; }

// Single-instance: focus the existing window instead of opening a second one.
if (_elevating) {
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    // Log housekeeping first, then mark where this run starts so the Activity
    // Log can show (and send) only what was done since the app was opened.
    pruneActivityLog();
    try { tmLog('app', 'session start', 'ok', 'pc ' + String(getMachineId()).slice(0, 5)); } catch { /* ignore */ }
    pruneCorruptConfigs();
    // Data on this stick: age out old job and customer data once the window is on screen (never throws).
    try { require('./stickdata-ipc').pruneAfterShow(() => mainWindow); } catch { /* never block start-up */ }
    // Give Windows a stable identity so the taskbar shows our icon/title and
    // groups windows under "TM Toolset" rather than the generic Electron id.
    try { app.setAppUserModelId('com.technicalmerit.tmtoolset'); } catch { /* ignore */ }
    registerIpc();
    createWindow();
    // Stick name and icon: run from a USB stick, add an autorun.inf so File Explorer
    // shows it as "TM Toolset" (label and icon only). Once the window is on screen, never throws.
    try { require('./stick-autorun').afterShow(() => mainWindow, { log: tmLog, isPackaged: app.isPackaged }); } catch { /* never block start-up */ }
    // Boot repair's console fallback: put TM-BootFix.cmd next to TM Toolset.exe when it
    // is missing or is an older copy of our own launcher (never anything else). Never throws.
    if (process.platform === 'win32' && app.isPackaged) setTimeout(() => { try { placeBootFixLauncher().catch(() => {}); } catch { /* never block start-up */ } }, 3000);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
    maybeAutoUpdatePacks();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Never leave the live GPU monitor's PowerShell running after the app exits.
  app.on('before-quit', () => {
    try { gpu.stopGpuLive(); } catch { /* ignore */ }
    try { lowSpec.shutdown(); } catch { /* ignore */ }
    try { pcMonitor.shutdown(); } catch { /* ignore */ }
    try { require('./thermal/load').stopAll('closed'); } catch { /* ignore */ }
  });
}
