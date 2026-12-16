'use strict';

// Shared part-number database (parts-db.json) and Parts tab storage: the rules
// for what may be stored, and how two copies are merged. No file or network
// access here, so every rule can be tested on its own. main.js does the I/O.
//
// parts-db.json is pushed to the PUBLIC update repository, so nothing reaches
// it that has not been through cleanPin(): a part number, a model id, a part
// type from a fixed list, and short plain-text model and note.

// Part types: the Parts tab's ids, plus the two the researched database uses
// for the same parts ('lid' = lcdback, 'fan' = cooling).
const PART_IDS = ['screen', 'battery', 'chargeport', 'keyboard', 'palmrest', 'hinges', 'lcdback', 'bezel', 'bottom', 'cooling',
  'trackpad', 'speakers', 'webcam', 'wifi', 'charger', 'ssd', 'ram', 'other', 'lid', 'fan'];
const PN_RE = /^[A-Za-z0-9][A-Za-z0-9 ._\-/+]{1,39}$/;
const MODEL_ID_RE = /^[a-z0-9-]{1,60}$/;
const MAX_NUMBERS = 40;      // saved numbers per model + part
const MAX_REMOVED = 5000;    // removal records kept
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const up = (v) => String(v == null ? '' : v).toUpperCase();
const clone = (v) => JSON.parse(JSON.stringify(v == null ? {} : v));

// One job at a time, in the order asked. Used for each data file so two
// read-change-write runs can never overlap and lose each other's change.
function makeSerial() {
  let q = Promise.resolve();
  return (fn) => { const run = q.then(fn, fn); q = run.catch(() => {}); return run; };
}

// Check a pin or a removal that came from the page. For a removal the part
// number only has to be short plain text, so a number saved by an older
// version can still be taken out.
function cleanPin(a, opts) {
  const x = isObj(a) ? a : {};
  const forRemove = !!(opts && opts.forRemove);
  if (typeof x.pn !== 'string' || !x.pn.trim()) return { ok: false, message: 'Enter a part number first.' };
  const pn = x.pn.trim();
  if (forRemove) {
    if (pn.length > 120 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(pn)) return { ok: false, message: 'That part number could not be removed because it is not plain text. Remove it from parts-db.json by hand.' };
  } else if (!PN_RE.test(pn)) {
    return { ok: false, message: 'That does not look like a part number, so it was not saved. Use 2 to 40 letters and digits (spaces and . _ - / + are allowed).' };
  }
  if (x.modelId != null && typeof x.modelId !== 'string') return { ok: false, message: 'The laptop model was not recognised. Search for the model again, then retry.' };
  const modelId = x.modelId || '';
  if (modelId && !MODEL_ID_RE.test(modelId)) return { ok: false, message: 'The laptop model was not recognised. Search for the model again, then retry.' };
  const part = typeof x.part === 'string' ? x.part : '';
  if (!PART_IDS.includes(part)) return { ok: false, message: 'Choose the part type in the Parts tab first, then retry.' };
  return { ok: true, pn, modelId, part, key: (modelId || 'q') + '|' + part, model: text(x.model, 80), note: text(x.note, 200) };
}

function ensureShape(db) {
  if (!isObj(db.entries)) db.entries = {};
  return db;
}
const removedKey = (key, pn) => key + '|' + up(pn);

// Add or confirm a number. Changes db in place.
function applyPin(db, pin, nowIso) {
  ensureShape(db);
  let now = nowIso || new Date().toISOString();
  // Re-pinning a number this stick knows was removed: the pin must count as
  // newer than that removal even if this PC's clock is behind the one that
  // removed it, or the next merge would drop the pin again.
  const rmAt = isObj(db.removed) ? Date.parse(db.removed[removedKey(pin.key, pin.pn)]) : NaN;
  if (Number.isFinite(rmAt) && !(Date.parse(now) > rmAt)) now = new Date(rmAt + 1000).toISOString();
  const e = (own(db.entries, pin.key) && isObj(db.entries[pin.key])) ? db.entries[pin.key] : { model: pin.model || '', modelId: pin.modelId || '', part: pin.part, numbers: [] };
  if (!Array.isArray(e.numbers)) e.numbers = [];
  const ex = e.numbers.find((n) => n && up(n.pn) === up(pin.pn));
  if (ex) { ex.confirmed = true; ex.confidence = 100; ex.count = (Number(ex.count) || 1) + 1; if (pin.note) ex.note = pin.note; ex.last = now; }
  else {
    if (e.numbers.length >= MAX_NUMBERS) return { ok: false, message: 'This model already has ' + MAX_NUMBERS + ' saved numbers for this part. Remove one you no longer need, then pin again.' };
    e.numbers.push({ pn: pin.pn, note: pin.note || '', confirmed: true, confidence: 100, count: 1, last: now });
  }
  if (pin.model) e.model = pin.model;
  db.entries[pin.key] = e; db.updated = now;
  // Pinning again cancels an earlier removal of the same number.
  if (isObj(db.removed)) { delete db.removed[removedKey(pin.key, pin.pn)]; if (!Object.keys(db.removed).length) delete db.removed; }
  return { ok: true };
}

// Take a number out and record the removal, so a later merge with a copy that
// still holds the number does not put it back. Changes db in place.
function applyRemove(db, pin, nowIso) {
  ensureShape(db);
  const now = nowIso || new Date().toISOString();
  const e = own(db.entries, pin.key) ? db.entries[pin.key] : null;
  let found = false;
  if (isObj(e) && Array.isArray(e.numbers)) {
    const kept = e.numbers.filter((n) => !(n && up(n.pn) === up(pin.pn)));
    found = kept.length !== e.numbers.length;
    e.numbers = kept;
    if (!kept.length) delete db.entries[pin.key];
  }
  if (!isObj(db.removed)) db.removed = {};
  db.removed[removedKey(pin.key, pin.pn)] = now;
  db.updated = now;
  return { ok: true, found };
}

// Merge two copies. Numbers are a union (confidence never goes down), and the
// removal records of both sides are applied afterwards: a number is dropped
// when its removal is newer than the last time it was pinned (or it was never
// pinned from the app). Neither argument is changed.
function mergePartsDb(a, b, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  a = clone(a); b = clone(b);
  const out = { version: Math.max(Number(a.version) || 1, Number(b.version) || 1), entries: {}, models: {} };
  for (const src of [a, b]) {
    for (const [k, m] of Object.entries(isObj(src.models) ? src.models : {})) { if (!RESERVED.has(k) && !own(out.models, k)) out.models[k] = m; }
  }
  for (const [k, e] of Object.entries(isObj(a.entries) ? a.entries : {})) { if (!RESERVED.has(k)) out.entries[k] = e; }
  for (const [k, e] of Object.entries(isObj(b.entries) ? b.entries : {})) {
    if (RESERVED.has(k)) continue;
    const cur = own(out.entries, k) ? out.entries[k] : null;
    if (!isObj(cur)) { out.entries[k] = e; continue; }
    if (!isObj(e)) continue;
    if (!cur.model && e.model) cur.model = e.model;
    if (!Array.isArray(cur.numbers)) cur.numbers = [];
    (Array.isArray(e.numbers) ? e.numbers : []).forEach((n) => {
      if (!isObj(n)) return;
      const ex = cur.numbers.find((x) => isObj(x) && up(x.pn) === up(n.pn));
      if (ex) {
        // Only fields that one side really has are written, so merging two
        // identical copies gives back the same copy (nothing to upload).
        // A missing count means 1. Older versions wrote count: 1 onto every
        // researched number, so a count of 1 is never added to a copy that has
        // none (that alone would count as a change and upload every time).
        { const c = Math.max(Number(ex.count) || 1, Number(n.count) || 1); if (ex.count != null || c > 1) ex.count = c; }
        if (!ex.confirmed && n.confirmed) ex.confirmed = n.confirmed;
        // Never let a merge DOWNGRADE confidence; a confirmed number is 100%.
        if (ex.confidence != null || n.confidence != null || ex.confirmed) ex.confidence = Math.max(Number(ex.confidence) || 0, Number(n.confidence) || 0, (ex.confirmed ? 100 : 0));
        if (!ex.note && n.note) ex.note = n.note;
        const la = Date.parse(ex.last), lb = Date.parse(n.last);
        if (Number.isFinite(lb) && (!Number.isFinite(la) || lb > la)) ex.last = n.last;
      } else cur.numbers.push(n);
    });
  }

  // Removal records from both sides; the newest time wins. A time in the
  // future (a PC with a wrong clock) counts as "now".
  const removed = {};
  for (const src of [a, b]) {
    for (const [k, v] of Object.entries(isObj(src.removed) ? src.removed : {})) {
      const t = typeof v === 'string' ? Date.parse(v) : NaN;
      if (RESERVED.has(k) || k.length > 240 || k.split('|').length < 3 || !Number.isFinite(t)) continue;
      const tt = Math.min(t, now);
      if (!own(removed, k) || tt > removed[k]) removed[k] = tt;
    }
  }
  if (Object.keys(removed).length) {
    for (const [key, e] of Object.entries(out.entries)) {
      if (!isObj(e) || !Array.isArray(e.numbers)) continue;
      const kept = e.numbers.filter((n) => {
        const rk = removedKey(key, n && n.pn);
        if (!own(removed, rk)) return true;
        const last = Date.parse(n && n.last);
        if (Number.isFinite(last) && last > removed[rk]) { delete removed[rk]; return true; } // pinned again since
        return false;
      });
      if (kept.length !== e.numbers.length) { if (kept.length) e.numbers = kept; else delete out.entries[key]; }
    }
    const list = Object.entries(removed).sort((x, y) => y[1] - x[1]).slice(0, MAX_REMOVED).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    if (list.length) { out.removed = {}; for (const [k, t] of list) out.removed[k] = new Date(t).toISOString(); }
  }
  return out;
}

// The shared file as downloaded. Anything that is not a database gives null:
// an unreadable file must never be treated as an empty one, because the next
// upload would then replace the shared copy with this device's copy alone.
function parseRemote(textIn) {
  if (typeof textIn !== 'string' || !textIn.trim()) return null;
  let j;
  try { j = JSON.parse(textIn); } catch { return null; }
  if (!isObj(j) || !isObj(j.entries)) return null;
  return j;
}

function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
// Do two copies hold the same numbers, models and removals?
function sameContent(x, y) {
  const pick = (d) => ({ entries: (d && d.entries) || {}, models: (d && d.models) || {}, removed: (d && d.removed) || {} });
  return stable(pick(x)) === stable(pick(y));
}

// ---- Parts tab settings kept in tools.json (cfg.parts) ----
const MAX_MAP = 2000;
function cleanMap(src, keyOk, value) {
  const out = {};
  if (!isObj(src)) return out;
  let n = 0;
  for (const k of Object.keys(src)) {
    if (n >= MAX_MAP) break;
    if (RESERVED.has(k) || !keyOk(k)) continue;
    const v = value(src[k]);
    if (v === undefined) continue;
    out[k] = v; n++;
  }
  return out;
}
const shortKey = (k) => typeof k === 'string' && k.length >= 1 && k.length <= 80 && !/[\u0000-\u001f\u007f]/.test(k);
const price = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(10000, Math.max(0, v)) : undefined);
function webUrl(v) {
  if (typeof v !== 'string' || !v || v.length > 500) return undefined;
  try { const u = new URL(v); return (u.protocol === 'http:' || u.protocol === 'https:') ? v : undefined; } catch { return undefined; }
}
function cleanSettings(cur, patch) {
  const base = { shopFee: 35, markupValue: 15, markupType: 'amount', includeVat: true };
  const was = Object.assign({}, base, isObj(cur) ? cur : {});
  const s = Object.assign({}, was, isObj(patch) ? patch : {});
  const money = (v, d) => { const f = typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) : NaN); return Number.isFinite(f) ? Math.min(1000, Math.max(0, f)) : d; };
  return {
    // a value that is not a number keeps the one already saved
    shopFee: money(s.shopFee, money(was.shopFee, base.shopFee)),
    markupValue: money(s.markupValue, money(was.markupValue, base.markupValue)),
    markupType: s.markupType === 'percent' ? 'percent' : 'amount',
    includeVat: s.includeVat !== false,
  };
}
// Rebuild the saved block from what the page sent: only the known fields, each
// with its own type and size limit. Fields the page did not send are kept.
function cleanPartsSave(args, current) {
  const a = isObj(args) ? args : {};
  const p = isObj(current) ? current : {};
  const out = {
    settings: cleanSettings(p.settings, a.settings),
    prices: cleanMap(isObj(a.prices) ? a.prices : p.prices, shortKey, price),
    urls: cleanMap(isObj(a.urls) ? a.urls : p.urls, shortKey, webUrl),
    laptopCost: cleanMap(isObj(a.laptopCost) ? a.laptopCost : p.laptopCost, shortKey, price),
    laptopSuppliers: cleanMap(isObj(a.laptopSuppliers) ? a.laptopSuppliers : p.laptopSuppliers, (k) => /^[a-z0-9]{1,30}$/.test(k), (v) => (v === false ? false : undefined)),
  };
  return out;
}

// ---- Parts search history (parts-history.json) ----
const HISTORY_MAX = 2000;
const HISTORY_ITEMS_PER_CALL = 8;
// Count one lookup. Changes h in place and returns it.
function logHistory(h, args, nowDate) {
  if (!isObj(h)) h = {};
  const a = isObj(args) ? args : {};
  const items = (Array.isArray(a.items) ? a.items : []).slice(0, HISTORY_ITEMS_PER_CALL)
    .map((i) => ({ pn: up(text(i && typeof i.pn === 'string' ? i.pn : '', 120)), maker: text(i && typeof i.maker === 'string' ? i.maker : '', 40) }))
    .filter((i) => i.pn && !RESERVED.has(i.pn));
  if (!items.length) return h;
  const kind = PART_IDS.includes(a.kind) ? a.kind : '';
  const model = text(typeof a.model === 'string' ? a.model : '', 80);
  const now = nowDate instanceof Date ? nowDate : new Date();
  const iso = now.toISOString(); const ym = iso.slice(0, 7);
  const allPns = items.map((i) => i.pn);
  for (const it of items) {
    const old = own(h, it.pn) && isObj(h[it.pn]) ? h[it.pn] : null;
    const r = old || { pn: it.pn, kind: kind || 'screen', count: 0, first: iso, last: iso, months: {}, makers: [], models: [], compat: [] };
    r.count = (Number(r.count) || 0) + 1; r.last = iso; r.kind = kind || r.kind;
    if (!isObj(r.months)) r.months = {};
    r.months[ym] = (Number(r.months[ym]) || 0) + 1;
    for (const f of ['makers', 'models', 'compat']) if (!Array.isArray(r[f])) r[f] = [];
    if (it.maker && !r.makers.includes(it.maker)) { r.makers.push(it.maker); if (r.makers.length > 8) r.makers.shift(); }
    if (model && !r.models.includes(model)) { r.models.push(model); if (r.models.length > 8) r.models.shift(); }
    allPns.forEach((o) => { if (o !== it.pn && !r.compat.includes(o)) { r.compat.push(o); if (r.compat.length > 12) r.compat.shift(); } });
    h[it.pn] = r;
  }
  // Keep the most recently looked-up records only.
  const keys = Object.keys(h);
  if (keys.length > HISTORY_MAX) {
    keys.sort((x, y) => String((h[y] && h[y].last) || '').localeCompare(String((h[x] && h[x].last) || '')));
    for (const k of keys.slice(HISTORY_MAX)) delete h[k];
  }
  return h;
}

module.exports = {
  PART_IDS, MAX_NUMBERS, HISTORY_MAX,
  makeSerial, cleanPin, applyPin, applyRemove, mergePartsDb, parseRemote, sameContent,
  cleanPartsSave, logHistory,
};
