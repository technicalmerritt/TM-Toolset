'use strict';

// Recent Problems: what the page may see of an events.ps1 result.
// events.ps1 gives the newest message of each source in full (up to 2000
// characters). The page only needs the start of it, so main hands the page this
// shortened copy. The result itself is never changed: anything in main that needs
// the full text keeps the original object.

const PAGE_TEXT = 180;

function shorten(text, max) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  // Do not leave half of a two-part character at the end.
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xD800 && c <= 0xDBFF ? max - 1 : max);
}

function forPage(data) {
  if (!data || typeof data !== 'object' || !data.sources || typeof data.sources !== 'object') return data;
  // A list of one can come back from PowerShell as the thing itself.
  const sources = Array.isArray(data.sources) ? data.sources : [data.sources];
  return Object.assign({}, data, {
    sources: sources.map((s) => (s && typeof s === 'object' ? Object.assign({}, s, { text: shorten(s.text, PAGE_TEXT) }) : s)),
  });
}

module.exports = { forPage, PAGE_TEXT };
