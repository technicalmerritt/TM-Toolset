'use strict';

// In-app supplier search for the Parts tab. Runs in the MAIN process (no CORS),
// on the technician's own connection. Shopify stores (e.g. AJ Parts) expose a
// clean JSON search; eBay is a best-effort HTML read; sites that block automated
// reads fall back to an "open on site" link in the renderer.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

const MAX_BODY = 3 * 1024 * 1024;
const bareHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
// Same site (ignoring a leading www.), https only.
function sameSite(a, b) {
  try { const x = new URL(a), y = new URL(b); return y.protocol === 'https:' && bareHost(x.hostname) === bareHost(y.hostname); } catch { return false; }
}
// Resolve a link from a supplier's own data against its site, keeping it only
// if it stays on that site over https; otherwise use the site's home page.
function pinUrl(link, root) {
  try { const u = new URL(String(link || ''), root + '/'); return sameSite(root, u.href) && !u.username && !u.password ? u.href : root; } catch { return root; }
}
async function readCapped(res, cap) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > cap) throw new Error('Response too large.');
  if (!res.body || !res.body.getReader) { const t = await res.text(); if (t.length > cap) throw new Error('Response too large.'); return t; }
  const reader = res.body.getReader(); const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length; if (n > cap) { try { reader.cancel(); } catch { /* ignore */ } throw new Error('Response too large.'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}
// Redirects are followed by hand (at most 3) and only within the same site
// over https, so a shop can't bounce main to another host or the local network.
async function getText(url, { timeoutMs = 12000, accept } = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let cur = url;
    for (let hop = 0; hop <= 3; hop++) {
      const res = await fetch(cur, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-GB,en;q=0.9', Accept: accept || 'text/html,application/json;q=0.9,*/*;q=0.8' },
        redirect: 'manual', signal: ac.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        let next = null; try { next = loc ? new URL(loc, cur).href : null; } catch { next = null; }
        if (!next || !sameSite(url, next)) return { ok: false, status: res.status, text: '' };
        cur = next; continue;
      }
      const text = await readCapped(res, MAX_BODY);
      return { ok: res.ok, status: res.status, text };
    }
    return { ok: false, status: 310, text: '' };
  } finally { clearTimeout(t); }
}

function toNum(v) { const n = Number(String(v).replace(/[^0-9.]/g, '')); return isFinite(n) && n > 0 ? n : null; }
function gbp(n) { return '£' + Number(n).toFixed(2); }
function decode(s) { return String(s || '').replace(/&#x([0-9a-f]+);/gi, (m, h) => { const n = parseInt(h, 16); return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }).replace(/&#(\d+);/g, (m, d) => { const n = Number(d); return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }).replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').trim(); }

// ---- Shopify stores (/search/suggest.json) ----
async function shopify(base, name, query, limit = 12) {
  const root = base.replace(/\/+$/, '');
  const u = root + '/search/suggest.json?q=' + encodeURIComponent(query) + '&resources[type]=product&resources[limit]=' + limit + '&resources[options][unavailable_products]=last';
  const r = await getText(u, { accept: 'application/json' });
  if (!r.ok) return { ok: false, status: r.status };
  let j; try { j = JSON.parse(r.text); } catch { return { ok: false, status: r.status }; }
  const ps = (((j.resources || {}).results || {}).products) || [];
  const items = ps.map((p) => {
    const price = toNum(p.price);
    return {
      supplier: name, title: decode(p.title), priceNum: price, price: price != null ? gbp(price) : '—',
      url: p.url ? pinUrl(p.url, root) : root,
      inStock: p.available !== false, stock: p.available === false ? 'Out of stock' : 'In stock',
      image: p.image || '',
    };
  }).filter((x) => x.title);
  return { ok: true, items };
}

// ---- WooCommerce stores (public Store API: /wp-json/wc/store/v1/products) ----
// Read-only product search every WooCommerce shop exposes to its own storefront.
// Prices come back in minor units (pence) with the shop's display tax setting.
async function woo(base, name, query, limit = 12) {
  const root = base.replace(/\/+$/, '');
  const u = root + '/wp-json/wc/store/v1/products?search=' + encodeURIComponent(query) + '&per_page=' + limit;
  const r = await getText(u, { accept: 'application/json' });
  if (!r.ok) return { ok: false, status: r.status };
  let j; try { j = JSON.parse(r.text); } catch { return { ok: false, status: r.status }; }
  if (!Array.isArray(j)) return { ok: false, status: r.status };
  const items = j.map((p) => {
    const pr = p.prices || {};
    const minor = Number.isFinite(Number(pr.currency_minor_unit)) ? Number(pr.currency_minor_unit) : 2;
    const raw = Number(pr.price);
    const price = Number.isFinite(raw) && raw > 0 && (!pr.currency_code || pr.currency_code === 'GBP') ? raw / Math.pow(10, minor) : null;
    const inStock = p.is_in_stock !== false && p.is_purchasable !== false;
    return {
      supplier: name, title: decode(p.name), priceNum: price, price: price != null ? gbp(price) : '—',
      url: typeof p.permalink === 'string' ? pinUrl(p.permalink, root) : root,
      inStock, stock: inStock ? 'In stock' : 'Out of stock',
      image: (p.images && p.images[0] && p.images[0].thumbnail) || '',
    };
  }).filter((x) => x.title);
  return { ok: true, items };
}

// Main only fetches live prices from these shop hosts. The renderer supplies the
// supplier list, so pin what a "base" may point at rather than fetching any URL.
const LIVE_HOSTS = { shopify: ['www.ajparts.co.uk', 'ajparts.co.uk', 'geniusparts.co.uk'], woo: ['tekeurope.co.uk'] };
function allowedBase(kind, base) {
  try { const u = new URL(String(base)); return u.protocol === 'https:' && (LIVE_HOSTS[kind] || []).includes(u.hostname); } catch { return false; }
}

// ---- eBay Browse API (reliable; needs the tech's eBay developer keys) ----
let _ebayTok = { token: '', exp: 0 };
async function ebayToken(appId, certId) {
  if (_ebayTok.token && Date.now() < _ebayTok.exp - 60000) return _ebayTok.token;
  const basic = Buffer.from(appId + ':' + certId).toString('base64');
  const body = 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope');
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 12000);
  try {
    const res = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
      method: 'POST', headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: ac.signal,
    });
    let j = {}; try { j = await res.json(); } catch { /* ignore */ }
    if (!res.ok || !j.access_token) throw new Error((j && (j.error_description || j.error)) || ('token HTTP ' + res.status));
    _ebayTok = { token: j.access_token, exp: Date.now() + ((j.expires_in || 7200) * 1000) };
    return _ebayTok.token;
  } finally { clearTimeout(t); }
}
async function ebayBrowse(name, query, creds, limit = 15) {
  const token = await ebayToken(creds.appId, creds.certId);
  const u = 'https://api.ebay.com/buy/browse/v1/item_summary/search?q=' + encodeURIComponent(query) + '&limit=' + limit + '&sort=price&filter=' + encodeURIComponent('deliveryCountry:GB');
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 12000);
  let res;
  try { res = await fetch(u, { headers: { Authorization: 'Bearer ' + token, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_GB', Accept: 'application/json' }, signal: ac.signal }); }
  finally { clearTimeout(t); }
  if (!res.ok) return { ok: false, status: res.status };
  let j = {}; try { j = await res.json(); } catch { /* ignore */ }
  const sums = j.itemSummaries || [];
  const items = sums.map((s) => {
    const pr = s.price && toNum(s.price.value);
    return { supplier: name, title: decode(s.title), priceNum: pr, price: pr != null ? gbp(pr) : '—', url: ebayLink(s.itemWebUrl), inStock: true, stock: s.condition || 'eBay', image: (s.image && s.image.imageUrl) || '' };
  }).filter((x) => x.title);
  return { ok: true, items };
}
function ebayLink(u) {
  try { const x = new URL(String(u || '')); if (x.protocol === 'https:' && /(^|\.)ebay\.(co\.uk|com)$/i.test(x.hostname) && !x.username) return x.href; } catch { /* fall through */ }
  return 'https://www.ebay.co.uk';
}
async function testEbay(creds) {
  try { await ebayToken(creds.appId, creds.certId); return { ok: true, message: 'eBay keys verified — live prices are on.' }; }
  catch (e) { return { ok: false, message: 'eBay rejected the keys: ' + ((e && e.message) || 'failed') + '. Check the App ID and Cert ID (Production keys).' }; }
}

// ---- eBay UK (best-effort HTML; works best on a residential connection) ----
async function ebay(name, query, limit = 14) {
  const u = 'https://www.ebay.co.uk/sch/i.html?_nkw=' + encodeURIComponent(query) + '&_sop=15'; // lowest price + postage
  const r = await getText(u);
  if (!r.ok) return { ok: false, status: r.status };
  const items = [];
  const segs = r.text.split('s-item__info');
  for (const seg of segs.slice(1)) {
    const tm = seg.match(/s-item__title[^>]*>(?:\s*<[^>]+>)*\s*([^<][\s\S]*?)<\/(?:span|div|h3)/i);
    const pm = seg.match(/s-item__price[^>]*>\s*(?:<[^>]+>)*\s*£\s*([\d,]+\.\d{2})/i);
    const lm = seg.match(/href="(https:\/\/www\.ebay\.co\.uk\/itm\/[^"?]+)/i);
    const title = tm ? decode(tm[1].replace(/<[^>]+>/g, '')) : '';
    if (title && pm && !/shop on ebay|new listing$/i.test(title)) {
      items.push({ supplier: name, title: title.slice(0, 140), priceNum: toNum(pm[1]), price: '£' + pm[1], url: lm ? lm[1] : u, inStock: true, stock: 'eBay listing', image: '' });
    }
    if (items.length >= limit) break;
  }
  if (!items.length) return { ok: false, status: r.status };
  return { ok: true, items };
}

// ---- Target Components XML Services (live TRADE stock + price; needs the
// tech's Target account code + XML security code). STOCKSEARCH matches the term
// against product code, description, manufacturer part code and category — so
// the manufacturer part numbers in the parts DB resolve straight to live trade
// price and stock. Prices are the customer's trade price, excl. VAT. ----
function xmlesc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function tagOf(block, name) { const m = String(block).match(new RegExp('<' + name + '>([\\s\\S]*?)<\\/' + name + '>', 'i')); return m ? decode(m[1]) : ''; }
async function target(name, query, creds, limit = 15) {
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<tcrequest>\n'
    + '<account>' + xmlesc(creds.account) + '</account>\n'
    + '<securitycode>' + xmlesc(creds.security) + '</securitycode>\n'
    + '<action>STOCKSEARCH</action>\n'
    + '<search>' + xmlesc(query) + '</search>\n'
    + '</tcrequest>';
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 12000);
  let res, text;
  try {
    res = await fetch('https://xml.targetcomponents.co.uk/tcxmlv3.asp', {
      method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', 'User-Agent': 'TM-Toolset' }, body, signal: ac.signal,
    });
    text = await res.text();
  } finally { clearTimeout(t); }
  if (typeof text === 'string' && text.length < 4000 && /DOWN\s+FOR\s+MAINTENANCE/i.test(text) && !/<result>/i.test(text)) return { ok: false, status: res.status, maintenance: true };
  if (!res.ok) return { ok: false, status: res.status };
  const result = (tagOf(text, 'result') || '').toUpperCase();
  if (result !== 'OK') return { ok: false, status: res.status, apiError: result || 'error' };
  const items = [];
  const blocks = text.split(/<product>/i).slice(1);
  for (const b0 of blocks) {
    const b = b0.split(/<\/product>/i)[0];
    const price = toNum(tagOf(b, 'price'));
    const qty = parseInt(String(tagOf(b, 'stock')).replace(/[^0-9]/g, ''), 10) || 0;
    const code = tagOf(b, 'stockcode');
    const mpc = tagOf(b, 'manupartcode');
    const desc = tagOf(b, 'description') || mpc || code;
    items.push({
      supplier: name, title: (desc + (code ? '  [' + code + ']' : '')).slice(0, 160),
      priceNum: price, price: price != null ? gbp(price) : '—',
      url: 'https://www.targetcomponents.co.uk/',
      inStock: qty > 0, stock: (qty > 0 ? qty + ' in stock' : 'Out of stock') + ' · trade ex-VAT',
      image: tagOf(b, 'imageurl') || tagOf(b, 'thumbnailurl') || '', manupart: mpc, trade: true,
    });
    if (items.length >= limit) break;
  }
  return { ok: true, items };
}
async function testTarget(creds) {
  try {
    const r = await target('Target Components', 'test', creds, 1);
    if (r.ok) return { ok: true, message: 'Target keys verified — live trade prices are on.' };
    if (r.maintenance) return { ok: false, message: 'Target’s XML service is down for maintenance right now. That’s on Target’s side, not your keys. Try again later.' };
    const e = (r.apiError || '').toUpperCase();
    if (e.indexOf('ACCOUNT') >= 0) return { ok: false, message: 'Target rejected the account code. Check it (e.g. ABC00123).' };
    if (e.indexOf('SECURITY') >= 0) return { ok: false, message: 'Target rejected the security code — that’s the XML security code emailed when the service was activated.' };
    return { ok: false, message: 'Target did not accept the request (' + (r.apiError || ('HTTP ' + r.status)) + ').' };
  } catch (e) { return { ok: false, message: 'Could not reach Target: ' + ((e && e.message) || 'failed') + '.' }; }
}

// Per-supplier dispatch. `sup` = { id, name, live, base }.
async function searchOne(sup, query, opts) {
  try {
    if (sup.live === 'shopify' && sup.base) {
      if (!allowedBase('shopify', sup.base)) return { ok: false, status: 0, unsupported: true };
      return await shopify(sup.base, sup.name, query);
    }
    if (sup.live === 'woo' && sup.base) {
      if (!allowedBase('woo', sup.base)) return { ok: false, status: 0, unsupported: true };
      return await woo(sup.base, sup.name, query);
    }
    if (sup.live === 'ebay') {
      const c = opts && opts.ebay;
      if (c && c.appId && c.certId) { try { return await ebayBrowse(sup.name, query, c); } catch (e) { /* fall through to HTML */ } }
      return await ebay(sup.name, query);
    }
    if (sup.live === 'target') {
      const c = opts && opts.target;
      if (c && c.account && c.security) return await target(sup.name, query, c);
      return { ok: false, status: 0, unsupported: true }; // no keys yet → "open on site"
    }
    return { ok: false, status: 0, unsupported: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'fetch failed' };
  }
}

// Run every supplier × every term in parallel; aggregate, dedupe, sort by price.
// `queries` may be one string or several (e.g. the compatible panel part numbers).
async function searchAll(suppliers, queries, opts) {
  const terms = (Array.isArray(queries) ? queries : [queries]).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4);
  if (!terms.length) return { ok: false, items: [], perSupplier: [], message: 'No search term.' };
  const live = (suppliers || []).filter((s) => s && (s.live === 'shopify' || s.live === 'woo' || s.live === 'ebay' || s.live === 'target'));
  const jobs = [];
  live.forEach((s) => terms.forEach((term) => jobs.push({ s, term })));
  const settled = await Promise.allSettled(jobs.map((j) => searchOne(j.s, j.term, opts || {})));
  const items = []; const perMap = {};
  settled.forEach((res, i) => {
    const { s, term } = jobs[i];
    if (!perMap[s.id]) perMap[s.id] = { id: s.id, name: s.name, status: 'blocked', count: 0 };
    if (res.status === 'fulfilled' && res.value && res.value.ok) {
      perMap[s.id].status = 'ok';
      res.value.items.forEach((it) => { it.supplierId = s.id; it.term = term; items.push(it); });
      perMap[s.id].count += res.value.items.length;
    } else if (res.value && res.value.unsupported && perMap[s.id].status !== 'ok') {
      perMap[s.id].status = 'open';
    }
  });
  const seen = new Set(); const dedup = [];
  for (const it of items) { const k = it.url || (it.supplier + it.title); if (seen.has(k)) continue; seen.add(k); dedup.push(it); }
  dedup.sort((a, b) => (a.inStock === b.inStock ? 0 : a.inStock ? -1 : 1) || ((a.priceNum || 1e9) - (b.priceNum || 1e9)));
  return { ok: true, items: dedup, perSupplier: Object.values(perMap), terms };
}

module.exports = { searchAll, testEbay, testTarget, _test: { pinUrl, sameSite, getText, ebayLink } };
