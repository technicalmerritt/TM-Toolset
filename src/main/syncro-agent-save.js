'use strict';

// "Download installer" in the Install agent dialog. Saves Syncro's verified
// ACCOUNT-WIDE installer plus a small .cmd that runs it for the ticket's
// customer, so the technician can run it from File Explorer themselves.
//
// The account-wide installer run with no arguments enrols the link's DEFAULT
// customer (whoever Syncro baked into it), so it must never be the obvious
// thing to double-click. It goes in a subfolder whose name says not to open
// it, and the .cmd beside it passes `--customerid <id> --folderid <folder>
// --console`, exactly as Install agent does. Neither file is ever named after
// a customer: the .cmd is named after the ticket number. It holds only fixed
// text plus the numeric ticket number, customer id and folder id (checked as
// digits before anything is written), so nothing from Syncro or the page can
// inject commands into it. Customer names never go into these files.

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const FOLDER_NAME = 'TM Toolset - Syncro agent';
const SUB_NAME = 'Do not open - used by the .cmd';
const EXE_NAME = 'syncro-installer.exe';
// Install scripts this module has ever written (old and new names), so an
// older one is never left beside the current one.
const CMD_RE = /^Install Syncro agent (?:for customer|- ticket) \d{1,12}\.cmd$/;
// The installer as earlier versions saved it, loose in the folder where a
// double-click would enrol the link's default customer.
const OLD_EXES = ['SyncroSetup-account.exe'];

function isId(v) { return /^\d{1,12}$/.test(String(v == null ? '' : v)); }
function cmdName(ticketNumber) { return 'Install Syncro agent - ticket ' + ticketNumber + '.cmd'; }

// The .cmd, as ASCII with CRLF line ends. Elevation: it is not documented
// whether Syncro's installer asks for administrator rights itself, so the
// script checks first (fltmc only works elevated, and does not need the Server
// service the way `net session` does) and says what to do rather than trying
// to elevate itself.
function installCmd({ customerId, folderId, ticketNumber }) {
  if (!isId(customerId) || !isId(folderId) || !isId(ticketNumber)) throw new Error('The ticket number, customer id or policy folder id is not a number');
  const lines = [
    '@echo off',
    'REM TM Toolset: runs the Syncro account-wide installer for one Syncro customer id.',
    'cd /d "%~dp0"',
    'fltmc >nul 2>&1',
    'if errorlevel 1 (',
    '  echo This needs administrator rights.',
    '  echo Right-click this file and choose Run as administrator.',
    '  pause',
    '  exit /b 1',
    ')',
    'echo Syncro agent installer for ticket ' + ticketNumber + ', Syncro customer id ' + customerId + '.',
    'echo Check the customer name the installer shows. If it names anyone else, close this window.',
    '"' + SUB_NAME + '\\' + EXE_NAME + '" --customerid ' + customerId + ' --folderid ' + folderId + ' --console',
    'set "RC=%errorlevel%"',
    'echo.',
    'if "%RC%"=="0" (echo Syncro\'s installer finished without an error. Check Syncro shows this PC under the right customer.) else (echo Syncro\'s installer stopped with exit code %RC%. Nothing is confirmed in Syncro.)',
    'pause',
  ];
  const text = lines.join('\r\n') + '\r\n';
  if (!/^[\x20-\x7e\r\n]*$/.test(text)) throw new Error('The install script would not be plain text');
  return text;
}

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function tmpName(dir, base) { return path.join(dir, '.' + base + '.' + crypto.randomBytes(6).toString('hex') + '.tmp'); }
function rmQuiet(p) { try { fs.rmSync(p, { force: true }); } catch { /* ignore */ } }

// Replace `dest` with a new file, one at a time: write a temp file in the same
// folder, then rename it over the old one.
function replaceWith(dest, write) {
  const tmp = tmpName(path.dirname(dest), path.basename(dest));
  try {
    write(tmp);
    fs.renameSync(tmp, dest);
  } catch (e) {
    rmQuiet(tmp);
    throw e;
  }
}

// Copy the checked installer (prep from syncroAgent.prepare) and write the .cmd
// into <downloadsDir>/TM Toolset - Syncro agent. The installer's private temp
// folder is always removed afterwards. Returns names only (never full paths for
// the page): { cmdPath, cmdName, exeName, folderName }.
// The app runs as administrator: never follow a link or junction someone put
// in place of one of our folders into somewhere else on the PC.
function plainFolder(folder, label) {
  let st = null;
  try { st = fs.lstatSync(folder); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
  if (st && (st.isSymbolicLink() || !st.isDirectory())) {
    const err = new Error('the folder ' + label + ' in Downloads is a link or a file, not a normal folder. Delete or rename it');
    err.code = 'CHANGED';
    throw err;
  }
  fs.mkdirSync(folder, { recursive: true });
}

function saveForTechnician({ prep, downloadsDir, customerId, folderId, ticketNumber }) {
  let createdSub = null;
  try {
    if (!prep || !prep.path || !prep.hash) throw new Error('There is no checked installer to save');
    const text = installCmd({ customerId, folderId, ticketNumber });
    const folder = path.join(downloadsDir, FOLDER_NAME);
    plainFolder(folder, FOLDER_NAME);
    const sub = path.join(folder, SUB_NAME);
    plainFolder(sub, FOLDER_NAME + ' > ' + SUB_NAME);
    // An installer saved loose by an earlier version would enrol the link's
    // default customer on a double-click: remove it (plain files only).
    for (const old of OLD_EXES) {
      const f = path.join(folder, old);
      try { if (fs.lstatSync(f).isFile()) rmQuiet(f); } catch { /* not there */ }
    }
    const name = cmdName(ticketNumber);
    // Only one install script at a time: an older one for a different customer
    // sitting next to the installer could be double-clicked by mistake. Removed
    // first, so it cannot be left behind if saving fails part-way.
    try {
      for (const f of fs.readdirSync(folder)) if (CMD_RE.test(f) && f !== name) rmQuiet(path.join(folder, f));
    } catch { /* ignore */ }
    const exe = path.join(sub, EXE_NAME);
    replaceWith(exe, (tmp) => {
      createdSub = sub;
      fs.copyFileSync(prep.path, tmp);
      // The copy must be exactly the file whose signature was checked.
      if (sha256(tmp) !== prep.hash) {
        const err = new Error('The installer changed after it was checked, so it was not saved. Try again; if it keeps happening, check whether antivirus is changing the file');
        err.code = 'CHANGED';
        throw err;
      }
    });
    const cmd = path.join(folder, name);
    replaceWith(cmd, (tmp) => fs.writeFileSync(tmp, text, { encoding: 'ascii' }));
    createdSub = null;
    return { cmdPath: cmd, cmdName: name, exeName: SUB_NAME + ' > ' + EXE_NAME, folderName: FOLDER_NAME };
  } catch (e) {
    // Do not leave an empty "Do not open" folder behind (rmdir only removes an empty one).
    if (createdSub) { try { fs.rmdirSync(createdSub); } catch { /* not empty or gone */ } }
    throw e;
  } finally {
    if (prep && prep.dir) { try { fs.rmSync(prep.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

module.exports = { saveForTechnician, installCmd, cmdName, FOLDER_NAME, SUB_NAME, EXE_NAME };
