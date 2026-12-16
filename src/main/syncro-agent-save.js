'use strict';

// "Download installer" in the Install agent dialog. Saves Syncro's verified
// ACCOUNT-WIDE installer plus a small .cmd that runs it for the ticket's
// customer, so the technician can run it from File Explorer themselves.
//
// The account-wide installer run with no arguments does not know the customer,
// so the .cmd passes `--customerid <id> --console`, exactly as Install agent
// does. Neither file is ever named after a customer, and the .cmd holds only
// fixed text plus the numeric ticket number and customer id (checked as digits
// before anything is written), so nothing from Syncro or the page can inject
// commands into it. Customer names never go into these files.

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const FOLDER_NAME = 'TM Toolset - Syncro agent';
const EXE_NAME = 'SyncroSetup-account.exe';
const CMD_RE = /^Install Syncro agent for customer \d{1,12}\.cmd$/;

function isId(v) { return /^\d{1,12}$/.test(String(v == null ? '' : v)); }
function cmdName(customerId) { return 'Install Syncro agent for customer ' + customerId + '.cmd'; }

// The .cmd, as ASCII with CRLF line ends. Elevation: it is not documented
// whether Syncro's installer asks for administrator rights itself, so the
// script checks first (fltmc only works elevated, and does not need the Server
// service the way `net session` does) and says what to do rather than trying
// to elevate itself.
function installCmd({ customerId, ticketNumber }) {
  if (!isId(customerId) || !isId(ticketNumber)) throw new Error('The ticket number or customer id is not a number');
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
    '"' + EXE_NAME + '" --customerid ' + customerId + ' --console',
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
function saveForTechnician({ prep, downloadsDir, customerId, ticketNumber }) {
  try {
    if (!prep || !prep.path || !prep.hash) throw new Error('There is no checked installer to save');
    const text = installCmd({ customerId, ticketNumber });
    const folder = path.join(downloadsDir, FOLDER_NAME);
    // The app runs as administrator: never follow a link or junction someone
    // put in place of this folder into somewhere else on the PC.
    let st = null;
    try { st = fs.lstatSync(folder); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) {
      const err = new Error('the folder ' + FOLDER_NAME + ' in Downloads is a link or a file, not a normal folder. Delete or rename it');
      err.code = 'CHANGED';
      throw err;
    }
    fs.mkdirSync(folder, { recursive: true });
    const name = cmdName(customerId);
    // Only one install script at a time: an older one for a different customer
    // sitting next to the installer could be double-clicked by mistake. Removed
    // first, so it cannot be left behind if saving fails part-way.
    try {
      for (const f of fs.readdirSync(folder)) if (CMD_RE.test(f) && f !== name) rmQuiet(path.join(folder, f));
    } catch { /* ignore */ }
    const exe = path.join(folder, EXE_NAME);
    replaceWith(exe, (tmp) => {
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
    return { cmdPath: cmd, cmdName: name, exeName: EXE_NAME, folderName: FOLDER_NAME };
  } finally {
    if (prep && prep.dir) { try { fs.rmSync(prep.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

module.exports = { saveForTechnician, installCmd, cmdName, FOLDER_NAME, EXE_NAME };
