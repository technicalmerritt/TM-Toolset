'use strict';

// Scam recovery: the "Scam check report" as one self-contained HTML page, for
// pdf.js to print. Pages 1 to 3 of the approved sample (release 1); page 4,
// the facts for the bank or the police, is release 2 and is never printed.
//
// Built in MAIN from engine.reportData (report-model.buildReport), so the
// customer's name, the PC facts and the job folder never pass through the
// renderer on their way into the PDF.
//
// Rules:
//   - Every value is escaped with esc(), numbers included. Nothing from the
//     report data is ever put in as markup.
//   - The page starts with its own strict CSP (no scripts, no network, data:
//     images only, the inline <style> below). The PDF window also has
//     JavaScript switched off and blocks every request but the page itself.
//   - Ink colours only, so it prints in black and white; a result is told by
//     its words, never by colour alone.
//   - System fonts only: the PDF window has no network.
//   - The report model's internals (syncro, plan, problems, tiles) are never
//     printed.

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';
const PAGE_HEAD = '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' + CSP;
const LOGO_DATA_RE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const DEFAULT_BRAND = 'Technical Merritt Computer Services';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const arr = (v) => (Array.isArray(v) ? v : []);

/** Escape any value for HTML text or a quoted attribute. null/undefined become ''. */
function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const CSS = [
  '@page { size: A4; margin: 14mm; }',
  '* { box-sizing: border-box; }',
  'html, body { margin: 0; padding: 0; background: #fff; color: #111; }',
  'body { font-family: "Segoe UI", Arial, sans-serif; font-size: 12pt; line-height: 1.45; }',
  'body.large { font-size: 14pt; }',
  '.page { display: block; }',
  '.page + .page { page-break-before: always; break-before: page; }',
  '.page > * + * { margin-top: 12pt; }',
  'header.top { display: flex; align-items: center; justify-content: space-between; gap: 12pt; border-bottom: 2.5pt solid #111; padding-bottom: 8pt; }',
  'header.top img { height: 30pt; width: auto; max-width: 200pt; }',
  'header.top .brand { font-weight: 700; font-size: 1.1em; }',
  'header.top .meta { text-align: right; font-size: 0.85em; color: #333; }',
  '.draft { border: 1.5pt solid #111; padding: 6pt 8pt; font-weight: 600; }',
  'h1 { margin: 0; font-size: 1.75em; line-height: 1.2; font-weight: 600; }',
  'h2 { margin: 0 0 5pt; font-size: 0.9em; text-transform: uppercase; letter-spacing: 0.06em; font-weight: 700; }',
  'p { margin: 0; }',
  '.sub { color: #333; }',
  '.facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6pt 12pt; font-size: 0.95em; }',
  '.facts div { display: grid; align-content: start; }',
  '.facts span { color: #444; font-size: 0.85em; }',
  '.lead { border: 1pt solid #888; border-radius: 4pt; padding: 9pt 11pt; }',
  '.lead p + p { margin-top: 4pt; }',
  '.box { border: 1pt solid #888; border-radius: 4pt; padding: 9pt 11pt; }',
  '.box ul { margin: 4pt 0 0; padding-left: 16pt; }',
  'ol.todo { list-style: none; margin: 0; padding: 0; display: grid; gap: 7pt; counter-reset: t; }',
  'ol.todo li { counter-increment: t; display: grid; grid-template-columns: 24pt minmax(0, 1fr); gap: 9pt; border: 1pt solid #888; border-radius: 4pt; padding: 8pt 10pt; page-break-inside: avoid; break-inside: avoid; }',
  'ol.todo li::before { content: counter(t); width: 22pt; height: 22pt; border-radius: 50%; background: #111; color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 0.9em; }',
  'ol.todo li > div { display: grid; gap: 2pt; }',
  'ol.todo b { font-size: 1.05em; }',
  'ol.todo .num { font-size: 1.35em; font-weight: 700; font-variant-numeric: tabular-nums; }',
  '.ref { display: flex; gap: 6pt; align-items: flex-end; font-size: 0.85em; color: #333; margin-top: 3pt; }',
  '.ref i { flex: 1; border-bottom: 1pt solid #333; height: 13pt; min-width: 60pt; }',
  '.small { font-size: 0.85em; color: #333; }',
  '.warnbox { border: 2pt solid #111; border-radius: 4pt; padding: 8pt 10pt; page-break-inside: avoid; break-inside: avoid; }',
  '.told { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10pt; }',
  '.told > div { border: 1pt solid #888; border-radius: 4pt; padding: 8pt 10pt; display: grid; gap: 4pt; align-content: start; }',
  'table { width: 100%; border-collapse: collapse; font-size: 0.95em; }',
  'th { text-align: left; font-weight: 700; border-bottom: 1pt solid #111; padding: 4pt; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.05em; }',
  'td { border-bottom: 1pt solid #bbb; padding: 5pt 4pt; vertical-align: top; }',
  'td.when { white-space: nowrap; font-variant-numeric: tabular-nums; }',
  'td.res { font-weight: 600; }',
  'tr { page-break-inside: avoid; break-inside: avoid; }',
  'ol.n, ul.n { margin: 0; padding-left: 18pt; display: grid; gap: 3pt; }',
  '.disc { font-size: 0.9em; color: #333; border-top: 1pt solid #888; padding-top: 8pt; }',
  '.disc p + p { margin-top: 4pt; }',
  '.sign { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20pt; font-size: 0.9em; color: #333; margin-top: 24pt; }',
  '.sign div { border-top: 1pt solid #333; padding-top: 3pt; }',
  '.cards2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10pt; page-break-inside: avoid; break-inside: avoid; }',
  '.cut { border: 1.5pt dashed #333; border-radius: 6pt; padding: 10pt 12pt; display: grid; gap: 4pt; align-content: start; }',
  '.cut .scis { font-size: 0.8em; color: #333; }',
  '.cut .ct { font-weight: 700; font-size: 1.15em; border-bottom: 2pt solid #111; padding-bottom: 4pt; }',
  '.cut .write { border-bottom: 1pt solid #333; height: 22pt; }',
].join('\n');

const p = (text, cls) => (isStr(text) && text ? '<p' + (cls ? ' class="' + esc(cls) + '"' : '') + '>' + esc(text) + '</p>' : '');
const sentences = (block) => arr(isObj(block) ? block.sentences : null).filter((s) => isObj(s) && isStr(s.text)).map((s) => s.text);
const list = (items, cls) => {
  const xs = arr(items).filter((x) => isStr(x) && x);
  return xs.length ? '<' + (cls === 'ol' ? 'ol' : 'ul') + ' class="n">' + xs.map((x) => '<li>' + esc(x) + '</li>').join('') + '</' + (cls === 'ol' ? 'ol' : 'ul') + '>' : '';
};

function header(meta, branding) {
  const name = isObj(branding) && isStr(branding.name) && branding.name ? branding.name : DEFAULT_BRAND;
  const logo = isObj(branding) && isStr(branding.logo) && LOGO_DATA_RE.test(branding.logo) ? branding.logo : '';
  const mark = logo ? '<img src="' + esc(logo) + '" alt="' + esc(name) + '">' : '<span class="brand">' + esc(name) + '</span>';
  const lines = [meta.jobLabel, meta.technician].filter((x) => isStr(x) && x).map(esc).join('<br>');
  return '<header class="top">' + mark + '<div class="meta">' + lines + '</div></header>';
}

function draftBand(meta) {
  if (meta.draft !== true) return '';
  const why = arr(meta.draftWhy).filter(isStr).join(' ');
  return '<div class="draft">' + esc('Draft: ' + (why || 'this report was made before the job was finished.')) + '</div>';
}

function page1(d, branding) {
  const meta = isObj(d.meta) ? d.meta : {};
  const pg = isObj(d.page1) ? d.page1 : {};
  const out = [];
  out.push(header(meta, branding));
  out.push(draftBand(meta));
  out.push('<div><h1>' + esc(meta.title || 'Scam check report') + '</h1>' + p(meta.subtitle, 'sub') + '</div>');
  const facts = arr(pg.facts).filter((f) => isObj(f) && isStr(f.label) && f.value !== null && f.value !== undefined);
  if (facts.length) out.push('<div class="facts">' + facts.map((f) => '<div><span>' + esc(f.label) + '</span>' + esc(f.value) + '</div>').join('') + '</div>');
  const short = sentences(pg.inShort);
  if (short.length) out.push('<div class="lead"><p><b>' + esc((isObj(pg.inShort) && pg.inShort.title) || 'In short') + ':</b> ' + esc(short.join(' ')) + '</p></div>');

  const rb = isObj(pg.reinstall) ? pg.reinstall : null;
  if (rb) {
    const reasons = arr(rb.reasons).filter((r) => isObj(r) && isStr(r.text)).map((r) => r.text);
    const ov = isObj(rb.override) && isStr(rb.override.text) ? rb.override.text : '';
    out.push('<div class="box"><p><b>' + esc(rb.title || '') + '</b></p>' + p(rb.text) + list(reasons) + p(ov, 'small') + '</div>');
  }
  const wu = isObj(pg.windowsUpdates) ? pg.windowsUpdates : null;
  if (wu) out.push('<div class="box"><p><b>' + esc(wu.title || '') + '</b></p>' + p(wu.text) + '</div>');

  const steps = isObj(pg.steps) ? arr(pg.steps.items) : [];
  if (steps.length) {
    const lis = steps.filter(isObj).map((s) => '<li><div><b>' + esc(s.title || '') + '</b>'
      + (isStr(s.bigNumber) && s.bigNumber ? '<span class="num">' + esc(s.bigNumber) + '</span>' : '')
      + (isStr(s.body) && s.body ? '<span>' + esc(s.body) + '</span>' : '')
      + (s.wantsReference === true ? '<span class="ref">' + esc('Reference they gave you') + ' <i></i></span>' : '')
      + '</div></li>').join('');
    out.push('<div><h2>' + esc((pg.steps && pg.steps.title) || 'What to do now') + '</h2><ol class="todo">' + lis
      + (isObj(pg.bankReminder) ? '<li><div><b>' + esc(pg.bankReminder.title || '') + '</b>'
        + (isStr(pg.bankReminder.bigNumber) && pg.bankReminder.bigNumber ? '<span class="num">' + esc(pg.bankReminder.bigNumber) + '</span>' : '')
        + (isStr(pg.bankReminder.body) ? '<span>' + esc(pg.bankReminder.body) + '</span>' : '') + '</div></li>' : '')
      + '</ol>' + (isObj(pg.steps) ? p(pg.steps.generalInformation, 'small') : '') + '</div>');
  }
  const w = isObj(pg.warning) ? pg.warning : null;
  if (w && (isStr(w.lead) || isStr(w.body))) out.push('<div class="warnbox"><p><b>' + esc(w.lead || '') + '</b> ' + esc(w.body || '') + '</p></div>');
  return '<section class="page" data-page="1">' + out.join('') + '</section>';
}

function page2(d) {
  const pg = isObj(d.page2) ? d.page2 : {};
  const out = [];
  const told = sentences(pg.youToldUs);
  const recs = sentences(pg.pcRecords);
  out.push('<h1>' + esc(pg.title || 'What we found') + '</h1>');
  out.push('<div class="told"><div><h2>' + esc((pg.youToldUs && pg.youToldUs.title) || 'You told us') + '</h2>' + p(told.join(' ') || 'Nothing was noted.')
    + '</div><div><h2>' + esc((pg.pcRecords && pg.pcRecords.title) || 'The computer\'s own records show') + '</h2>' + p(recs.join(' ')) + '</div></div>');
  const t = isObj(pg.table) ? pg.table : null;
  const rows = t ? arr(t.rows).filter(isObj) : [];
  if (t) {
    const cols = arr(t.columns).filter(isStr);
    const head = (cols.length === 3 ? cols : ['When', 'What', 'Result']).map((c) => '<th>' + esc(c) + '</th>').join('');
    const body = rows.map((r) => {
      const when = isObj(r.when) ? r.when.text : '';
      const res = isObj(r.result) ? r.result : {};
      return '<tr><td class="when">' + esc(when) + '</td><td>' + esc(r.what) + '</td><td class="res">' + esc(res.text || '') + '</td></tr>';
    }).join('');
    out.push('<div><h2>' + esc(t.title || 'What we found and what we did') + '</h2><table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>');
  }
  const rt = isObj(pg.remoteTools) ? pg.remoteTools : null;
  if (rt) {
    const items = arr(rt.items).filter((x) => isObj(x) && isStr(x.text)).map((x) => x.text);
    out.push('<div><h2>' + esc(rt.title || '') + '</h2>' + p(items.join(' ')) + '</div>');
  }
  const cnc = isObj(pg.couldNotCheck) ? pg.couldNotCheck : null;
  if (cnc) {
    const items = arr(cnc.items).filter((x) => isObj(x) && isStr(x.text)).map((x) => x.text);
    out.push('<div><h2>' + esc(cnc.title || '') + '</h2>' + p(items.join(' ')) + '</div>');
  }
  const disc = arr(pg.disclaimer).filter(isStr);
  if (disc.length) out.push('<div class="disc">' + disc.map((x) => p(x)).join('') + '</div>');
  const sigs = arr(pg.signatures).filter((s) => isObj(s) && isStr(s.label));
  out.push('<div class="sign">' + (sigs.length ? sigs : [{ label: 'Technician' }, { label: 'Customer' }]).map((s) => '<div>' + esc(s.label) + (isStr(s.name) && s.name ? ': ' + esc(s.name) : '') + '</div>').join('') + '</div>');
  return '<section class="page" data-page="2">' + out.join('') + '</section>';
}

function card(c) {
  if (!isObj(c)) return '';
  const lines = arr(c.lines).filter(isStr);
  const write = arr(c.writeIn).filter(isStr).map((l) => p(l) + '<div class="write"></div>').join('');
  return '<div class="cut"><span class="scis">' + esc('Cut here: ' + (c.cutLabel || '')) + '</span><span class="ct">' + esc(c.title || '') + '</span>'
    + write + lines.map((l) => p(l)).join('') + (isStr(c.footer) && c.footer ? p(c.footer, 'small') : '') + '</div>';
}

function page3(d, showCards) {
  const pg = isObj(d.page3) ? d.page3 : {};
  const out = [];
  const how = isObj(pg.howItWorks) ? pg.howItWorks : null;
  out.push('<div><h2>' + esc('How this scam works') + '</h2><h1>' + esc((how && how.title) || 'How this kind of scam works') + '</h1></div>');
  if (how) out.push(list(how.steps, 'ol'));
  const spot = arr(pg.howToSpot).filter(isStr);
  const next = arr(pg.nextTime).filter(isStr);
  if (spot.length || next.length) out.push('<div class="told"><div><h2>' + esc('How to spot it') + '</h2>' + list(spot) + '</div><div><h2>' + esc('Next time') + '</h2>' + list(next) + '</div></div>');
  const also = arr(pg.alsoForThisScam).filter(isStr);
  if (also.length) out.push('<div><h2>' + esc('Also for this scam') + '</h2>' + list(also) + '</div>');
  const sp = isObj(pg.safePhrase) ? pg.safePhrase : null;
  if (showCards && sp && sp.include !== false && isObj(sp.walletCard) && isObj(sp.homeCard)) {
    out.push('<div><h2>' + esc('One more thing: a family safe phrase') + '</h2>' + p(sp.intro) + '</div>');
    out.push('<div class="cards2">' + card(sp.walletCard) + card(sp.homeCard) + '</div>');
  }
  return '<section class="page" data-page="3">' + out.join('') + '</section>';
}

/**
 * The whole page. `data` is engine.reportData's data; `opts`:
 *   branding   { name, logo }  logo is a data: image (the TM mark from logo-light.svg, or the shop's own)
 *   safePhraseCards  false leaves the two cards off page 3 (page 3 itself is always printed)
 * @returns {string}
 */
function buildHtml(data, opts) {
  const d = isObj(data) ? data : {};
  const o = isObj(opts) ? opts : {};
  const meta = isObj(d.meta) ? d.meta : {};
  const showCards = o.safePhraseCards !== false;
  const body = page1(d, o.branding) + page2(d) + page3(d, showCards);
  return PAGE_HEAD + '<title>' + esc(meta.title || 'Scam check report') + '</title><style>' + CSS + '</style></head><body' + (meta.largePrint === true ? ' class="large"' : '') + '>' + body + '</body></html>';
}

// ---------------------------------------------------------------------------
// The two handouts from the library view (no customer data in either)
// ---------------------------------------------------------------------------

function brandHeader(title, branding) {
  return header({ jobLabel: title, technician: null }, branding);
}

/** The safe phrase cards on their own A4 page: the intro, the rules and both cards to cut out. */
function buildCardsHtml(sp, opts) {
  const o = isObj(opts) ? opts : {};
  const s = isObj(sp) ? sp : {};
  const body = '<section class="page">' + brandHeader('Family safe phrase', o.branding)
    + '<div><h1>' + esc('A family safe phrase') + '</h1>' + p(s.intro, 'sub') + '</div>'
    + (arr(s.rules).filter(isStr).length ? '<div class="box">' + list(s.rules) + '</div>' : '')
    + '<div class="cards2">' + card(s.walletCard) + card(s.homeCard) + '</div></section>';
  return PAGE_HEAD + '<title>' + esc('Safe phrase cards') + '</title><style>' + CSS + '</style></head><body>' + body + '</body></html>';
}

/** The ten habits that stop scams, as one A4 handout. items: [{ rank, habit }]. */
function buildTopTenHtml(items, opts) {
  const o = isObj(opts) ? opts : {};
  const xs = arr(items).filter((x) => isObj(x) && isStr(x.habit)).sort((a, b) => (Number(a.rank) || 0) - (Number(b.rank) || 0));
  const lis = xs.map((x) => '<li><div><span>' + esc(x.habit) + '</span></div></li>').join('');
  const body = '<section class="page">' + brandHeader('Ten habits that stop scams', o.branding)
    + '<div><h1>' + esc('Ten habits that stop scams') + '</h1></div>'
    + '<ol class="todo">' + lis + '</ol></section>';
  return PAGE_HEAD + '<title>' + esc('Ten habits that stop scams') + '</title><style>' + CSS + '</style></head><body>' + body + '</body></html>';
}

module.exports = { buildHtml, buildCardsHtml, buildTopTenHtml, esc, PAGE_HEAD, LOGO_DATA_RE, DEFAULT_BRAND };
