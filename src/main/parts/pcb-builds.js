'use strict';

// PC Builder: saved builds, build history and the customer handout page.
//
// Saved builds and history live in pcb-builds.json next to the other data on
// the USB stick. They hold customer names typed by the technician, so they are
// never synced, uploaded or logged (only counts are logged by the caller).
// Everything that comes from the renderer is validated here before it is
// stored or put into the handout HTML.

const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const staleFiles = require('../stale-files');

const SLOTS = ['cpu', 'mb', 'mem', 'ssd', 'gpu', 'psu', 'case', 'cool', 'os'];
const IMAGE_HOSTS = ['pictureserver.co.uk', 'targetcomponents.co.uk', 'instorepcbuilder.co.uk'];
const HISTORY_DAYS = 60;
const HISTORY_MAX = 200;
const SAVED_MAX = 1000;

const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v, lo, hi, d = 0) => { const f = Number(v); return Number.isFinite(f) ? Math.min(hi, Math.max(lo, f)) : d; };
const CODE_RE = /^[A-Za-z0-9_.\-/]{1,40}$/;
const ID_RE = /^[a-f0-9]{16,32}$/;

function cleanUrl(u) {
  try {
    const x = new URL(String(u || ''));
    if (x.protocol !== 'https:' && x.protocol !== 'http:') return '';
    if (x.username || x.password) return '';
    const h = x.hostname.toLowerCase();
    if (!IMAGE_HOSTS.some((d) => h === d || h.endsWith('.' + d))) return '';
    return x.toString().slice(0, 400);
  } catch { return ''; }
}

function cleanTgt(t) {
  const x = t && typeof t === 'object' ? t : {};
  const keys = (a) => (Array.isArray(a) ? a : []).map((k) => String(k)).filter((k) => /^[a-z0-9]{2,12}$/.test(k)).slice(0, 16);
  return {
    tier: ['budget', 'mid', 'high'].includes(x.tier) ? x.tier : 'mid',
    games: keys(x.games), uses: keys(x.uses),
    res: ['1080', '1440', '2160'].includes(String(x.res)) ? String(x.res) : '1080',
    set: ['low', 'medium', 'high', 'ultra'].includes(x.set) ? x.set : 'medium',
    fps: Math.round(num(x.fps, 10, 500, 60)), upg: !!x.upg,
  };
}

function cleanParts(p) {
  const out = {}; const x = p && typeof p === 'object' ? p : {};
  for (const k of SLOTS) {
    const v = x[k]; if (!v || typeof v !== 'object') continue;
    const code = String(v.code || ''); if (!CODE_RE.test(code)) continue;
    out[k] = { code, title: str(v.title, 200), price: Math.round(num(v.price, 0, 100000) * 100) / 100, image: cleanUrl(v.image), imageLarge: cleanUrl(v.imageLarge), virtual: !!v.virtual };
  }
  return out;
}

// A build as stored. kind: 'saved' (named by the technician) or 'history'.
function cleanBuild(b, kind) {
  const x = b && typeof b === 'object' ? b : {};
  const now = Date.now();
  return {
    id: ID_RE.test(String(x.id || '')) ? String(x.id) : crypto.randomBytes(12).toString('hex'),
    kind,
    name: kind === 'saved' ? str(x.name, 80) : '',
    note: kind === 'saved' ? str(x.note, 300) : '',
    ticket: /^\d{1,12}$/.test(String(x.ticket || '')) ? String(x.ticket) : '',
    created: Math.round(num(x.created, 0, 8.64e15, now)) || now,
    updated: now,
    tgt: cleanTgt(x.tgt),
    parts: cleanParts(x.parts),
    total: Math.round(num(x.total, 0, 1e7) * 100) / 100,
    desc: str(x.desc, 140),
  };
}
const sigOf = (b) => SLOTS.map((k) => (b.parts[k] ? b.parts[k].code : '-')).join('|');

function createStore(dataDir) {
  const file = path.join(dataDir, 'pcb-builds.json');
  let queue = Promise.resolve();
  // One read-modify-write at a time, so two quick saves can't lose each other.
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
  // Cut-off writes and recovery copies hold the same customer names as the
  // file. Tidy them once per start and after any unreadable file: only the
  // newest recovery copy is kept, and only for 30 days (see stale-files.js).
  let swept = false;
  const sweepOnce = async () => { if (swept) return; swept = true; try { await staleFiles.sweep(file); } catch { /* best effort */ } };

  async function read() {
    let raw;
    // Only a missing file means "no builds yet". A busy or locked stick must not look empty, or the
    // next save would overwrite every saved build.
    try { raw = await fsp.readFile(file, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return { version: 1, saved: [], history: [] }; throw e; }
    try {
      const j = JSON.parse(raw);
      const saved = (Array.isArray(j.saved) ? j.saved : []).map((b) => Object.assign(cleanBuild(b, 'saved'), { updated: Math.round(num(b.updated, 0, 8.64e15, Date.now())) }));
      const history = (Array.isArray(j.history) ? j.history : []).map((b) => Object.assign(cleanBuild(b, 'history'), { updated: Math.round(num(b.updated, 0, 8.64e15, Date.now())) }));
      return { version: 1, saved, history };
    } catch {
      // A torn write: keep a copy rather than silently losing the customer's builds.
      try { await fsp.copyFile(file, file + '.corrupt-' + Date.now() + '.bak'); } catch { /* ignore */ }
      try { await staleFiles.sweep(file); } catch { /* best effort */ }
      return { version: 1, saved: [], history: [] };
    }
  }
  async function write(db) {
    const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try { await fsp.writeFile(tmp, JSON.stringify(db), 'utf8'); await fsp.rename(tmp, file); return true; }
    catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } throw e; }
  }
  const prune = (db) => {
    const cutoff = Date.now() - HISTORY_DAYS * 86400000;
    db.history = db.history.filter((b) => b.updated >= cutoff).sort((a, b) => b.updated - a.updated).slice(0, HISTORY_MAX);
    db.saved = db.saved.sort((a, b) => b.updated - a.updated).slice(0, SAVED_MAX);
    return db;
  };

  return {
    file,
    list: () => serial(async () => { await sweepOnce(); return prune(await read()); }),
    // Delete saved builds in bulk: 'all', or those not changed for longer than
    // olderThanMs. 'all' also clears the history and every recovery copy, so no
    // customer name is left on the stick. Returns how many were removed.
    purge: (what) => serial(async () => {
      const all = what === 'all';
      const age = Number(what);
      if (!all && !(Number.isFinite(age) && age > 0)) throw new Error('Choose which builds to delete.');
      const db = await read();
      const before = db.saved.length;
      if (all) { db.saved = []; db.history = []; }
      else { const cutoff = Date.now() - age; db.saved = db.saved.filter((b) => b.updated >= cutoff); }
      const removed = before - db.saved.length;
      if (removed || all) await write(prune(db));
      if (all) { try { await staleFiles.sweep(file, { all: true }); } catch { /* best effort */ } }
      return { removed };
    }),
    save: (b) => serial(async () => {
      const db = await read(); const e = cleanBuild(b, 'saved');
      if (!e.name) throw new Error('Give the build a name.');
      if (!Object.keys(e.parts).length) throw new Error('There are no parts in this build.');
      const i = db.saved.findIndex((x) => x.id === e.id);
      if (i >= 0) { e.created = db.saved[i].created; db.saved[i] = e; } else db.saved.unshift(e);
      await write(prune(db)); return e;
    }),
    remove: (id) => serial(async () => {
      const db = await read(); const n = db.saved.length + db.history.length;
      db.saved = db.saved.filter((x) => x.id !== id); db.history = db.history.filter((x) => x.id !== id);
      if (db.saved.length + db.history.length === n) return false;
      await write(db); return true;
    }),
    // For the "Data on this stick" page: when each saved build and history
    // entry was last changed, and roughly how much room each list takes.
    // Read-only: nothing is written, pruned or swept here.
    ages: () => serial(async () => {
      const db = await read();
      const one = (list) => ({ times: list.map((b) => b.updated), bytes: list.length ? Buffer.byteLength(JSON.stringify(list)) : 0 });
      return { saved: one(db.saved), history: one(db.history) };
    }),
    // Remove saved builds ('saved') or history entries ('history') not changed
    // for longer than olderThanMs (0 = all of that kind). Deleting every saved
    // build also removes the recovery copies, which hold the same names.
    clear: (kind, olderThanMs) => serial(async () => {
      if (kind !== 'saved' && kind !== 'history') throw new Error('Unknown list.');
      const age = Number(olderThanMs);
      if (!(Number.isFinite(age) && age >= 0)) throw new Error('Choose which builds to delete.');
      const db = await read();
      const cutoff = Date.now() - age;
      const before = db[kind].length;
      db[kind] = age === 0 ? [] : db[kind].filter((b) => b.updated >= cutoff);
      const removed = before - db[kind].length;
      if (removed) await write(db);
      if (kind === 'saved' && age === 0) { try { await staleFiles.sweep(file, { all: true }); } catch { /* best effort */ } }
      return { removed };
    }),
    // History: one entry per distinct set of parts; the same build again just
    // moves to the top with the latest time.
    record: (b) => serial(async () => {
      const db = await read(); const e = cleanBuild(b, 'history');
      if (!e.parts.cpu) return null;
      const sig = sigOf(e); const i = db.history.findIndex((x) => sigOf(x) === sig);
      if (i >= 0) { e.id = db.history[i].id; e.created = db.history[i].created; db.history.splice(i, 1); }
      db.history.unshift(e);
      await write(prune(db)); return e;
    }),
  };
}

// ---------- customer handout ----------
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const IMG_DATA_RE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
const LOGO_DATA_RE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

function cleanHandout(d) {
  const x = d && typeof d === 'object' ? d : {};
  const shop = x.shop && typeof x.shop === 'object' ? x.shop : {};
  return {
    customer: str(x.customer, 80), ref: str(x.ref, 40), title: str(x.title, 60) || 'Your new PC', date: str(x.date, 40),
    parts: (Array.isArray(x.parts) ? x.parts : []).slice(0, 10).map((p) => ({ slot: str(p && p.slot, 30), name: str(p && p.name, 90), brand: str(p && p.brand, 90), imageUrl: cleanUrl(p && p.imageUrl) })),
    price: str(x.price, 24), priceNote: str(x.priceNote, 200),
    fpsHead: str(x.fpsHead, 80), aim: Math.round(num(x.aim, 0, 500)),
    fps: (Array.isArray(x.fps) ? x.fps : []).slice(0, 12).map((f) => ({ game: str(f && f.game, 40), fps: Math.round(num(f && f.fps, 0, 2000)) })),
    grow: str(x.grow, 400), validDays: Math.round(num(x.validDays, 1, 60, 7)),
    shop: { name: str(shop.name, 80), phone: str(shop.phone, 40), email: str(shop.email, 80), address: str(shop.address, 160), website: str(shop.website, 80) },
    accent: /^#[0-9a-fA-F]{6}$/.test(String(x.accent || '')) ? String(x.accent) : '#f26419',
    logo: typeof x.logo === 'string' && x.logo.length < 3_000_000 && LOGO_DATA_RE.test(x.logo) ? x.logo : '',
  };
}

// images: { [imageUrl]: dataUri } fetched by the caller from Target's image hosts.
function handoutHtml(d, images) {
  const img = (u) => { const v = images && u ? images[u] : ''; return v && IMG_DATA_RE.test(v) ? v : ''; };
  const parts = d.parts.map((p) => {
    const src = img(p.imageUrl);
    return '<div class="p"><div class="t">' + (src ? '<img alt="" src="' + esc(src) + '">' : '') + '</div><div><div class="k">' + esc(p.slot) + '</div><div class="n">' + esc(p.name) + '</div>' + (p.brand ? '<div class="b">' + esc(p.brand) + '</div>' : '') + '</div></div>';
  }).join('');
  const top = Math.max(d.aim * 2.5, ...d.fps.map((f) => f.fps), 1);
  const fps = d.fps.length ? '<div class="box"><div class="k">' + esc(d.fpsHead) + '</div>' + d.fps.map((f) => {
    const w = Math.min(100, Math.round(f.fps / top * 100)); const m = Math.min(100, Math.round(d.aim / top * 100));
    const c = f.fps >= d.aim ? '#2f9e5b' : f.fps >= d.aim * 0.75 ? '#d9952b' : '#d64545';
    return '<div class="g"><span>' + esc(f.game) + '</span><b>' + (f.fps ? 'about ' + f.fps + ' fps' : 'no estimate') + '</b><span class="bar"><i style="width:' + w + '%;background:' + c + '"></i>' + (d.aim ? '<s style="left:' + m + '%"></s>' : '') + '</span></div>';
  }).join('') + (d.aim ? '<div class="b">The line marks ' + d.aim + ' fps' + (d.aim === 60 ? ', smooth play' : '') + '. Estimates from published benchmarks.</div>' : '') + '</div>' : '';
  const contact = [d.shop.phone, d.shop.email].filter(Boolean).map(esc).join(' &middot; ') + (d.shop.address ? '<br>' + esc(d.shop.address) : '') + (d.shop.website ? '<br>' + esc(d.shop.website) : '');
  const brand = d.logo ? '<img class="logo" alt="' + esc(d.shop.name) + '" src="' + esc(d.logo) + '">' : '<div class="brand">' + esc(d.shop.name || 'Your PC shop') + '</div>';
  const who = [d.customer ? 'Prepared for <b>' + esc(d.customer) + '</b>' : '', esc(d.date), d.ref ? esc(d.ref) : ''].filter(Boolean).join(' &middot; ');
  return '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'
    + '<title>' + esc(d.title) + '</title><style>'
    + '@page{size:A4;margin:14mm 14mm 12mm}*{box-sizing:border-box}body{margin:0;font:12.5px/1.45 "Segoe UI",Arial,sans-serif;color:#18202c}'
    + '.head{display:flex;justify-content:space-between;gap:16px;align-items:center;border-bottom:3px solid ' + d.accent + ';padding-bottom:10px}'
    + '.logo{max-height:52px;max-width:260px}.brand{font-size:22px;font-weight:800;color:#0e1b33}.shop{text-align:right;font-size:11.5px;color:#4a5566}'
    + 'h1{font-size:23px;margin:14px 0 2px;color:#0e1b33}.sub{color:#4a5566;margin-bottom:12px}'
    + '.cols{display:flex;gap:18px}.left{flex:1.25;min-width:0}.right{flex:1;min-width:0}'
    + '.p{display:flex;gap:10px;align-items:center;border-bottom:1px solid #e6e9ef;padding:6px 0;break-inside:avoid}'
    + '.t{width:52px;height:52px;flex:none;border:1px solid #e6e9ef;border-radius:8px;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#fff}.t img{max-width:46px;max-height:46px}'
    + '.k{font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:#6b7686;font-weight:700}.n{font-weight:650}.b{font-size:11.5px;color:#4a5566}'
    + '.box{border:1px solid #e1e5ec;border-radius:10px;padding:11px 13px;margin-bottom:10px;break-inside:avoid}.price{font-size:30px;font-weight:800;color:#0e1b33;margin:2px 0}'
    + '.g{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 8px;margin:6px 0}.bar{flex-basis:100%;position:relative;height:7px;background:#eef1f6;border-radius:9px}.bar i{position:absolute;left:0;top:0;bottom:0;border-radius:9px}.bar s{position:absolute;top:-3px;bottom:-3px;width:2px;background:#18202c}'
    + '.foot{margin-top:12px;font-size:10.5px;color:#6b7686;border-top:1px solid #e6e9ef;padding-top:7px}'
    + '</style></head><body>'
    + '<div class="head"><div>' + brand + '</div><div class="shop">' + contact + '</div></div>'
    + '<h1>' + esc(d.title) + '</h1>' + (who ? '<div class="sub">' + who + '</div>' : '')
    + '<div class="cols"><div class="left">' + parts + '</div><div class="right">'
    + '<div class="box"><div class="k">Price, built and tested</div><div class="price">' + esc(d.price) + '</div><div class="b">' + esc(d.priceNote) + '</div></div>'
    + fps + (d.grow ? '<div class="box"><div class="k">Room to grow</div><div class="b">' + esc(d.grow) + '</div></div>' : '')
    + '</div></div>'
    + '<div class="foot">Prices checked with our supplier' + (d.date ? ' on ' + esc(d.date) : '') + ' and held for ' + d.validDays + ' days, subject to stock. Frame rates are estimates and vary with game updates and settings.</div>'
    + '</body></html>';
}

function handoutFileName(customer, date) {
  const clean = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return ['PC build', clean(customer), clean(date)].filter(Boolean).join(' - ') + '.pdf';
}

module.exports = { createStore, cleanBuild, cleanHandout, handoutHtml, handoutFileName, cleanUrl, SLOTS, _test: { cleanTgt, cleanParts, sigOf } };
