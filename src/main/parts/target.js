'use strict';

// Target Components XML Services v3 for the PC Builder tab.
// All network I/O stays in main. Uses the tech's own Target account code and
// XML security code (stored obfuscated in tools.json by settings.js).
//
// Actions used (from Target's XML Services User Manual v3.04):
//   AREAS        list of product areas (2-letter codes, e.g. PR = Processors)
//   STOCKAREA    every product in an area, with description, overview, images
//   STOCKCHECK   live price + stock for up to 50 stock codes
//   ORDER        orderaction CREATE only: puts lines in a basket on the
//                tech's Target account. We never SUBMIT (that would place an
//                invoiced order); the tech completes the basket on Target's site.

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

// Target's XML endpoint answers every request with a plain "DOWN FOR
// MAINTENANCE <date>" page (HTTP 200, no XML) while it is offline.
const MAINTENANCE_MSG = 'Target’s XML service is down for maintenance right now. That’s on Target’s side, not your keys. Try again later.';
function isMaintenance(text) { return typeof text === 'string' && text.length < 4000 && /DOWN\s+FOR\s+MAINTENANCE/i.test(text) && !/<result>/i.test(text); }
const ENDPOINT = 'https://xml.targetcomponents.co.uk/tcxmlv3.asp';
// Hosts Target serves product images from (pictureserver.co.uk since XML v2.2).
const IMAGE_HOSTS = ['pictureserver.co.uk', 'targetcomponents.co.uk', 'instorepcbuilder.co.uk'];
const AREA_TTL_MS = 20 * 60 * 1000;      // re-fetch an area after 20 minutes
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

// Builder slot -> how to find Target's area. Description regexes first (from
// AREAS), then the 2-letter prefix Target stock codes carry as a fallback.
const SLOT_AREAS = {
  cpu: { re: /processor|\bcpu\b(?!.*cool)/i, fallback: 'PR' },
  mb: { re: /motherboard/i, fallback: 'MB' },
  mem: { re: /memory|\bram\b/i, fallback: 'SD' },
  ssd: { re: /hard drive|solid state|\bssd|storage|nvme/i, fallback: 'HD' },
  gpu: { re: /graphics|video card/i, fallback: 'GR' },
  psu: { re: /power suppl|\bpsu/i, fallback: 'PS' },
  case: { re: /\bcases?\b|chassis/i, fallback: 'CA' },
  cool: { re: /cool|fans?\b/i, fallback: 'FA' },
  os: { re: /software|operating system/i, fallback: 'SW' },
};

function xmlesc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { const c = parseInt(h, 16); return c >= 32 && c <= 0x10ffff ? String.fromCodePoint(c) : ' '; })
    .replace(/&#(\d+);/g, (_, d) => { const c = parseInt(d, 10); return c >= 32 && c <= 0x10ffff ? String.fromCodePoint(c) : ' '; })
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
function tagOf(block, name) { const m = String(block).match(new RegExp('<' + name + '>([\\s\\S]*?)<\\/' + name + '>', 'i')); return m ? decode(m[1]).trim() : ''; }
function blocks(text, name) { return String(text).split(new RegExp('<' + name + '>', 'i')).slice(1).map((b) => b.split(new RegExp('<\\/' + name + '>', 'i'))[0]); }
function num(s) { const n = parseFloat(String(s || '').replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : null; }
function stripHtml(s) { return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }

let _fetch = (...a) => fetch(...a);   // swappable for tests

async function request(creds, action, inner, timeoutMs = 20000) {
  if (!creds || !creds.account || !creds.security) return { ok: false, code: 'nokeys', message: 'Add your Target account code and XML security code first.' };
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<tcrequest>\n'
    + '<account>' + xmlesc(creds.account) + '</account>\n'
    + '<securitycode>' + xmlesc(creds.security) + '</securitycode>\n'
    + '<action>' + action + '</action>\n' + (inner || '') + '</tcrequest>';
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
  let res, text;
  try {
    res = await _fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', 'User-Agent': 'TM-Toolset' }, body, signal: ac.signal });
    text = await res.text();
  } catch (e) {
    return { ok: false, code: 'network', message: (e && e.name === 'AbortError') ? 'Target took too long to answer.' : 'Could not reach Target.' };
  } finally { clearTimeout(t); }
  if (isMaintenance(text)) return { ok: false, code: 'maintenance', message: MAINTENANCE_MSG };
  if (!res.ok) return { ok: false, code: 'http', message: 'Target answered HTTP ' + res.status + '.' };
  const result = (tagOf(text, 'result') || '').toUpperCase();
  if (result !== 'OK') {
    const msg = result.indexOf('SECURITY') >= 0 ? 'Target rejected the XML security code.'
      : result.indexOf('ACCOUNT') >= 0 ? 'Target rejected the account code, or XML services are not enabled on the account.'
        : 'Target did not accept the request (' + (result || 'no result') + ').';
    return { ok: false, code: 'api', apiResult: result, message: msg, text };
  }
  return { ok: true, text };
}

function parseProduct(b) {
  return {
    code: tagOf(b, 'stockcode'),
    title: tagOf(b, 'description'),
    overview: stripHtml(tagOf(b, 'overview')).slice(0, 1200),
    maker: tagOf(b, 'manufacturer'),
    mpn: tagOf(b, 'manupartcode'),
    category: tagOf(b, 'category'),
    price: num(tagOf(b, 'price')),                      // trade, ex VAT
    stock: parseInt(String(tagOf(b, 'stock')).replace(/[^0-9]/g, ''), 10) || 0,
    image: tagOf(b, 'imageurl') || '',
    imageLarge: tagOf(b, 'largeimageurl') || '',
    thumb: tagOf(b, 'thumbnailurl') || '',
    ean: tagOf(b, 'ean'),
  };
}

// ---- caches ----
let _dataDir = null;
const areaCache = new Map();   // code -> { ts, items }
let areaList = null;           // [{code, description}]
function init(dataDir) { _dataDir = dataDir; }
function cacheFile() { return _dataDir ? path.join(_dataDir, 'pcb-catalog.json') : null; }
async function loadDiskCache() {
  const f = cacheFile(); if (!f || areaCache.size) return;
  try { const j = JSON.parse(await fsp.readFile(f, 'utf8')); for (const [k, v] of Object.entries(j.areas || {})) if (v && Array.isArray(v.items)) areaCache.set(k, { ts: v.ts || 0, items: v.items, disk: true }); if (Array.isArray(j.areaList)) areaList = j.areaList; } catch { /* no cache yet */ }
}
// Part types load in parallel and each one saves the cache. Only one write runs at
// a time; a save asked for meanwhile runs once more afterwards, so the file always
// ends up with every part type that has loaded.
let saving = null, saveAgain = false;
async function writeDiskCache() {
  const f = cacheFile(); if (!f) return;
  const areas = {}; for (const [k, v] of areaCache) areas[k] = { ts: v.ts, items: v.items };
  const tmp = f + '.tmp-' + process.pid + '-' + Date.now().toString(36);
  try { await fsp.writeFile(tmp, JSON.stringify({ areaList, areas }), 'utf8'); await fsp.rename(tmp, f); } catch { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } }
}
function saveDiskCache() {
  if (saving) { saveAgain = true; return saving; }
  saving = (async () => {
    try { do { saveAgain = false; await writeDiskCache(); } while (saveAgain); }
    finally { saving = null; }
  })();
  return saving;
}

async function areas(creds) {
  if (areaList) return { ok: true, areas: areaList };
  const r = await request(creds, 'AREAS', '');
  if (!r.ok) return r;
  areaList = blocks(r.text, 'areacode').map((b) => ({ code: tagOf(b, 'code'), description: tagOf(b, 'description') })).filter((a) => a.code);
  return { ok: true, areas: areaList };
}

const hasSlot = (slot) => typeof slot === 'string' && Object.prototype.hasOwnProperty.call(SLOT_AREAS, slot);
async function areaCodesFor(creds, slot) {
  if (!hasSlot(slot)) return [];
  const def = SLOT_AREAS[slot];
  const a = await areas(creds);
  const hits = a.ok ? a.areas.filter((x) => def.re.test(x.description)).map((x) => x.code) : [];
  return hits.length ? hits : [def.fallback];
}

async function stockArea(creds, code, force) {
  await loadDiskCache();
  const c = areaCache.get(code);
  if (!force && c && !c.disk && Date.now() - c.ts < AREA_TTL_MS) return { ok: true, items: c.items, ts: c.ts };
  const r = await request(creds, 'STOCKAREA', '<areacode>' + xmlesc(code) + '</areacode>\n', 45000);
  if (!r.ok) {
    if (c) return { ok: true, items: c.items, ts: c.ts, stale: true, message: r.message };
    return r;
  }
  const items = blocks(r.text, 'product').map(parseProduct).filter((p) => p.code && p.title);
  areaCache.set(code, { ts: Date.now(), items });
  saveDiskCache();
  return { ok: true, items, ts: Date.now() };
}

// Products for one builder slot (one or more Target areas merged).
async function catalog(creds, slot, force) {
  if (!hasSlot(slot)) return { ok: false, message: 'Unknown part type.' };
  const codes = await areaCodesFor(creds, slot);
  const seen = new Set(); const items = []; let ts = 0; let stale = false; let lastErr = null;
  for (const code of codes) {
    const r = await stockArea(creds, code, force);
    if (!r.ok) { lastErr = r; continue; }
    ts = Math.max(ts, r.ts || 0); stale = stale || !!r.stale;
    for (const p of r.items) if (!seen.has(p.code)) { seen.add(p.code); items.push(p); }
  }
  if (!items.length && lastErr) return lastErr;
  return { ok: true, slot, items, ts, stale };
}

async function stockCheck(creds, codes) {
  const list = [...new Set((codes || []).map((c) => String(c || '').trim()).filter(Boolean))].slice(0, 50);
  if (!list.length) return { ok: true, items: [] };
  const r = await request(creds, 'STOCKCHECK', list.map((c) => '<stockcode>' + xmlesc(c) + '</stockcode>\n').join(''));
  if (!r.ok) return r;
  return { ok: true, items: blocks(r.text, 'product').map((b) => ({ code: tagOf(b, 'stockcode'), price: num(tagOf(b, 'price')), stock: parseInt(String(tagOf(b, 'stock')).replace(/[^0-9]/g, ''), 10) || 0 })) };
}

// Characters Target asks us to avoid in any order tag.
function clean(s, max) { return String(s == null ? '' : s).replace(/[&"'<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }

async function basketCreate(creds, { lines, ref, delivery }) {
  const d = delivery || {};
  const missing = [['contact', 'Contact name'], ['line1', 'Address line 1'], ['town', 'Town'], ['postcode', 'Postcode']].filter(([k]) => !clean(d[k], 40)).map(([, l]) => l);
  if (!clean(d.phone, 20) && !clean(d.email, 50)) missing.push('Phone or email');
  if (missing.length) return { ok: false, code: 'address', message: 'Add the delivery address for Target baskets in PC Builder settings first (' + missing.join(', ') + ').' };
  const good = (lines || []).map((l) => ({ code: clean(l.code, 30), qty: Math.max(1, Math.min(99, parseInt(l.qty, 10) || 1)) })).filter((l) => l.code);
  if (!good.length) return { ok: false, message: 'No parts to add.' };
  const inner = '<orderaction>CREATE</orderaction>\n<header>\n<orderref>' + clean(ref, 30) + '</orderref>\n</header>\n<deliveryaddress>\n'
    + '<deliverycontact>' + clean(d.contact, 30) + '</deliverycontact>\n'
    + (clean(d.company, 30) ? '<deliverycompany>' + clean(d.company, 30) + '</deliverycompany>\n' : '')
    + '<addressline1>' + clean(d.line1, 35) + '</addressline1>\n'
    + (clean(d.line2, 35) ? '<addressline2>' + clean(d.line2, 35) + '</addressline2>\n' : '')
    + '<addresstown>' + clean(d.town, 30) + '</addresstown>\n'
    + '<postcode>' + clean(d.postcode, 8) + '</postcode>\n'
    + (clean(d.phone, 20) ? '<deliveryphone>' + clean(d.phone, 20) + '</deliveryphone>\n' : '<deliveryemail>' + clean(d.email, 50) + '</deliveryemail>\n')
    + '</deliveryaddress>\n'
    + good.map((l) => '<line>\n<stockcode>' + l.code + '</stockcode>\n<quantity>' + l.qty + '</quantity>\n</line>\n').join('');
  const r = await request(creds, 'ORDER', inner, 30000);
  if (!r.ok) {
    const detail = r.text ? (tagOf(r.text, 'errordetails') || '') : '';
    return { ok: false, message: r.message + (detail ? ' ' + detail : '') };
  }
  return { ok: true, ordnum: tagOf(r.text, 'ordnum'), status: tagOf(r.text, 'orderstatus'), total: num(tagOf(r.text, 'ordertotal')), goods: num(tagOf(r.text, 'goodstotal')) };
}

// ---- product images: fetched in main (renderer CSP is img-src 'self' data:) ----
function imageHostOk(u) {
  try { const x = new URL(u); return x.protocol === 'https:' && IMAGE_HOSTS.some((h) => x.hostname === h || x.hostname.endsWith('.' + h)); } catch { return false; }
}
function imgDir() { return _dataDir ? path.join(_dataDir, 'pcb-img') : null; }
const MAX_IMAGE_REDIRECTS = 3;
const MAX_CACHED_IMAGES = 800;
// Read a response body, stopping as soon as it passes `max` bytes.
async function readCapped(res, max) {
  const len = parseInt(res.headers.get('content-length') || '', 10);
  if (isFinite(len) && len > max) return null;
  if (!res.body || !res.body.getReader) { const buf = Buffer.from(await res.arrayBuffer()); return buf.length > max ? null : buf; }
  const reader = res.body.getReader(); const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { try { await reader.cancel(); } catch { /* ignore */ } return null; }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
let pruning = false;
async function pruneImageCache(dir) {
  if (pruning) return; pruning = true;
  try {
    const names = (await fsp.readdir(dir)).filter((n) => !n.endsWith('.type'));
    if (names.length <= MAX_CACHED_IMAGES) return;
    const stats = await Promise.all(names.map(async (n) => { try { return { n, t: (await fsp.stat(path.join(dir, n))).mtimeMs }; } catch { return null; } }));
    const old = stats.filter(Boolean).sort((a, b) => a.t - b.t).slice(0, names.length - Math.floor(MAX_CACHED_IMAGES * 0.75));
    for (const o of old) { await fsp.rm(path.join(dir, o.n), { force: true }); await fsp.rm(path.join(dir, o.n + '.type'), { force: true }); }
  } catch { /* best-effort */ } finally { pruning = false; }
}
async function image(url) {
  let u = String(url || '').trim();
  if (u.startsWith('http://')) u = 'https://' + u.slice(7);   // Target sometimes returns http links
  if (!imageHostOk(u)) return { ok: false, message: 'Image host not allowed.' };
  const key = crypto.createHash('sha1').update(u).digest('hex');
  const dir = imgDir(); const file = dir ? path.join(dir, key) : null;
  if (file) { try { const buf = await fsp.readFile(file); const meta = await fsp.readFile(file + '.type', 'utf8'); return { ok: true, data: 'data:' + meta + ';base64,' + buf.toString('base64') }; } catch { /* not cached */ } }
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try {
    // Follow redirects by hand so every hop is checked against the allowed hosts
    // BEFORE it is requested (never http, never another host).
    let res = null; let cur = u;
    for (let hop = 0; ; hop++) {
      res = await _fetch(cur, { headers: { 'User-Agent': 'TM-Toolset' }, signal: ac.signal, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc || hop >= MAX_IMAGE_REDIRECTS) return { ok: false, message: 'Too many redirects.' };
        let next; try { next = new URL(loc, cur).href; } catch { return { ok: false, message: 'Bad redirect.' }; }
        if (!imageHostOk(next)) return { ok: false, message: 'Image redirected off the allowed hosts.' };
        cur = next; continue;
      }
      break;
    }
    if (!res.ok) return { ok: false, message: 'HTTP ' + res.status };
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|gif|webp)$/.test(type)) return { ok: false, message: 'Not an image.' };
    const buf = await readCapped(res, MAX_IMAGE_BYTES);
    if (!buf) return { ok: false, message: 'Image too large.' };
    if (file) { try { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(file, buf); await fsp.writeFile(file + '.type', type, 'utf8'); pruneImageCache(dir); } catch { /* cache is best-effort */ } }
    return { ok: true, data: 'data:' + type + ';base64,' + buf.toString('base64') };
  } catch (e) {
    return { ok: false, message: (e && e.name === 'AbortError') ? 'Timed out.' : 'Could not fetch image.' };
  } finally { clearTimeout(t); }
}

module.exports = { init, catalog, stockCheck, basketCreate, image, areas, _test: { parseProduct, imageHostOk, setFetch: (f) => { _fetch = f; }, reset: () => { areaCache.clear(); areaList = null; }, SLOT_AREAS } };
