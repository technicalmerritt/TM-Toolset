'use strict';

// Scam recovery: print one self-contained HTML page to PDF bytes.
//
// The same way report-ipc.js prints the customer report (copied, not shared,
// on purpose: other code and tests read that file as it is):
//   - the page is written to a temporary tm-scam-<12 hex>.html in the temp
//     folder and deleted in `finally`, whatever happens;
//   - it is opened in a hidden, sandboxed window with JavaScript off, no
//     spell checker and its own session partition;
//   - every request except the page itself and data: images is cancelled,
//     navigation is prevented and new windows are denied;
//   - loading has a 20 second limit, then printToPDF (A4, backgrounds on, the
//     page's own @page size);
//   - the window is destroyed in `finally`.
// The page must start with its own CSP (report-html.js PAGE_HEAD).
//
// Nothing is logged here. The caller decides where the bytes go.

const path = require('node:path');
const os = require('node:os');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { PAGE_HEAD } = require('./report-html.js');

const MAX_HTML = 8 * 1024 * 1024;
const TMP_PAGE_RE = /^tm-scam-[0-9a-f]{12}\.html$/;

function isPageUrl(u, file) {
  if (typeof u !== 'string' || !/^file:/i.test(u)) return false;
  try {
    const a = path.resolve(fileURLToPath(u));
    const b = path.resolve(file);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch { return false; }
}

/** Remove temporary pages a cut-off run left behind (each may hold a customer's name). Returns how many. */
async function sweepTmpPages(dir) {
  let names = [];
  try { names = await fsp.readdir(dir || os.tmpdir()); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    if (!TMP_PAGE_RE.test(name)) continue;
    try { await fsp.rm(path.join(dir || os.tmpdir(), name), { force: true }); n++; } catch { /* in use: leave it */ }
  }
  return n;
}

/**
 * @param {string} html            a whole page starting with PAGE_HEAD
 * @param {object} deps
 * @param {Function} deps.BrowserWindow   electron's BrowserWindow
 * @param {string} [deps.partition]       default 'tm-scam-pdf'
 * @param {string} [deps.tmpDir]          default os.tmpdir()
 * @param {number} [deps.timeoutMs]       default 20000
 * @returns {Promise<Buffer>}             rejects with Error('bad-page'), Error('no-window') or Error('timeout'), or the print error
 */
async function printHtmlToPdf(html, deps) {
  const d = deps || {};
  if (typeof html !== 'string' || html.length > MAX_HTML || !html.startsWith(PAGE_HEAD)) throw new Error('bad-page');
  if (typeof d.BrowserWindow !== 'function') throw new Error('no-window');
  const tmp = path.join(d.tmpDir || os.tmpdir(), 'tm-scam-' + crypto.randomBytes(6).toString('hex') + '.html');
  let win = null;
  try {
    await fsp.writeFile(tmp, html, 'utf8');
    win = new d.BrowserWindow({
      show: false, width: 800, height: 1130,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false, partition: d.partition || 'tm-scam-pdf' },
    });
    const wc = win.webContents;
    try {
      wc.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, cb) => {
        const u = String((details && details.url) || '');
        cb({ cancel: !(u.startsWith('data:') || isPageUrl(u, tmp)) });
      });
    } catch { /* the page has no scripts and only data: images; the CSP is a second guard */ }
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    let timer = null;
    try {
      await Promise.race([win.loadFile(tmp), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), d.timeoutMs || 20000); })]);
    } finally { clearTimeout(timer); }
    return await wc.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
  } finally {
    if (win) { try { win.destroy(); } catch { /* ignore */ } }
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

module.exports = { printHtmlToPdf, sweepTmpPages, isPageUrl, TMP_PAGE_RE };
