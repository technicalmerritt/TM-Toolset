'use strict';
// The shop's logo as a 340 x 71 PNG for the boot menu (GRUB can't draw SVG). It is drawn
// by a hidden, offscreen, sandboxed Electron window with JavaScript switched off, on its
// own in-memory session that refuses every request that is not a data: URL. The window
// is always destroyed. If anything goes wrong the result is null and the menu shows the
// shop's name as text instead.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const themeClean = require('../theme-clean');
const png = require('./png-lite');

const LOGO_W = 340; const LOGO_H = 71;
const RENDERER = path.join(__dirname, '..', '..', 'renderer');
const DEFAULT_BRAND = 'Technical Merritt Computer Services';
const PARTITION = 'tm-logo-render';               // not "persist:": nothing is kept on disk
const TIMEOUT_MS = 8000;

// Which logo goes on the dark menu: { kind: 'file', file } for a bundled SVG (its -dark
// variant when there is one), { kind: 'data', data } for the shop's own picture, or null.
// Same rule as the customer report: the TM logo only ever sits beside the TM name.
function chooseLogo(theme, rendererDir) {
  const dir = rendererDir || RENDERER;
  const t = theme || {};
  const brand = typeof t.brand === 'string' ? t.brand.trim() : '';
  const isTm = !brand || brand === DEFAULT_BRAND;
  const logo = typeof t.logo === 'string' ? t.logo : '';
  if (themeClean.isLogoData(logo)) return { kind: 'data', data: logo };
  let file = themeClean.isLogoFile(logo) ? logo : '';
  if (file && !isTm && /^logo-(light|dark)\.svg$/.test(file)) file = '';
  if (!file && isTm) file = 'logo-dark.svg';
  if (!file) return null;
  const dark = file === 'logo-light.svg' ? 'logo-dark.svg' : file.replace(/(-dark)?\.svg$/, '-dark.svg');
  if (dark !== file && themeClean.isLogoFile(dark) && fs.existsSync(path.join(dir, dark))) file = dark;
  if (!fs.existsSync(path.join(dir, path.basename(file)))) return null;
  return { kind: 'file', file: path.basename(file) };
}

const isTmLogo = (c) => !!(c && c.kind === 'file' && c.file === 'logo-dark.svg');

// The logo as a data: URL, or ''.
function logoDataUrl(choice, rendererDir) {
  if (!choice) return '';
  if (choice.kind === 'data') return themeClean.isLogoData(choice.data) ? choice.data : '';
  if (choice.kind === 'file' && themeClean.isLogoFile(choice.file)) {
    try { return 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(rendererDir || RENDERER, path.basename(choice.file))).toString('base64'); } catch { return ''; }
  }
  return '';
}

// The one page the hidden window loads: the logo, fitted and centred, nothing else.
function pageFor(dataUrl) {
  const html = '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'
    + '<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}'
    + 'img{display:block;width:' + LOGO_W + 'px;height:' + LOGO_H + 'px;object-fit:contain;object-position:center}</style>'
    + '</head><body><img alt="" src="' + dataUrl + '"></body></html>';
  return 'data:text/html;base64,' + Buffer.from(html, 'utf8').toString('base64');
}

// True when the picture would barely show on the menu's background: hardly anything
// drawn, or its outline (opaque pixels next to see-through ones) mostly in colours too
// close to the background, such as dark lettering on navy. Dark parts inside a bright
// shape (the T in the TM logo) don't count: they never touch the background.
function tooFaint(rgba, bgHex, width) {
  const W = width || LOGO_W; const H = Math.floor(rgba.length / 4 / W);
  const bg = [1, 3, 5].map((i) => parseInt(bgHex.slice(i, i + 2), 16));
  const L = (c) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const lb = L(bg);
  const solid = (x, y) => x >= 0 && y >= 0 && x < W && y < H && rgba[(y * W + x) * 4 + 3] >= 128;
  let edge = 0; let faint = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!solid(x, y) || (solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1))) continue;
    edge++;
    const i = (y * W + x) * 4;
    const l = L([rgba[i], rgba[i + 1], rgba[i + 2]]);
    if ((Math.max(l, lb) + 0.05) / (Math.min(l, lb) + 0.05) < 2) faint++;
  }
  return edge < 40 || faint / edge > 0.3;
}

const memo = new Map();
let sessionReady = false;

// opts: { BrowserWindow, session } from electron (passed in so this file loads without it).
async function renderLogo(choice, opts) {
  const o = opts || {};
  const dataUrl = logoDataUrl(choice, o.rendererDir);
  if (!dataUrl) return null;
  const key = crypto.createHash('sha256').update(dataUrl).update('|' + String(o.bg || '')).digest('hex');
  if (memo.has(key)) return memo.get(key);
  const { BrowserWindow, session } = o.electron || require('electron');
  let win = null; let timer = null;
  let result = null;
  try {
    const ses = session.fromPartition(PARTITION);
    if (!sessionReady) {
      ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => cb({ cancel: !String((d && d.url) || '').startsWith('data:') }));
      ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      sessionReady = true;
    }
    win = new BrowserWindow({
      show: false, width: LOGO_W, height: LOGO_H, useContentSize: true, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false, partition: PARTITION },
    });
    const wc = win.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    let last = null;
    wc.on('paint', (_e, _dirty, image) => { last = image; });
    try { wc.setZoomFactor(1); } catch { /* not needed */ }
    await Promise.race([wc.loadURL(pageFor(dataUrl)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), TIMEOUT_MS); })]);
    clearTimeout(timer); timer = null;
    await new Promise((r) => setTimeout(r, 250));
    let img = await Promise.race([wc.capturePage(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), TIMEOUT_MS); })]);
    clearTimeout(timer); timer = null;
    if ((!img || img.isEmpty()) && last && !last.isEmpty()) img = last;
    if (!img || img.isEmpty()) throw new Error('empty');
    const sz = img.getSize();
    if (sz.width !== LOGO_W || sz.height !== LOGO_H) img = img.resize({ width: LOGO_W, height: LOGO_H, quality: 'best' });
    const out = img.toPNG();
    const h = png.header(out);
    if (!h || h.width !== LOGO_W || h.height !== LOGO_H) throw new Error('bad size');
    // Re-encode as plain 8-bit RGBA so GRUB can always read it.
    const dec = png.decode(out);
    if (tooFaint(dec.rgba, o.bg || '#0e1b33', LOGO_W)) throw new Error('faint');
    result = png.encode(LOGO_W, LOGO_H, dec.rgba, 4);
  } catch (e) {
    result = null;
    if (typeof o.log === 'function') o.log(String((e && e.message) || 'error').slice(0, 20));
  } finally {
    clearTimeout(timer);
    if (win) { try { win.destroy(); } catch { /* ignore */ } }
  }
  if (memo.size > 8) memo.clear();
  memo.set(key, result);
  return result;
}

module.exports = { LOGO_W, LOGO_H, chooseLogo, isTmLogo, logoDataUrl, pageFor, tooFaint, renderLogo };
