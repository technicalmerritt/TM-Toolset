'use strict';
// IPC for the customer report and the job record behind it.
//
//   jobrec:get           { ticketId }                     the ticket's job record (never its salt or PC hash), plus samePc
//   jobrec:update        { ticketId, ticketNumber, ops }  apply changes (see job-record-store.js applyOps)
//   jobrec:findRun       { run }                          which ticket a running job was recorded against (this PC only)
//   jobrec:clear         { ticketId }                     delete one ticket's job record
//   report:snapshot      { since, pending }               updates, restart, antivirus and activation readings
//   report:scanFacts     (no arguments)                   the last Issue Scan as counts and flags only
//   report:backupHeld    { ticketNumber }                 the newest NAS backup register entry for that ticket
//   report:branding      (no arguments)                   shop name, logo, public contact details, technician name
//   report:setTechnician { name }                         remember the technician's name on this stick
//   report:savePdf       { html, ticket }                 turn the customer copy into a PDF and save it
//   report:revealPdf     (no arguments)                   show the PDF just saved in its folder
//   report:attachToTicket { ticketNumber }                add that PDF to the ticket's Attachments
//                                                         through OneDrive (report-attach.js). The page
//                                                         never sends a path or a link: main uses the
//                                                         last PDF it saved, and only for the ticket it
//                                                         was saved for.
//
// Every handler returns { ok: true, data } or { ok: false, error }, with the
// error in plain words saying what to do. The log gets counts only: never a
// ticket number, name, note or path.

const path = require('node:path');
const fsp = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const store = require('./job-record-store');
// The page builder is shared with the renderer; main only needs its CSP line.
const { PAGE_HEAD } = require('../renderer/report-build');
const MAX_PDF_HTML = 8 * 1024 * 1024;
const PDF_BAD = 'The report could not be turned into a PDF. Build the report again, then try once more.';

const DEFAULT_BRAND = 'Technical Merritt Computer Services';
const MAX_UPDATE_BYTES = 256 * 1024;
const BAD = { ok: false, error: 'That request was not understood, so nothing was changed. Try again.' };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const int = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : null);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// The last Issue Scan as numbers and flags. Never a finding's title, detail or
// recommendation: those can name drives, files, programs or user folders.
function scanFacts(result, rules) {
  if (!result || !isObj(result)) return null;
  const counts = isObj(result.counts) ? result.counts : {};
  const findings = Array.isArray(result.findings) ? result.findings : [];
  const data = isObj(result.data) ? result.data : {};
  const sys = isObj(data.system) ? data.system : {};
  const sec = isObj(data.security) ? data.security : {};
  const cats = {};
  for (const f of findings) {
    if (!f || (f.severity !== 'critical' && f.severity !== 'warning')) continue;
    if (store.SCAN_CATS.has(f.category)) cats[f.category] = (cats[f.category] || 0) + 1;
  }
  const build = Number(sys.buildNumber) || 0;
  const caption = String(sys.caption || '');
  let win11 = '';
  if (build >= 10240 && build < 22000 && !/server|LTS[CB]/i.test(caption) && rules && typeof rules.win11Readiness === 'function') {
    try { const v = rules.win11Readiness(data).verdict; if (['ready', 'firmware', 'unsure', 'no'].includes(v)) win11 = v; } catch { win11 = ''; }
  }
  // Antivirus: the Issue Scanner's own answer (rules.antivirusState), so the
  // report, the findings list and the Security check cannot disagree. null when
  // it could not be checked: the report then says nothing about it.
  let avOff = null;
  if (rules && typeof rules.antivirusState === 'function') {
    try { avOff = rules.antivirusState(data).avOff; } catch { avOff = null; }
  } else {
    const avs = (Array.isArray(sec.avProducts) ? sec.avProducts : sec.avProducts ? [sec.avProducts] : []).filter((a) => a && a.name);
    const activeAv = avs.some((a) => (Number(a.state) & 0x1000) !== 0);
    avOff = sec.defenderRTP === false && !activeAv ? true : (sec.defenderRTP === true || activeAv ? false : null);
  }
  // A scan that could not make all its checks is marked, with how many, so the
  // report never calls it a clean bill of health. Worked out again here from the
  // scan's data, so it does not depend on how the result was stored.
  let incomplete = result.incomplete === true;
  let notChecked = Array.isArray(result.notChecked) ? result.notChecked.length : 0;
  if (rules && typeof rules.notCheckedOf === 'function') {
    try {
      const list = rules.notCheckedOf(data);
      incomplete = list.some((x) => x && x.core === true);
      notChecked = list.length;
    } catch { /* keep what the scan itself said */ }
  }
  // Windows 10 22H2: the last day of Extended Security Updates while that day is
  // still ahead, else ''. Never whether this PC is enrolled (a scan cannot tell).
  let esuUntil = '';
  if (rules && typeof rules.windowsSupport === 'function') {
    try { esuUntil = rules.windowsSupport(sys, Date.now()).esuUntil || ''; } catch { esuUntil = ''; }
  }
  // Notes about an external or USB drive are not about this PC: not counted.
  const external = findings.filter((f) => f && f.external === true && f.severity === 'info').length;
  const at = Date.parse(result.generatedAt || '');
  return store.cleanScan({
    at: Number.isFinite(at) ? at : Date.now(),
    score: result.score, critical: counts.critical || 0, warning: counts.warning || 0, info: Math.max(0, (counts.info || 0) - external),
    cats,
    eos: findings.some((f) => f && f.category === 'System' && /past end of support/i.test(String(f.title || ''))),
    win11,
    reboot: data.pendingReboot === true ? true : data.pendingReboot === false ? false : null,
    activated: sec.activation == null ? null : Number(sec.activation) === 1,
    avOff,
    incomplete, notChecked, esuUntil,
  }, Date.now());
}

// What snapshot.ps1 sent, checked again here.
function cleanSnapshot(d) {
  const o = isObj(d) ? d : {};
  const av = isObj(o.av) ? o.av : {};
  const state = ['on', 'off', 'unknown'].includes(av.state) ? av.state : 'unknown';
  return {
    installedSince: int(o.installedSince, 0, 10000),
    pending: int(o.pending, 0, 10000),
    reboot: o.reboot === true ? true : o.reboot === false ? false : null,
    av: { state, name: state === 'on' ? store.cleanName(av.name, 60) : '' },
    activated: o.activated === true ? true : o.activated === false ? false : null,
  };
}

// Is `u` the temporary page itself? Compared as a file path rather than as
// text: Chromium and Node may spell the same file URL differently (escaping,
// and on Windows the case of the drive letter or a short 8.3 folder name), and
// the page must not be blocked from loading. Anything else is never the page.
function isPageUrl(u, file) {
  if (typeof u !== 'string' || !/^file:/i.test(u)) return false;
  try {
    const a = path.resolve(fileURLToPath(u));
    const b = path.resolve(file);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch { return false; }
}
// Temporary report pages left behind if the app was closed while a PDF was
// being made (each holds a customer's name). Removed once, at start-up.
const TMP_PAGE_RE = /^tm-report-[0-9a-f]{12}\.html$/;
async function sweepTmpPages(dir) {
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    if (!TMP_PAGE_RE.test(name)) continue;
    try { await fsp.rm(path.join(dir, name), { force: true }); n++; } catch { /* in use: leave it */ }
  }
  return n;
}

function register(ipcMain, deps) {
  const d = deps || {};
  // Scam recovery: while a scam job is open on this PC, Syncro writes are refused (null: go ahead).
  const scamGate = typeof d.scamGate === 'function' ? d.scamGate : async () => null;
  const log = typeof d.tmLog === 'function' ? (...a) => { try { d.tmLog(...a); } catch { /* never break a handler */ } } : () => {};
  const dataDir = () => (typeof d.getDataDir === 'function' ? d.getDataDir() : String(d.getDataDir || ''));
  const recordFile = () => path.join(dataDir(), store.FILE);
  const records = store.createFileStore({
    file: recordFile,
    machineId: () => (typeof d.getMachineId === 'function' ? d.getMachineId() : ''),
    onError: (what) => log('jobrec', what, 'failed'),
  });
  // Old cut-off writes and recovery copies of the file, once at start-up.
  try { require('./stale-files').sweep(recordFile()).catch(() => {}); } catch { /* best effort */ }
  // Program and start-up names never keep the Windows user name of this PC.
  try {
    const words = [process.env.USERNAME];
    try { words.push(os.userInfo().username); } catch { /* not available */ }
    store.setPrivateWords(words);
  } catch { /* names are still checked for paths and SIDs */ }

  // ---- the job record ----
  ipcMain.handle('jobrec:get', async (_evt, args) => {
    const key = store.validKey(own(args, 'ticketId'));
    if (!key) return { ok: false, error: 'Load a ticket first. A job record is only kept against a ticket.' };
    try { return { ok: true, data: await records.get(key) }; }
    catch { return { ok: false, error: 'The job record could not be read from the USB stick. Check the stick is plugged in, then try again.' }; }
  });

  ipcMain.handle('jobrec:update', async (_evt, args) => {
    if (!isObj(args)) return BAD;
    const key = store.validKey(own(args, 'ticketId'));
    if (!key) return { ok: false, error: 'Load a ticket first. A job record is only kept against a ticket.' };
    const ops = own(args, 'ops');
    if (!Array.isArray(ops) || !ops.length) return BAD;
    if (ops.length > store.MAX_OPS) return { ok: false, error: 'Too many changes were sent at once, so nothing was saved. Try again.' };
    let size = 0;
    try { size = Buffer.byteLength(JSON.stringify(ops)); } catch { return BAD; }
    if (size > MAX_UPDATE_BYTES) return { ok: false, error: 'That change to the job record was too large, so nothing was saved.' };
    try {
      const r = await records.update(key, own(args, 'ticketNumber'), ops);
      if (!r.ok) { log('jobrec', 'update', 'refused', ops.length + ' op(s)'); return { ok: false, error: r.error }; }
      log('jobrec', 'update', 'ok', ops.length + ' op(s)');
      return { ok: true, data: { saved: true } };
    } catch {
      log('jobrec', 'update', 'failed', ops.length + ' op(s)');
      return { ok: false, error: 'The job record could not be saved on the USB stick. Check the stick is plugged in and not full.' };
    }
  });

  ipcMain.handle('jobrec:findRun', async (_evt, args) => {
    const run = own(args, 'run');
    if (typeof run !== 'string' || run.length > 40) return BAD;
    try { return { ok: true, data: await records.findRun(run) }; }
    catch { return { ok: false, error: 'The job record could not be read from the USB stick. Check the stick is plugged in, then try again.' }; }
  });

  ipcMain.handle('jobrec:clear', async (_evt, args) => {
    const key = store.validKey(own(args, 'ticketId'));
    if (!key) return { ok: false, error: 'No ticket is loaded, so there is no job record to delete.' };
    try {
      const r = await records.clear(key);
      if (!r.ok) return { ok: false, error: r.error };
      log('jobrec', 'clear', 'ok', r.removed + ' removed');
      return { ok: true, data: { removed: r.removed } };
    } catch { return { ok: false, error: 'The job record could not be deleted from the USB stick. Check the stick is plugged in, then try again.' }; }
  });

  // ---- readings only the report needs ----
  // One run at a time for each kind of request; a second identical request
  // shares the run already going.
  const inflight = new Map();
  ipcMain.handle('report:snapshot', async (_evt, args) => {
    const since = Number(own(args, 'since'));
    const pending = own(args, 'pending') === true;
    if (typeof d.runPowerShellScript !== 'function') return { ok: false, error: 'The readings could not be taken. Restart TM Toolset and try again.' };
    const okSince = Number.isFinite(since) && since > Date.UTC(2020, 0, 1) && since <= Date.now() + 60000;
    const scriptArgs = [];
    if (okSince) scriptArgs.push('-Since', new Date(since).toISOString());
    if (pending) scriptArgs.push('-Pending');
    const sig = scriptArgs.join(' ');
    if (!inflight.has(sig)) {
      const p = d.runPowerShellScript({ scriptPath: path.join(__dirname, 'report', 'snapshot.ps1'), scriptArgs, timeoutMs: pending ? 150000 : 30000 })
        .finally(() => inflight.delete(sig));
      inflight.set(sig, p);
    }
    try {
      const out = await inflight.get(sig);
      if (out && out.error) return { ok: false, error: 'Windows did not give the update and antivirus readings. They are left out of the report.' };
      return { ok: true, data: cleanSnapshot(out) };
    } catch {
      return { ok: false, error: 'Windows did not give the update and antivirus readings in time. They are left out of the report.' };
    }
  });

  ipcMain.handle('report:scanFacts', async () => {
    try {
      const last = d.scanner && typeof d.scanner.getLastResult === 'function' ? d.scanner.getLastResult() : null;
      return { ok: true, data: scanFacts(last, d.rules || require('./scanner/rules')) };
    } catch {
      return { ok: false, error: 'The Issue Scan result could not be read. Run the scan again.' };
    }
  });

  ipcMain.handle('report:backupHeld', async (_evt, args) => {
    const num = store.validKey(own(args, 'ticketNumber'));
    if (!num) return { ok: true, data: null };
    try {
      const list = require('./backup/backup-register').read(path.join(dataDir(), 'backup-register.json'));
      let best = null;
      for (const e of list) {
        if (!isObj(e) || String(e.ticket) !== num || !DAY_RE.test(String(e.takenAt || '')) || !DAY_RE.test(String(e.deleteAfter || ''))) continue;
        if (!best || e.takenAt > best.takenAt || (e.takenAt === best.takenAt && e.deleteAfter >= best.deleteAfter)) best = e;
      }
      return { ok: true, data: best ? { stage: best.stage === 'image' ? 'image' : 'files', takenAt: best.takenAt, deleteAfter: best.deleteAfter } : null };
    } catch {
      return { ok: true, data: null };
    }
  });

  // ---- branding and the technician's name ----
  const themeClean = require('./theme-clean');
  async function readCfg() { try { return (typeof d.readConfig === 'function' ? await d.readConfig() : {}) || {}; } catch { return {}; } }
  async function logoData(cfg, name) {
    try {
      const logo = (cfg && cfg.theme && cfg.theme.logo) || '';
      if (themeClean.isLogoData(logo)) return logo;
      const isTm = name === DEFAULT_BRAND;
      let file = themeClean.isLogoFile(logo) ? logo : '';
      // The TM logo only ever sits beside the TM name.
      if (file && !isTm && /^logo-(light|dark)\.svg$/.test(file)) file = '';
      if (!file && isTm) file = 'logo-light.svg';
      if (!file) return '';
      const buf = await fsp.readFile(path.join(__dirname, '..', 'renderer', path.basename(file)));
      return 'data:image/svg+xml;base64,' + buf.toString('base64');
    } catch { return ''; }
  }
  const capText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

  // quiet: this is only a question, so the log does not say that a Syncro post
  // was refused when nobody tried to post.
  async function holdClear() {
    try { return !!(await scamGate({ quiet: true })); } catch { return true; }
  }

  ipcMain.handle('report:branding', async () => {
    try {
      const cfg = await readCfg();
      let name = '';
      try { name = typeof d.brandName === 'function' ? String((await d.brandName()) || '').trim() : ''; } catch { name = ''; }
      name = name || DEFAULT_BRAND;
      let h = {};
      try { const s = typeof d.readPcbSettings === 'function' ? await d.readPcbSettings() : null; h = (s && isObj(s.handout)) ? s.handout : {}; } catch { h = {}; }
      const rep = isObj(cfg.report) ? cfg.report : {};
      return {
        ok: true,
        data: {
          name: capText(name, 80),
          logo: await logoData(cfg, name),
          contact: { phone: capText(h.phone, 40), email: capText(h.email, 80), address: capText(h.address, 160), website: capText(h.website, 80) },
          technician: store.cleanTech(rep.technician),
          // True while Scam recovery has a job open on this PC (or that could not
          // be read): the report then never says the PC was "checked it is clear".
          // One yes/no only: nothing about the job itself leaves Scam recovery.
          holdClear: await holdClear(),
        },
      };
    } catch {
      return { ok: false, error: 'The shop details could not be read. Check Settings > Branding, then try again.' };
    }
  });

  ipcMain.handle('report:setTechnician', async (_evt, args) => {
    const raw = own(args, 'name');
    if (typeof raw !== 'string' || raw.length > 200) return BAD;
    const name = store.cleanTech(raw);
    if (raw.trim() && !name) return { ok: false, error: 'Type the technician’s name using letters, spaces, full stops, hyphens and apostrophes only (up to 60 characters).' };
    if (typeof d.updateConfig !== 'function') return { ok: false, error: 'The name could not be saved. Restart TM Toolset and try again.' };
    try {
      await d.updateConfig((cfg) => {
        cfg.report = isObj(cfg.report) ? cfg.report : {};
        if (name) cfg.report.technician = name; else delete cfg.report.technician;
      });
      return { ok: true, data: { name } };
    } catch {
      return { ok: false, error: 'The name could not be saved on the USB stick. Check the stick is plugged in and not full.' };
    }
  });

  // ---- the customer copy as a PDF ----
  // Rendered in a hidden, sandboxed window with scripts off, no navigation, no
  // new windows and no network: only the temporary page itself and data: images
  // load. The temporary page holds the customer's name, so it is deleted before
  // the save dialog waits on the user. The file is named after the ticket
  // (exportDefaultPath), never the customer.
  let pdfBusy = false;
  let lastPdfPath = '';
  let lastPdfTicket = '';
  let lastPdfSha = ''; // SHA-256 of the bytes written, so only that very PDF goes to a ticket
  // Nothing is being made at start-up, so any page left in the temp folder is
  // from a run that was cut off.
  try { sweepTmpPages(os.tmpdir()).catch(() => {}); } catch { /* best effort */ }
  ipcMain.handle('report:savePdf', async (_evt, args) => {
    if (pdfBusy) return { ok: false, error: 'A PDF is already being made. Wait for it to finish, then try again.' };
    const html = own(args, 'html');
    // The report's own CSP must be the first thing in <head>: a CSP <meta>
    // only covers what comes after it, and one in the body is ignored.
    if (typeof html !== 'string' || html.length > MAX_PDF_HTML || !html.startsWith(PAGE_HEAD)) return { ok: false, error: PDF_BAD };
    const rawTicket = own(args, 'ticket');
    const ticket = /^\d{1,10}$/.test(String(rawTicket == null ? '' : rawTicket)) ? String(rawTicket) : '';
    if (typeof d.BrowserWindow !== 'function' || !d.dialog || typeof d.exportDefaultPath !== 'function') return { ok: false, error: 'The PDF could not be made. Restart TM Toolset and try again.' };
    pdfBusy = true;
    const tmp = path.join(os.tmpdir(), 'tm-report-' + crypto.randomBytes(6).toString('hex') + '.html');
    let win = null;
    const drop = async () => {
      if (win) { try { win.destroy(); } catch { /* ignore */ } win = null; }
      await fsp.rm(tmp, { force: true }).catch(() => {});
    };
    try {
      await fsp.writeFile(tmp, html, 'utf8');
      win = new d.BrowserWindow({ show: false, width: 800, height: 1130, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false, partition: 'tm-report-pdf' } });
      const wc = win.webContents;
      try {
        wc.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, cb) => {
          const u = String((details && details.url) || '');
          cb({ cancel: !(u.startsWith('data:') || isPageUrl(u, tmp)) });
        });
      } catch { /* the page has no scripts and only data: images; the block above is a second guard */ }
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      let timer = null;
      try {
        await Promise.race([win.loadFile(tmp), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), 20000); })]);
      } finally { clearTimeout(timer); }
      const pdf = await wc.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
      await drop();
      const parent = typeof d.getWindow === 'function' ? d.getWindow() : undefined;
      const opts = { title: 'Save the customer report as a PDF', defaultPath: d.exportDefaultPath('Service-Report', 'pdf', ticket), filters: [{ name: 'PDF', extensions: ['pdf'] }] };
      const picked = parent ? await d.dialog.showSaveDialog(parent, opts) : await d.dialog.showSaveDialog(opts);
      if (!picked || picked.canceled || !picked.filePath) return { ok: false, cancelled: true, error: 'The PDF was not saved.' };
      await fsp.writeFile(picked.filePath, pdf);
      lastPdfPath = picked.filePath;
      lastPdfTicket = ticket;
      lastPdfSha = crypto.createHash('sha256').update(pdf).digest('hex');
      log('report', 'pdf', 'saved', '1 file');
      return { ok: true, data: { name: path.basename(picked.filePath) } };
    } catch (e) {
      log('report', 'pdf', 'failed', '0 files');
      return { ok: false, error: e && e.message === 'timeout' ? 'Making the PDF took too long. Try again.' : 'The PDF could not be made or saved. Check the folder you chose can be written to, then try again.' };
    } finally {
      await drop();
      pdfBusy = false;
    }
  });

  ipcMain.handle('report:revealPdf', async () => {
    if (!lastPdfPath) return { ok: false, error: 'Save the report as a PDF first.' };
    try {
      await fsp.access(lastPdfPath);
      if (d.shell && typeof d.shell.showItemInFolder === 'function') d.shell.showItemInFolder(lastPdfPath);
      return { ok: true, data: { name: path.basename(lastPdfPath) } };
    } catch {
      return { ok: false, error: 'The saved PDF could not be found. It may have been moved or deleted. Save it again.' };
    }
  });

  // ---- the saved PDF onto the ticket, through OneDrive ----
  // Inert until Microsoft 365 is set up and signed in (report-attach checks).
  let attacher = null;
  if (d.msAuth && typeof d.getSyncro === 'function') {
    attacher = require('./report-attach').createAttacher({
      auth: d.msAuth,
      getSyncro: d.getSyncro,
      lookupTicket: d.lookupTicket,
      syncro: d.syncro,
      getPdf: () => ({ path: lastPdfPath, ticket: lastPdfTicket, sha256: lastPdfSha }),
      log,
      bases: d.attachBases,
      timing: d.attachTiming,
    });
    // Copies left in OneDrive by a run that was cut off: once, a little after start-up.
    if (d.sweepDelayMs !== 0) {
      try {
        const tm = setTimeout(() => { attacher.sweep().catch(() => {}); }, Number(d.sweepDelayMs) > 0 ? Number(d.sweepDelayMs) : 30000);
        if (tm && typeof tm.unref === 'function') tm.unref();
      } catch { /* best effort */ }
    }
  }
  ipcMain.handle('report:attachToTicket', async (_evt, args) => {
    const scamRefused = await scamGate(); if (scamRefused) return Object.assign({ retry: false }, scamRefused);
    if (!attacher) return { ok: false, error: 'Adding the PDF to the ticket is not available. Restart TM Toolset and try again.', code: 'failed', retry: false };
    const n = own(args, 'ticketNumber');
    if (typeof n !== 'string' || n.length > 12) return Object.assign({}, BAD, { code: 'bad', retry: false });
    return attacher.attach({ ticketNumber: n });
  });

  return { records, attacher };
}

module.exports = { register, scanFacts, cleanSnapshot, isPageUrl, sweepTmpPages, DEFAULT_BRAND };
