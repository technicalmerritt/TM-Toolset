'use strict';
// The branded Ventoy boot menu (approved design, 1024 x 768): a GRUB gfxmenu theme in
// <stick>\ventoy\theme\tm\ and the ventoy.json keys that switch it on. Pure Node, so
// it can be tested without Electron; main.js renders the logo PNG and writes the files.
//
// GRUB is unforgiving: an unknown property, a missing file or a stray quote makes the
// whole theme fail and Ventoy falls back to its plain text menu. So everything written
// here comes from a fixed template, every text is cut down to plain ASCII without
// quotes, backslashes, braces, % or @ (GRUB labels are printf templates, and "@@NAME"
// reads a GRUB variable), and every file the theme names is produced by build().
//
// References: ventoy.net plugin_theme / plugin_menuclass / plugin_menutip, Ventoy's own
// default theme.txt, and the GRUB gfxmenu theme reference.

const fs = require('node:fs');
const path = require('node:path');
const png = require('./png-lite');

const THEME_DIR = '/ventoy/theme/tm';           // on the stick, from its root
const SEARCH_ROOT = '/TM-Boot';                  // same as stick.js
const ASSETS = path.join(__dirname, 'theme-assets');
const W = 1024; const H = 768;

const DEFAULT_BG = '#0e1b33';
const DEFAULT_ACCENT = '#f26419';
const LIGHT = '#f3f3f4';                         // normal text
const DARK = '#16202e';                          // text on the accent
const DEFAULT_BRAND = 'Technical Merritt Computer Services';
const WINDOWS_TIP = 'Installs Windows. Nothing is erased until you choose a drive in Setup.';
const NO_NAME_TITLE = 'Boot menu';
const FONTS_LICENCE = 'FONTS-LICENSE.txt';         // copied next to the fonts on every stick

// The GRUB fonts in theme-assets (grub-mkfont, printable ASCII only). Ventoy draws its
// tip line and its version line with labels that ask for the font "Unknown Regular 16",
// which is the name of Ventoy's own Unifont: GRUB returns the most recently loaded font
// with a matching name, so label-16.pf2 is DejaVu Sans 16 under that name and the tip
// is drawn in DejaVu instead of Unifont (seen when booted in real Ventoy 1.1.19).
// Characters it lacks still come from Ventoy's Unifont. Kept last, so it is also the
// fallback for any font name that is not loaded.
const FONTS = [
  { file: 'dejavu-sans-12.pf2', name: 'DejaVu Sans Regular 12' },
  { file: 'dejavu-sans-14.pf2', name: 'DejaVu Sans Regular 14' },
  { file: 'dejavu-sans-18.pf2', name: 'DejaVu Sans Regular 18' },
  { file: 'dejavu-sans-bold-18.pf2', name: 'DejaVu Sans Bold 18' },
  { file: 'dejavu-sans-mono-16.pf2', name: 'DejaVu Sans Mono Regular 16' },
  { file: 'label-16.pf2', name: 'Unknown Regular 16' },
];
// term: GRUB's command line and Ventoy's text screens (F5 tools, checksums). It must be
// a fixed-width font: without one GRUB lays the fallback DejaVu Sans out in wide cells.
const F = { small: FONTS[0].name, count: FONTS[1].name, item: FONTS[2].name, sel: FONTS[3].name, term: FONTS[4].name, tip: FONTS[5].name };

// Icon classes (icons/<class>.png). Catalogue ids map onto them; anything else is 'tool'.
const ICONS = ['windows', 'memtest', 'rescue', 'disk', 'linux', 'wipe', 'tool'];
const TOOL_ICON = { memtest: 'memtest', hirens: 'rescue', systemrescue: 'rescue', rescuezilla: 'disk', clonezilla: 'disk', gparted: 'disk', shredos: 'wipe', mint: 'linux', win10: 'windows', windows: 'windows' };
const iconFor = (id) => TOOL_ICON[id] || 'tool';

// ---------------------------------------------------------------------------
// Text and colours

// Plain printable ASCII for theme.txt and ventoy.json (accents are dropped from
// letters first, so an accented e becomes a plain e). Quotes and backslashes would end
// or escape a GRUB string, braces end a block, % is a printf conversion in a GRUB label
// and @ starts Ventoy's special labels.
function clean(s, max) {
  return String(s == null ? '' : s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]+/g, ' ').replace(/["\\%@{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 70).trim();
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
function lum(h) {
  const [r, g, b] = rgb(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

// The colours used, from the white-label theme. The background is the theme's only
// when white text reads well on it (7:1); otherwise the navy of the approved design.
// The accent fills the selected row, the rule, the countdown bar and the scroll thumb,
// so a dark accent (fine in an app with a light background) is lightened until it
// stands out from the menu's dark background (3:1).
const ACCENT_MIN = 3;
function palette(theme) {
  const t = theme || {};
  const bg = typeof t.bg === 'string' && HEX.test(t.bg) && contrast(LIGHT, t.bg) >= 7 ? t.bg.toLowerCase() : DEFAULT_BG;
  let accent = typeof t.accent === 'string' && HEX.test(t.accent) ? t.accent.toLowerCase() : DEFAULT_ACCENT;
  for (let i = 0; i < 12 && contrast(accent, bg) < ACCENT_MIN; i++) accent = mix(accent, '#ffffff', 0.15);
  const selText = contrast(DARK, accent) >= contrast(LIGHT, accent) ? DARK : LIGHT;
  const navy = bg === DEFAULT_BG;
  let tip = accent === DEFAULT_ACCENT ? '#ffb58a' : mix(accent, '#ffffff', 0.45);
  for (let i = 0; i < 6 && contrast(tip, bg) < 4.5; i++) tip = mix(tip, '#ffffff', 0.3);
  return {
    bg, accent, selText, tip, text: LIGHT,
    top: navy ? '#13254a' : hex(rgb(bg).map((v) => v * 1.35 + 3)),
    bottom: navy ? '#0b1529' : hex(rgb(bg).map((v) => v * 0.8)),
    track: navy ? '#22345a' : mix(bg, LIGHT, 0.12),
    count: navy ? '#c9d3e3' : mix(bg, LIGHT, 0.8),
    keys: navy ? '#5b6b86' : mix(bg, LIGHT, 0.35),
    foot: navy ? '#aab6ca' : mix(bg, LIGHT, 0.68),
    ver: navy ? '#4d5d79' : mix(bg, LIGHT, 0.28),
  };
}

// ---------------------------------------------------------------------------
// Pixmaps

function solid(w, h, color, alpha) {
  const [r, g, b] = rgb(color);
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = alpha == null ? 255 : alpha; }
  return px;
}

// Coverage (0..1) of pixel (x, y) by a quarter circle of radius r whose centre is (cx, cy).
function cover(x, y, cx, cy, r) {
  let n = 0;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const dx = x + (i + 0.5) / 4 - cx; const dy = y + (j + 0.5) / 4 - cy;
    if (dx * dx + dy * dy <= r * r) n++;
  }
  return n / 16;
}

// The nine slices of a GRUB box (nw n ne e se s sw w c) in one colour with rounded
// corners of radius r. `lw` is the width of the left-hand slices (nw, w, sw): GRUB
// places the menu icons that far in from the left of the highlight.
function boxSlices(prefix, color, r, lw, alpha) {
  const a = alpha == null ? 255 : alpha;
  const corner = (w, h, cx, cy, cornerBox) => {
    const px = solid(w, h, color, a);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!cornerBox(x, y)) continue;
      px[(y * w + x) * 4 + 3] = Math.round(a * cover(x, y, cx, cy, r));
    }
    return png.encode(w, h, px, 4);
  };
  const L = Math.max(r, lw || r);
  return [
    { rel: prefix + 'nw.png', buf: corner(L, r, r, r, (x, y) => x < r && y < r) },
    { rel: prefix + 'ne.png', buf: corner(r, r, 0, r, () => true) },
    { rel: prefix + 'se.png', buf: corner(r, r, 0, 0, () => true) },
    { rel: prefix + 'sw.png', buf: corner(L, r, r, 0, (x) => x < r) },
    { rel: prefix + 'n.png', buf: png.encode(1, r, solid(1, r, color, a), 4) },
    { rel: prefix + 'e.png', buf: png.encode(r, 1, solid(r, 1, color, a), 4) },
    { rel: prefix + 's.png', buf: png.encode(1, r, solid(1, r, color, a), 4) },
    { rel: prefix + 'w.png', buf: png.encode(L, 1, solid(L, 1, color, a), 4) },
    { rel: prefix + 'c.png', buf: png.encode(1, 1, solid(1, 1, color, a), 4) },
  ];
}

// A thin rounded bar (6 px, radius 3) drawn as the bottom band of a GRUB box that is
// BAR_BOX px tall: the top slices are see-through above the band, so the box's content
// height is 0 and only the band shows.
const BAR_BOX = 28; const BAR_H = 6; const BAR_R = 3;
function barSlices(prefix, color) {
  const top = BAR_BOX - BAR_R;                 // height of nw, n, ne
  const band0 = BAR_BOX - BAR_H;               // first row of the band
  const make = (w, h, fill) => {
    const px = Buffer.alloc(w * h * 4);
    const [r, g, b] = rgb(color);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = fill(x, y);
      if (!a) continue;
      const o = (y * w + x) * 4; px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = Math.round(255 * a);
    }
    return png.encode(w, h, px, 4);
  };
  const R = BAR_R;
  return [
    { rel: prefix + 'nw.png', buf: make(R, top, (x, y) => (y < band0 ? 0 : cover(x, y - band0, R, R, R))) },
    { rel: prefix + 'ne.png', buf: make(R, top, (x, y) => (y < band0 ? 0 : cover(x, y - band0, 0, R, R))) },
    { rel: prefix + 'se.png', buf: make(R, R, (x, y) => cover(x, y, 0, 0, R)) },
    { rel: prefix + 'sw.png', buf: make(R, R, (x, y) => cover(x, y, R, 0, R)) },
    { rel: prefix + 'n.png', buf: make(1, top, (x, y) => (y < band0 ? 0 : 1)) },
    { rel: prefix + 'e.png', buf: make(R, 1, () => 1) },
    { rel: prefix + 's.png', buf: make(1, R, () => 1) },
    { rel: prefix + 'w.png', buf: make(R, 1, () => 1) },
    { rel: prefix + 'c.png', buf: make(1, 1, () => 1) },
  ];
}

// Full-screen background: the design's vertical gradient (top, bg at 45%, bottom).
function background(p) {
  const stops = [[0, p.top], [0.45, p.bg], [1, p.bottom]];
  const px = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    const k = t <= stops[1][0] ? 0 : 1;
    const c = rgb(mix(stops[k][1], stops[k + 1][1], (t - stops[k][0]) / (stops[k + 1][0] - stops[k][0])));
    for (let x = 0; x < W; x++) { const o = (y * W + x) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; }
  }
  return png.encode(W, H, px, 3);
}

// The committed icons are drawn in LIGHT with details in the default accent. Each pixel
// is a blend of those two, so it is split into the two and the accent part recoloured.
function recolourIcon(buf, accent) {
  if (!accent || accent === DEFAULT_ACCENT) return buf;
  const img = png.decode(buf);
  const w = rgb(LIGHT); const o = rgb(DEFAULT_ACCENT); const n = rgb(accent);
  // Least squares for c = a*w + b*o.
  const ww = w.reduce((s, v) => s + v * v, 0); const oo = o.reduce((s, v) => s + v * v, 0); const wo = w.reduce((s, v, i) => s + v * o[i], 0);
  const det = ww * oo - wo * wo;
  const px = img.rgba;
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    const c = [px[i], px[i + 1], px[i + 2]];
    const cw = c.reduce((s, v, k) => s + v * w[k], 0); const co = c.reduce((s, v, k) => s + v * o[k], 0);
    let a = (cw * oo - co * wo) / det; let b = (co * ww - cw * wo) / det;
    a = Math.max(0, a); b = Math.max(0, b);
    for (let k = 0; k < 3; k++) px[i + k] = Math.max(0, Math.min(255, Math.round(a * w[k] + b * n[k])));
  }
  return png.encode(img.width, img.height, px, 4);
}

// ---------------------------------------------------------------------------
// theme.txt

function themeTxt(p, o) {
  const L = [];
  const label = (x, y, w, h, text, font, color, align, id) => {
    L.push('+ label {', '  left = ' + x, '  top = ' + y, '  width = ' + w, '  height = ' + h);
    if (id) L.push('  id = "' + id + '"');
    L.push('  text = "' + text + '"', '  font = "' + font + '"', '  color = "' + color + '"', '  align = "' + align + '"', '}', '');
  };
  L.push('# TM Toolset boot menu for Ventoy (1024 x 768). Written by TM Toolset; it is', '# rewritten each time the stick is made or its menu is updated.', '');
  L.push('title-text: " "', 'desktop-image: "background.png"', 'desktop-image-scale-method: "stretch"', 'desktop-color: "' + p.bg + '"',
    'message-color: "' + p.text + '"', 'message-bg-color: "' + p.bg + '"', 'terminal-font: "' + F.term + '"',
    'menu-tip-left: "164"', 'menu-tip-top: "624"', 'menu-tip-color: "' + p.tip + '"', '');
  if (o.logo) L.push('+ image {', '  left = 342', '  top = 62', '  width = 340', '  height = 71', '  file = "logo.png"', '}', '');
  else if (o.title) label(152, 84, 720, 26, o.title, F.sel, p.text, 'center');
  L.push('+ image {', '  left = 152', '  top = 158', '  width = 720', '  height = 2', '  file = "rule.png"', '}', '');
  L.push('+ boot_menu {', '  left = 152', '  top = 182', '  width = 720', '  height = 364',
    '  item_font = "' + F.item + '"', '  selected_item_font = "' + F.sel + '"',
    '  item_color = "' + p.text + '"', '  selected_item_color = "' + p.selText + '"',
    '  icon_width = 32', '  icon_height = 32', '  item_icon_space = 12',
    '  item_height = 32', '  item_padding = 0', '  item_spacing = 12',
    '  item_pixmap_style = "item_*.png"', '  selected_item_pixmap_style = "select_*.png"',
    '  scrollbar = true', '  scrollbar_width = 6', '  scrollbar_slice = "center"', '  scrollbar_left_pad = 6', '  scrollbar_thumb = "slider_*.png"', '}', '');
  // Countdown, only while there is one: the bar, then GRUB's own wording under it (a
  // second timeout bar with see-through pixmaps, so the text hides with the bar). GRUB
  // makes a progress bar at least 28 px tall, so the bar's pixmaps are see-through
  // except for a 6 px band at the bottom: it shows at 568 to 573.
  L.push('+ progress_bar {', '  id = "__timeout__"', '  left = 152', '  top = 546', '  width = 720', '  height = 28',
    '  fg_color = "' + p.accent + '"', '  bg_color = "' + p.track + '"', '  border_color = "' + p.track + '"',
    '  bar_style = "bar_*.png"', '  highlight_style = "hl_*.png"', '  highlight_overlay = "true"', '}', '');
  L.push('+ progress_bar {', '  id = "__timeout__"', '  left = 152', '  top = 575', '  width = 720', '  height = 28',
    '  text = "@TIMEOUT_NOTIFICATION_LONG@"', '  font = "' + F.count + '"', '  text_color = "' + p.count + '"',
    '  bar_style = "item_*.png"', '  highlight_style = "item_*.png"', '  highlight_overlay = "true"', '}', '');
  // Ventoy's own status labels (they show only while the mode is switched on).
  // Left edges line up with the tip line (164), which Ventoy always draws left-aligned.
  label(164, 652, 176, 18, '@VTOY_MEM_DISK@', F.count, p.tip, 'left');
  label(340, 652, 176, 18, '@VTOY_ISO_RAW@', F.count, p.tip, 'left');
  label(516, 652, 176, 18, '@VTOY_GRUB2_MODE@', F.count, p.tip, 'left');
  label(692, 652, 180, 18, '@VTOY_WIMBOOT_MODE@', F.count, p.tip, 'left');
  label(744, 24, 260, 18, '@VTOY_ISO_UEFI_DRV@', F.count, p.tip, 'left');
  label(0, 684, W, 16, '@VTOY_HOTKEY_TIP@', F.small, p.keys, 'center');
  if (o.footer) label(0, 710, W, 18, o.footer, F.count, p.foot, 'center');
  return L.join('\n');
}

// ---------------------------------------------------------------------------
// ventoy.json keys

const stem = (f) => String(f).replace(/\.iso$/i, '');
const RESCUE_TIP = 'Starts TM Toolset and your tools from this stick.';

// `menu` is what main.js builds for ventoy.json: [{ file, dir: 'Tools' | undefined, id }].
function jsonKeys(p, menu) {
  const items = (Array.isArray(menu) ? menu : []).filter((m) => m && typeof m.file === 'string' && clean(m.file, 200) === m.file);
  const tools = items.filter((m) => m.dir === 'Tools');
  const rescue = items.filter((m) => m.dir === 'Rescue');
  const wins = items.filter((m) => m.dir !== 'Tools' && m.dir !== 'Rescue');
  const cls = [];
  // A key matches anywhere in a file name, so one that is also part of another entry's
  // name is left out (that tool falls back to the Tools folder's icon).
  for (const t of tools) {
    if (!t.id) continue;
    const key = stem(t.file);
    if (!key || items.some((m) => m !== t && m.file.includes(key))) continue;
    cls.push({ key, class: iconFor(t.id) });
  }
  cls.push({ parent: SEARCH_ROOT + '/Windows', class: 'windows' }, { parent: SEARCH_ROOT + '/Tools', class: 'tool' },
    { dir: SEARCH_ROOT + '/Windows', class: 'windows' }, { dir: SEARCH_ROOT + '/Tools', class: 'tool' });
  // TM Rescue (only when it is on the stick, so the file is unchanged otherwise).
  if (rescue.length) cls.push({ parent: SEARCH_ROOT + '/Rescue', class: 'rescue' }, { dir: SEARCH_ROOT + '/Rescue', class: 'rescue' });
  const tips = [{ dir: SEARCH_ROOT + '/Windows', tip: WINDOWS_TIP }];
  for (const w of wins) tips.push({ image: SEARCH_ROOT + '/Windows/' + w.file, tip: WINDOWS_TIP });
  for (const t of tools) { const tip = clean(t.tip, 70); if (tip) tips.push({ image: SEARCH_ROOT + '/Tools/' + t.file, tip }); }
  for (const r of rescue) tips.push({ image: SEARCH_ROOT + '/Rescue/' + r.file, tip: RESCUE_TIP });
  return {
    theme: {
      file: THEME_DIR + '/theme.txt', gfxmode: '1024x768', display_mode: 'GUI',
      ventoy_left: '2%', ventoy_top: '96%', ventoy_color: p.ver,
      fonts: FONTS.map((f) => THEME_DIR + '/' + f.file),
    },
    menu_class: cls,
    menu_tip: { left: '164', top: '624', color: p.tip, tips },
  };
}

// ---------------------------------------------------------------------------

let assetCache = null;
function assets() {
  if (!assetCache) {
    assetCache = {
      fonts: FONTS.map((f) => ({ rel: f.file, buf: fs.readFileSync(path.join(ASSETS, f.file)) })),
      licence: { rel: FONTS_LICENCE, buf: fs.readFileSync(path.join(ASSETS, FONTS_LICENCE)) },
      icons: ICONS.map((n) => ({ name: n, buf: fs.readFileSync(path.join(ASSETS, 'icons', n + '.png')) })),
    };
  }
  return assetCache;
}

// What the boot menu shows for the shop: { title, footer }. `title` stands in for the
// logo when there is no picture; `footer` is the line at the bottom. The TM name only
// ever appears with the TM logo (as in the customer report).
function brandText(theme, tmLogo) {
  const brand = clean(theme && theme.brand, 60);
  const isTm = !brand || brand === DEFAULT_BRAND;
  if (brand) return { title: brand, footer: brand, isTm };
  return { title: tmLogo ? DEFAULT_BRAND : '', footer: tmLogo ? DEFAULT_BRAND : '', isTm };
}

// Everything for the stick. o: { theme (cleanTheme), logoPng (Buffer|null), title, footer, menu }.
// Returns { files: [{ rel, buf }] relative to THEME_DIR, json: { theme, menu_class, menu_tip }, palette }.
function build(o) {
  const opt = o || {};
  const p = palette(opt.theme);
  const logo = Buffer.isBuffer(opt.logoPng) && png.header(opt.logoPng) ? opt.logoPng : null;
  const title = clean(opt.title, 60);
  const footer = clean(opt.footer, 60);
  const a = assets();
  const files = [];
  // Never an empty header: with no picture and no name (no shop name set and the shop's
  // own logo could not be drawn), a plain heading stands in.
  files.push({ rel: 'theme.txt', buf: Buffer.from(themeTxt(p, { logo: !!logo, title: title || (logo ? '' : NO_NAME_TITLE), footer }) + '\n', 'ascii') });
  files.push({ rel: 'background.png', buf: background(p) });
  if (logo) files.push({ rel: 'logo.png', buf: logo });
  files.push({ rel: 'rule.png', buf: png.encode(720, 2, solid(720, 2, p.accent, 140), 4) });
  files.push(...boxSlices('select_', p.accent, 4, 12));
  files.push(...boxSlices('item_', p.accent, 4, 12, 0));
  files.push(...barSlices('bar_', p.track));
  files.push(...barSlices('hl_', p.accent));
  files.push(...boxSlices('slider_', p.accent, 3));
  for (const f of a.fonts) files.push(f);
  // The DejaVu / Bitstream Vera licence goes with every copy of the fonts.
  files.push(a.licence);
  for (const i of a.icons) files.push({ rel: 'icons/' + i.name + '.png', buf: recolourIcon(i.buf, p.accent) });
  return { files, json: jsonKeys(p, opt.menu), palette: p };
}

module.exports = { THEME_DIR, FONTS, FONTS_LICENCE, NO_NAME_TITLE, ICONS, TOOL_ICON, WINDOWS_TIP, DEFAULT_BG, DEFAULT_ACCENT, DEFAULT_BRAND, iconFor, clean, palette, contrast, recolourIcon, themeTxt, jsonKeys, brandText, build };
