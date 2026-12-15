'use strict';

// Shape checks for the white-label theme (Settings → Branding) before it is
// written to tools.json or handed back to the page. The logo ends up inside
// the customer report, which is saved as a standalone HTML file and posted to
// Syncro, so only values the app itself can produce are kept: a bundled logo
// file name, or an image data URL made by the logo picker.

// Same rule as the customer handout PDF (parts/pcb-builds.js).
const LOGO_DATA_RE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const LOGO_FILE_RE = /^logo-[a-z0-9-]+\.svg$/;
const ICON_DATA_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_DATA_URL = 3000000; // the picker refuses files over 2 MB (about 2.8 million characters as base64)

function isLogoData(v) { return typeof v === 'string' && v.length < MAX_DATA_URL && LOGO_DATA_RE.test(v); }
function isLogoFile(v) { return typeof v === 'string' && v.length <= 60 && LOGO_FILE_RE.test(v); }

function cleanLogo(v) { return isLogoData(v) || isLogoFile(v) ? v : ''; }

// '' or 'default' = the TM icon, 'oaklands' = the bundled preset icon, or the
// PNG data URL made by the icon picker. Anything else falls back to the default.
function cleanAppIcon(v) {
  if (v === 'default' || v === 'oaklands') return v;
  if (typeof v === 'string' && v.length < MAX_DATA_URL && ICON_DATA_RE.test(v)) return v;
  return '';
}

// Returns a theme holding only known, valid fields, or null when there is no
// theme. A colour that is not #rrggbb is left out, so the page uses its default.
function cleanTheme(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const out = {
    brand: typeof t.brand === 'string' ? t.brand.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80) : '',
    logo: cleanLogo(t.logo),
    appIcon: cleanAppIcon(t.appIcon),
  };
  if (typeof t.accent === 'string' && HEX_RE.test(t.accent)) out.accent = t.accent;
  if (typeof t.bg === 'string' && HEX_RE.test(t.bg)) out.bg = t.bg;
  return out;
}

module.exports = { cleanTheme, cleanLogo, cleanAppIcon, isLogoData, isLogoFile, LOGO_DATA_RE };
