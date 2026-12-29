'use strict';
// IPC for the two cards at the top of the Issue Scanner results:
// "Windows 11 readiness" and "Security check".
//
//   scan:cards        (no arguments)                       both cards, from main's copy of the last scan
//   scan:cardNote     { which: 'win11'|'baseline', ticketId } posts that card as a private note on the ticket
//   scan:cardHandout  { which: 'baseline' }                saves the one-page security handout (save dialog)
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// Everything is built here from the scan main itself ran (scan.js keeps it). The
// page sends no scan data and no note text: only which card, and the ticket id.
// The handout and the note carry device settings only. They never include file
// paths, Defender exclusions, account names, startup command lines, hosts
// entries, serial numbers or a customer name. Nothing is written to the stick.
//
// Logging: ticket ids and counts only.

const fs = require('node:fs/promises');
const path = require('node:path');
const win11 = require('./win11');
const baseline = require('./baseline');
const rules = require('./rules');
const themeClean = require('../theme-clean');

const NO_SCAN = 'Run a scan first.';
const DEFAULT_BRAND = 'Technical Merritt Computer Services';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const str = (v) => (typeof v === 'string' ? v : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// One line of plain text: no control characters or angle brackets, capped.
const line = (v, max) => str(v).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// '2026-10-13T23:59:59Z' -> '13 October 2026'
function ukDay(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// The last day of security updates for this PC's Windows 11 release, from the
// table rules.js already keeps (win11Release). Server, LTSC/LTSB and Windows 10
// get none here: baseline.js words those itself.
function supportFor(sys) {
  const s = obj(sys);
  const build = Number(s.buildNumber);
  const caption = str(s.caption);
  if (!Number.isFinite(build) || build < 22000 || /server|LTS[CB]/i.test(caption)) return { end: '', newer: false };
  const rel = rules.win11Release(build);
  if (!rel) return { end: '', newer: true };
  const long = /enterprise|education/i.test(caption) && !/pro\s+education/i.test(caption);
  return { end: (long ? rel.endLong : rel.end) + 'T23:59:59Z', newer: false };
}

const UNKNOWN_FIX = 'This Windows release may be newer than this version of TM Toolset knows. Check its support dates on Microsoft\'s website.';

// When the scan ran (collect.ps1's generatedAt), so the date on the note and the
// handout, and the "days ago" ages, are those of the scan and not of the moment
// the button was pressed. A missing or future time falls back to now.
function scanTime(result) {
  const t = Date.parse(str(obj(result).generatedAt));
  const n = Date.now();
  return Number.isFinite(t) && t <= n + 86400000 ? t : n;
}

// What board makers leave in the make and model when they fill nothing in.
const PLACEHOLDER = /^(system manufacturer|system product name|system version|to be filled by o\.?e\.?m\.?|default string|not applicable|not specified|none|unknown|o\.?e\.?m\.?|all series)$/i;

// Both cards from one stored scan. Pure: `now` only for tests.
function buildCards(result, now) {
  const data = obj(obj(result).data);
  const sys = obj(data.system);
  const at = Number.isFinite(Number(now)) ? Number(now) : scanTime(result);
  const sup = supportFor(sys);
  const w = win11.assess(data);
  const b = baseline.evaluate(data, { now: at, supportEnd: sup.end || undefined, unknownFix: sup.newer ? UNKNOWN_FIX : undefined });

  // The line under the card title: "Windows 10 Home 22H2 · support has ended".
  const osName = line(sys.caption, 60).replace(/^Microsoft\s+/i, '');
  const ver = line(sys.displayVersion, 8);
  const supRow = b.rows.find((r) => r.key === 'supported');
  let support = '';
  if (sup.end) support = Date.parse(sup.end) > at ? 'supported until ' + ukDay(Date.parse(sup.end)) : 'support has ended';
  else if (supRow && supRow.state === 'fail') support = 'support has ended';
  const osLine = [osName ? osName + (ver ? ' ' + ver : '') : '', support].filter(Boolean).join(' · ');
  // The line under a card about the PC itself (Low-spec PC): "HP Pavilion 15 ·
  // Windows 11 Home 24H2". A maker's placeholder is left out. Screen only.
  const real = (v, max) => { const t = line(v, max); return PLACEHOLDER.test(t) ? '' : t; };
  const maker = real(sys.manufacturer, 40);
  const model = real(sys.model, 60);
  const pc = [maker && !model.toLowerCase().startsWith(maker.toLowerCase()) ? maker : '', model].filter(Boolean).join(' ');
  const pcLine = [pc, osName ? osName + (ver ? ' ' + ver : '') : ''].filter(Boolean).join(' · ');

  // Only https links reach the page (they open through sys.openUrl).
  const https = (u) => (typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\//i.test(u) ? u : '');
  const win11Out = {
    verdict: w.verdict, title: w.title, summary: w.summary, already: w.already === true, listUrl: https(w.listUrl),
    rows: w.rows.map((r) => ({ key: r.key, label: r.label, state: r.state, found: r.found, fix: r.fix, url: https(r.url) })),
  };
  return { win11: win11Out, baseline: b, osLine, pcLine, raw: { win11: w, baseline: b } };
}

// The ticket note: the card's own plain text, escaped, one line per row.
function noteHtml(text) {
  return String(text == null ? '' : text).split('\n').map((l) => esc(l)).join('<br>\n');
}

const WORD = { pass: 'Pass', fail: 'Fail', unchecked: 'Not checked' };

// One-page handout for the client. Every value is escaped. `logo` is an image
// data URL the app made itself (checked by the caller), or ''.
function buildHandoutHtml(b, opts) {
  const r = b && Array.isArray(b.groups) ? b : baseline.evaluate({});
  const o = obj(opts);
  const shop = line(o.shop, 80) || DEFAULT_BRAND;
  const logo = typeof o.logo === 'string' && themeClean.LOGO_DATA_RE.test(o.logo) ? o.logo : '';
  const groups = r.groups.map((g) => {
    const rows = g.rows.map((x) => {
      const state = WORD[x.state] ? x.state : 'unchecked';
      const todo = x.fix ? `<p class="todo"><strong>What to do:</strong> ${esc(x.fix)}</p>` : '';
      return `<tr class="st-${state}"><td class="state"><span class="pill">${esc(WORD[state])}</span></td>` +
        `<td><p class="label">${esc(x.label)}</p><p class="found">${esc(x.found)}</p>${todo}</td></tr>`;
    }).join('\n');
    const note = g.id === 'extra' ? '<p class="gnote">Shown for information. Not counted in the score.</p>' : '';
    return `<section><h2>${esc(g.title)}</h2>${note}<table>${rows}</table></section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Security check</title>
<style>
  :root{color-scheme:light}
  *{box-sizing:border-box}
  body{font:13px/1.45 system-ui,"Segoe UI",Roboto,sans-serif;margin:0;background:#fff;color:#1b1e26}
  .wrap{max-width:780px;margin:0 auto;padding:24px 28px}
  header{display:flex;align-items:center;gap:16px;border-bottom:2px solid #1b1e26;padding-bottom:12px;margin-bottom:14px}
  header img{max-height:48px;max-width:180px}
  header .shop{font-weight:600;font-size:14px}
  h1{font-size:20px;margin:0 0 2px}
  h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;margin:14px 0 4px;color:#374151}
  p{margin:0}
  .meta{color:#4b5563}
  .score{margin:10px 0 4px;font-size:15px;font-weight:600}
  table{width:100%;border-collapse:collapse}
  td{border-top:1px solid #e3e6ea;padding:6px 8px;vertical-align:top}
  td.state{width:108px}
  .pill{display:inline-block;min-width:88px;text-align:center;border:1.5px solid currentColor;border-radius:999px;padding:1px 8px;font-size:11px;font-weight:700}
  .st-pass .pill{color:#1d6b3f}
  .st-fail .pill{color:#a3202f}
  .st-unchecked .pill{color:#4b5563}
  .label{font-weight:600}
  .found{color:#374151}
  .todo{margin-top:2px}
  .gnote{color:#4b5563;font-size:12px}
  .disclaimer{margin-top:16px;padding:10px 12px;border:1px solid #9aa2b1;border-radius:8px;font-weight:600}
  footer{color:#4b5563;font-size:11.5px;margin-top:14px}
  @page{size:A4;margin:12mm}
  @media print{body{font-size:11px;line-height:1.35}.wrap{padding:0;max-width:none}header{padding-bottom:8px;margin-bottom:8px}header img{max-height:38px}h1{font-size:17px}h2{margin:8px 0 2px}td{padding:3px 6px}.score{margin:6px 0 2px;font-size:13px}.disclaimer{margin-top:10px;padding:6px 10px}footer{margin-top:8px}section{break-inside:avoid}}
</style></head>
<body><div class="wrap">
  <header>${logo ? `<img src="${esc(logo)}" alt="">` : ''}<p class="shop">${esc(shop)}</p></header>
  <h1>Security check</h1>
  <p class="meta">${r.device ? esc(r.device) + ' · ' : ''}Checked on ${esc(r.checkedOn)}</p>
  <p class="score">${esc(r.title)}. ${esc(r.summary)}</p>
  ${groups}
  <p class="disclaimer">${esc(r.disclaimer)}</p>
  <footer>${esc(shop)}</footer>
</div></body></html>`;
}

function register(ipcMain, deps) {
  const d = deps || {};
  const settings = d.settings;
  const syncro = d.syncro;
  const scanner = d.scanner;
  const log = typeof d.tmLog === 'function' ? d.tmLog : () => {};
  // Scam recovery: while a scam job is open on this PC, Syncro writes are refused (null: go ahead).
  const scamGate = typeof d.scamGate === 'function' ? d.scamGate : async () => null;

  const NOT_SET = { ok: false, error: 'Syncro is not set up yet. Add your subdomain and API token in Settings, then try again.' };
  const NO_TICKET = { ok: false, error: 'No ticket is set. Pick the ticket in the top bar first.' };
  const BAD_CARD = { ok: false, error: 'That card is not known. Run the scan again.' };
  const busy = new Set(); // card notes on their way, so a double click posts once

  const cardsNow = () => {
    const last = scanner && typeof scanner.getLastResult === 'function' ? scanner.getLastResult() : null;
    return last ? buildCards(last) : null;
  };
  // Only the object's own fields count (an inherited "which" or "ticketId" is ignored).
  const argsOf = (a) => {
    const o = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
    const own = (k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
    return { which: own('which'), ticketId: own('ticketId') };
  };

  // The Branding logo, else the bundled TM logo, but only for the TM brand (as the
  // PC Builder handout does): another shop's name is printed as text, never beside
  // the TM logo.
  async function logoData(shop) {
    try {
      const cfg = typeof d.readConfig === 'function' ? await d.readConfig() : {};
      const logo = (cfg && cfg.theme && cfg.theme.logo) || '';
      if (themeClean.isLogoData(logo)) return logo;
      const isTm = !shop || shop === DEFAULT_BRAND;
      const file = themeClean.isLogoFile(logo) ? logo : (isTm ? 'logo-light.svg' : '');
      if (!file) return '';
      const buf = await fs.readFile(path.join(__dirname, '..', '..', 'renderer', path.basename(file)));
      return 'data:image/svg+xml;base64,' + buf.toString('base64');
    } catch {
      return '';
    }
  }

  ipcMain.handle('scan:cards', async () => {
    try {
      const c = cardsNow();
      if (!c) return { ok: false, error: NO_SCAN };
      return { ok: true, data: { win11: c.win11, baseline: c.baseline, osLine: c.osLine, pcLine: c.pcLine } };
    } catch (e) {
      log('scanner', 'cards', 'failed', (e && e.code) || '');
      return { ok: false, error: 'The Windows 11 and security cards could not be built. Run the scan again.' };
    }
  });

  ipcMain.handle('scan:cardNote', async (_evt, args) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const a = argsOf(args);
    const which = a.which === 'win11' || a.which === 'baseline' ? a.which : '';
    if (!which) return BAD_CARD;
    const id = (typeof a.ticketId === 'string' || typeof a.ticketId === 'number') ? syncro.cleanId(a.ticketId) : '';
    if (!id) return NO_TICKET;
    const key = which + ':' + id;
    if (busy.has(key)) return { ok: false, error: 'This card is already being posted to the ticket. Wait a moment.' };
    busy.add(key);
    try {
      const c = cardsNow();
      if (!c) return { ok: false, error: NO_SCAN };
      const got = (await settings.getForApi()) || {};
      if (!got.subdomain || !got.token) return NOT_SET;
      const text = which === 'win11' ? win11.noteText(c.raw.win11) : baseline.noteText(c.raw.baseline);
      const r = await syncro.postComment({
        subdomain: got.subdomain,
        token: got.token,
        ticketId: id,
        subject: which === 'win11' ? 'TM Toolset: Windows 11 readiness' : 'TM Toolset: Security check',
        body: noteHtml(text),
        hidden: true,
      });
      if (r && r.ok) {
        log('scanner', which === 'win11' ? 'Windows 11 card posted' : 'security card posted', 'ticket #' + id, '');
        return { ok: true, data: { posted: true } };
      }
      log('scanner', which === 'win11' ? 'Windows 11 card post' : 'security card post', 'failed', 'ticket #' + id);
      return { ok: false, error: (r && r.message) || 'Syncro did not answer. Try again.' };
    } catch (e) {
      log('scanner', 'card note', 'failed', (e && e.code) || '');
      return { ok: false, error: 'Something went wrong in the app. Nothing was posted. Try again.' };
    } finally {
      busy.delete(key);
    }
  });

  ipcMain.handle('scan:cardHandout', async (_evt, args) => {
    const a = argsOf(args);
    if (a.which !== 'baseline') return BAD_CARD;
    try {
      const c = cardsNow();
      if (!c) return { ok: false, error: NO_SCAN };
      const win = typeof d.getWindow === 'function' ? d.getWindow() : null;
      const base = 'TM-Security-Check';
      const res = await d.dialog.showSaveDialog(win, {
        title: 'Save security check handout',
        defaultPath: typeof d.exportDefaultPath === 'function' ? d.exportDefaultPath(base, 'html') : base + '.html',
        filters: [{ name: 'HTML page', extensions: ['html'] }],
      });
      if (!res || res.canceled || !res.filePath) return { ok: false, cancelled: true, error: 'Not saved.' };
      const shop = line(typeof d.brandName === 'function' ? await d.brandName() : '', 80);
      const html = buildHandoutHtml(c.raw.baseline, { shop, logo: await logoData(shop) });
      await fs.writeFile(res.filePath, html, 'utf8');
      log('scanner', 'security handout saved', String(c.raw.baseline.rows.length) + ' rows', '');
      return { ok: true, data: { path: res.filePath } };
    } catch (e) {
      log('scanner', 'security handout', 'failed', (e && e.code) || '');
      return { ok: false, error: 'The handout could not be saved (' + ((e && e.code) || 'error') + '). Choose another folder and try again.' };
    }
  });
}

module.exports = { register, buildCards, buildHandoutHtml, noteHtml, supportFor, scanTime };
