'use strict';

// Replacement battery finder, shown under the health card on the Battery tab.
// Works out which part numbers fit this laptop (from what the fitted pack reports
// to Windows, plus the synced parts database) and lists a short, vetted set of
// reputable UK sources. Four of them return live prices through the main-process
// supplier search; the rest open their own search page. Marketplaces (eBay,
// Amazon, AliExpress) are deliberately never searched from here.
(function () {
  // ---------- vetted sources ----------
  // group: 'maker' = the laptop maker or a reseller it authorises; 'spec' =
  // established UK specialist. brand: only shown when the laptop matches.
  // live: passed to window.parts.search (main pins which hosts it will fetch).
  const enc = encodeURIComponent;
  const SOURCES = [
    { id: 'hp', group: 'maker', name: 'HP Parts Store', tag: 'Maker', tagCls: 'genuine', brand: /\bhp\b|hewlett/i, term: 'hpspare',
      why: 'HP’s own UK parts store. Search by the HP spare number (like 933321-855), not the battery code.',
      url: (q) => q ? 'https://www.hp.com/gb-en/parts-store/search/products/' + enc(q) : 'https://www.hp.com/gb-en/parts-store/' },
    { id: 'dell', group: 'maker', name: 'Dell Parts UK', tag: 'Maker', tagCls: 'genuine', brand: /dell|alienware/i,
      why: 'Dell’s own UK parts store. Matches Dell part numbers (like 1VX1H).',
      url: (q) => q ? 'https://www.dell.com/en-uk/search/' + enc(q) : 'https://www.dell.com/en-gb/shop/dell-parts/partsforyourdell' },
    { id: 'lenovo', group: 'maker', name: 'Lenovo Parts Lookup', tag: 'Maker', tagCls: 'genuine', brand: /lenovo|thinkpad|ideapad|thinkbook|legion|yoga/i,
      why: 'Find the exact battery FRU number by serial before you buy.',
      url: () => 'https://support.lenovo.com/gb/en/parts-lookup' },
    { id: 'asus', group: 'maker', name: 'ASUS UK Part Shop', tag: 'Maker', tagCls: 'genuine', brand: /asus/i,
      why: 'ASUS genuine parts for repair shops. Free trade account (ACUK_Parts@asus.com). Search the code on the pack, like C31N1912.',
      url: (q) => q ? 'https://partshop.asus.com/uk/catalogsearch/result/?q=' + enc(q) : 'https://partshop.asus.com/uk/' },
    { id: 'microsoft', group: 'maker', name: 'Microsoft Store', tag: 'Maker', tagCls: 'genuine', brand: /microsoft|surface/i, term: 'model',
      why: 'Genuine Surface replacement batteries, searched by device name.',
      url: (q, ctx) => 'https://www.microsoft.com/en-gb/search/shop?q=' + enc(((ctx && ctx.model) || 'Surface') + ' replacement battery') },
    { id: 'apple', group: 'maker', name: 'Apple Self Service Repair', tag: 'Apple authorised', tagCls: 'genuine', brand: /apple|macbook/i,
      why: 'Genuine Mac parts from Apple’s authorised store. Needs the serial number.',
      url: () => 'https://selfservicerepair.eu/en-GB/home' },
    { id: 'samsung', group: 'maker', name: 'Samsung Parts', tag: 'Samsung authorised', tagCls: 'genuine', brand: /samsung|galaxy book/i,
      why: 'Samsung’s UK self-repair parts partner, for Galaxy Book models.',
      url: () => 'https://buysamsungparts.com/' },
    { id: 'framework', group: 'maker', name: 'Framework', tag: 'Maker', tagCls: 'genuine', brand: /framework/i,
      why: 'Framework’s own UK store.',
      url: () => 'https://frame.work/gb/en/products/battery' },
    { id: 'tekeurope', group: 'maker', name: 'Tekeurope', tag: 'HP authorised', tagCls: 'genuine', notBrand: { group: 'spec', tag: 'Specialist', tagCls: 'trade', why: 'UK parts specialist trading since 2004, also on HP’s authorised reseller list. 6-month warranty. Pick “New” when ordering.' }, brandIs: /\bhp\b|hewlett/i,
      why: 'On HP’s UK authorised parts reseller list. Trading since 2004. 6-month warranty. Pick “New” when ordering.',
      live: { live: 'woo', base: 'https://tekeurope.co.uk' },
      url: (q) => 'https://tekeurope.co.uk/?s=' + enc(q) + '&post_type=product' },
    { id: 'geniusparts', group: 'maker', name: 'Genius Parts', tag: 'Acer partner', tagCls: 'genuine',
      why: 'Official Acer parts partner. Also stocks genuine Dell and HP packs.',
      live: { live: 'shopify', base: 'https://geniusparts.co.uk' },
      url: (q) => 'https://geniusparts.co.uk/search?q=' + enc(q) },
    { id: 'ajparts', group: 'spec', name: 'AJ Parts', tag: 'Trade', tagCls: 'trade',
      why: 'UK parts specialist and Dell partner. Sells genuine packs and its own-brand replacements.',
      live: { live: 'shopify', base: 'https://www.ajparts.co.uk' },
      url: (q) => 'https://www.ajparts.co.uk/search?q=' + enc(q) },
    { id: 'target', group: 'spec', name: 'Target Components', tag: 'Trade', tagCls: 'trade', exVat: true,
      why: 'UK trade distributor. Shows your ex-VAT trade price once your account keys are saved in Settings → Supplier accounts.',
      live: { live: 'target' },
      url: () => 'https://www.targetcomponents.co.uk/' },
    { id: 'lambdatek', group: 'spec', name: 'LambdaTek', tag: 'Specialist', tagCls: 'trade',
      why: 'Strong part-number search. Lists the maker’s own pack beside BTI and Origin Storage. Prices shown ex VAT.',
      url: (q) => 'https://www.lambda-tek.com/shop/?region=GB&searchString=' + enc(q) },
    { id: 'laptopbattery', group: 'spec', name: 'LaptopBattery.co.uk', tag: 'Specialist', tagCls: 'trade',
      why: 'NRG Parts Ltd, Basingstoke, since 2006. Genuine and compatible packs, labelled.',
      url: (q) => 'https://laptopbattery.co.uk/search.php?search_query=' + enc(q) },
    { id: 'laptopsandspares', group: 'spec', name: 'Laptops and Spares', tag: 'Mostly compatible', tagCls: 'compat',
      why: 'IT Parts (Europe) Ltd, sister company to PSA Parts. 1-year warranty.',
      url: (q) => 'https://www.laptopsandspares.com/index.php?route=product/search&filter_name=' + enc(q) },
    { id: 'ifixit', group: 'spec', name: 'iFixit', tag: 'Specialist', tagCls: 'trade',
      why: 'Genuine and tested packs with repair guides. Ships to the UK from Germany, duties included.',
      url: (q) => 'https://www.ifixit.com/Search?query=' + enc(q) },
  ];

  // What the fitted pack's name (powercfg battery report "Id") says, per brand.
  // Patterns from real battery reports; each returns an orderable part or model
  // code, or nothing. Generic names ("Primary", "ASUS Battery") give nothing.
  const ID_RULES = [
    { re: /^DELL\s+([0-9A-Z]{5})[0-9A-Z]{2,3}$/i, pick: (m) => m[1] },
    { re: /^(\d{2}[A-Z]{2}\d{3}|4[25][NT]\d{4}|[5S]B1[0-9A-Z]{7}|L\d{2}[A-Z]\d[A-Z0-9]{3,4})$/i, pick: (m) => m[1] }, // Lenovo FRU / pack
    { re: /^(A[CLPS]\d{2}[A-Z][0-9A-Z]{2})$/i, pick: (m) => m[1] }, // Acer
    { re: /^([A-Z]{2}\d{2})\d{3}(XL)$/i, pick: (m) => m[1] + m[2] }, // HP family + Wh, e.g. SS03050XL -> SS03XL
    { re: /^(HB[0-9A-Z]{7,10})(-\d{2}[A-Z]?)?$/i, pick: (m) => m[1] }, // Huawei
    { re: /^(PA\d{4}U-\d[A-Z0-9]{3})$/i, pick: (m) => m[1] }, // Toshiba / Dynabook
    { re: /^([ABC]\d{2}N\d{4}(-\d)?)$/i, pick: (m) => m[1] }, // Asus label code, if ever reported
  ];
  function fittedPart(b) {
    const id = String((b && b.id) || '').trim();
    for (const r of ID_RULES) { const m = id.match(r.re); if (m) return r.pick(m).toUpperCase(); }
    const serial = String((b && b.serial) || '');
    const rz = serial.match(/RC30-?(\d{4})/i); // Razer puts the part in the serial
    if (rz) return 'RC30-' + rz[1];
    return '';
  }

  // ---------- state ----------
  let pc = null;          // this-PC detection (cached for the session)
  let pcTried = false;
  let pcDone = false;
  let db = null;          // synced parts database
  let dbTried = false;
  const extra = [];       // part numbers the tech typed from the label
  let expanded = false;   // healthy pack: the tech asked to see the options
  let live = null;        // { key, loading, items, perSupplier }
  let packsDb = null;     // battery cross-reference (battery-packs.json)
  let packsTried = false;
  const openCodes = new Set(); // pack ids whose full "sold as" list is expanded
  let host = null, lastData = null;
  let sayNode = null; // live-price announcements (persistent)

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(m) { const t = document.getElementById('toast'); if (!t) return; t.textContent = m; t.classList.add('toast--show'); setTimeout(() => t.classList.remove('toast--show'), 2200); }
  function openUrl(u) { if (u && window.sys && window.sys.openUrl) window.sys.openUrl(u); }
  function norm(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function money(n) { return '£' + Number(n).toFixed(2); }

  // Grading comes from battery-grade.js so every tab agrees.
  function primaryBattery(data) { return window.TMBattery ? window.TMBattery.primary(data) : null; }
  function wearOf(b) { return window.TMBattery ? window.TMBattery.wearOf(b) : null; }
  function lapPacks(data) { return window.TMBattery ? window.TMBattery.packs(data) : []; }

  // Best curated model in the parts database for this PC (same token match the
  // Parts tab uses), and its researched/pinned battery numbers.
  function dbModel() {
    if (!db || !db.models || !pc) return null;
    const q = ((pc.brand || '') + ' ' + (pc.friendly || pc.model || '')).toLowerCase();
    const toks = q.split(/[^a-z0-9]+/).filter((t) => t.length > 1);
    if (!toks.length) return null;
    // Every word with a digit in it (840, G6, T14) must match a whole word of
    // the entry, so "HP EliteBook 840 G6" never borrows the 840 G7's numbers.
    const must = toks.filter((t) => /\d/.test(t));
    if (!must.length) return null;
    let best = null, bestScore = 0, bestOwn = 0;
    for (const id of Object.keys(db.models)) {
      const m = db.models[id] || {};
      const own = new Set(((m.brand || '') + ' ' + (m.model || '')).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
      const hay = new Set([...own, ...((m.aliases || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))]);
      if (!must.every((t) => hay.has(t))) continue;
      // Most matched words wins; on a tie, the entry whose own name matches more
      // ("HP 255 G8" picks the 255 G8, not the 250 G8 that lists "255 g8" as an alias).
      let sc = 0, ownHits = 0; toks.forEach((t) => { if (hay.has(t)) { sc += 1; if (own.has(t)) ownHits += 1; } });
      if (sc > bestScore || (sc === bestScore && ownHits > bestOwn)) { bestScore = sc; bestOwn = ownHits; best = Object.assign({ id }, m); }
    }
    return best && bestScore >= 2 ? best : null;
  }
  function dbNumbers(m) {
    if (!m || !db || !db.entries) return [];
    const e = db.entries[m.id + '|battery'];
    return e && Array.isArray(e.numbers) ? e.numbers.filter((n) => n && n.pn) : [];
  }

  function brandText(b) { return [pc && pc.brand, pc && pc.manufacturer, pc && pc.friendly, b && b.id].filter(Boolean).join(' '); }
  function modelText() { return pc ? ((pc.brand ? pc.brand + ' ' : '') + (pc.friendly || pc.model || '')).trim() : ''; }

  // ---- battery cross-reference: which physical packs fit this laptop ----
  let codeIndex = null;   // normalised code -> pack id
  function packIndex() {
    if (codeIndex || !packsDb || !packsDb.packs) return codeIndex;
    codeIndex = new Map();
    for (const [id, p] of Object.entries(packsDb.packs)) { if (!p) continue; (Array.isArray(p.codes) ? p.codes : []).concat(p.primary || []).forEach((c) => { const k = norm(c); if (k.length >= 4 && !codeIndex.has(k)) codeIndex.set(k, id); }); }
    return codeIndex;
  }
  function packForCode(code) { const idx = packIndex(); const k = norm(code); return idx && k ? (idx.get(k) || null) : null; }
  // { packs: [{ id, pack, role, conf, differs, fitted, typed }], fittedKnown, note } or null (no data).
  function packView(b) {
    if (!packsDb || !packsDb.packs) return null;
    const rm = dbModel(); const entry = rm && packsDb.models ? packsDb.models[rm.id] : null;
    const list = [];
    const push = (id, extraProps) => { const pack = packsDb.packs[id]; if (!pack || list.some((x) => x.id === id)) return null; const row = Object.assign({ id, pack, role: 'standard', conf: pack.confidence, differs: '', fitted: false, typed: false }, extraProps || {}); list.push(row); return row; };
    if (entry && Array.isArray(entry.packs)) entry.packs.forEach((e) => e && push(e.pack, { role: e.role, conf: e.confidence, differs: e.differs || '' }));
    const mark = (code, typed) => {
      const id = packForCode(code); if (!id) return;
      const row = list.find((x) => x.id === id) || push(id, { role: 'standard', conf: packsDb.packs[id].confidence });
      if (row) { row.fitted = true; row.typed = row.typed || typed; }
    };
    extra.forEach((c) => mark(c, true));
    if (b) { mark(fittedPart(b), false); if (b.id) mark(b.id, false); }
    // Two-battery laptops: the other pack that is actually in the machine.
    lapPacks(lastData).filter((o) => o !== b).forEach((o) => {
      [fittedPart(o), o.id].forEach((code) => { const id = packForCode(code); if (!id) return; const row = list.find((x) => x.id === id) || push(id, { role: 'standard', conf: packsDb.packs[id].confidence }); if (row && !row.fitted) row.alsoFitted = true; });
    });
    if (!list.length) return null;
    // Nothing reports which pack is fitted: the design capacity Windows reads
    // often tells the candidates apart (e.g. 97 Wh vs 56 Wh).
    const fittedKnown = list.some((x) => x.fitted);
    if (!fittedKnown && b && window.TMBattery && window.TMBattery.capacityUsable(b)) {
      const dwh = Number(b.designCapacity) / 1000;
      const near = list.filter((x) => x.role === 'standard' && !x.alsoFitted && x.pack.wh && Math.abs(x.pack.wh - dwh) <= 3);
      const cands = list.filter((x) => x.role === 'standard' && !x.alsoFitted);
      if (near.length === 1 && cands.length > 1) { near[0].likely = true; near[0].likelyWh = Math.round(dwh); }
    }
    const rank = (x) => (x.fitted ? 0 : x.likely ? 1 : x.role === 'standard' && !x.alsoFitted ? 2 : x.alsoFitted ? 3 : 4);
    list.sort((a, c) => rank(a) - rank(c));
    return { packs: list, fittedKnown, likely: list.find((x) => x.likely) || null, note: entry ? entry.note || '' : '', modelId: rm ? rm.id : null };
  }
  // A few representative codes per pack to search with: the battery code plus a
  // maker spare/FRU number. Listings are then matched against EVERY code of the pack.
  const SPARE_RE = /^(L\d{5}-\d{3}|\d{6}-\d{3}|5B1\w{7}|SB1\w{7}|0[12][A-Z]{2}\d{3}|KT\.\w+)$/i;
  function searchCodes(pack) {
    const out = [pack.primary];
    const spare = (pack.codes || []).find((c) => SPARE_RE.test(c) && norm(c) !== norm(pack.primary));
    if (spare) out.push(spare);
    return out.filter(Boolean);
  }
  function termsFor(b, noView) {
    const out = [];
    const add = (pn) => { const v = String(pn || '').trim(); if (v && !out.some((x) => norm(x) === norm(v))) out.push(v); };
    extra.forEach(add);
    const view = noView ? null : packView(b);
    const own = view ? view.packs.filter((x) => !x.alsoFitted) : [];
    if (own.length) {
      own.forEach((x) => searchCodes(x.pack).forEach(add));
      return out.slice(0, 6);
    }
    add(fittedPart(b));
    dbNumbers(dbModel()).forEach((n) => add(n.pn));
    return out.slice(0, 4);
  }
  function termForSource(s, terms, ctx) {
    if (s.term === 'model') return ctx.model || '';
    if (s.term === 'hpspare') { const sp = terms.find((t) => /^(L\d{5}|\d{6})-\d{3}$/i.test(t)); if (sp) return sp; }
    return terms[0] || (ctx.model ? ctx.model + ' battery' : '');
  }

  // A listing title says "genuine" or "compatible"; anything else is unlabelled.
  function kindOf(title) {
    const t = String(title || '');
    if (/compatible|replacement|non[- ]?genuine|\bfor (dell|hp|lenovo|acer|asus|toshiba|msi|samsung)\b/i.test(t)) return 'compat';
    if (/\b(genuine|original|oem)\b/i.test(t)) return 'genuine';
    return '';
  }
  // The listing that best answers this source: its title must contain one of the
  // searched numbers (shops also return loose matches), in stock first, cheapest.
  function bestFor(id, terms) {
    if (!live || !live.items) return null;
    const keys = (terms || []).map(norm).filter((k) => k.length >= 4);
    const mine = live.items.filter((it) => it.supplierId === id && keys.some((k) => norm(it.title).includes(k)));
    if (!mine.length) return null;
    mine.sort((a, b) => (a.inStock === b.inStock ? 0 : a.inStock ? -1 : 1) || ((a.priceNum || 1e9) - (b.priceNum || 1e9)));
    return { item: mine[0], more: mine.length - 1 };
  }

  // Cheapest in-stock matching listing across the live sources (for the header).
  function bestOverall(terms, view) {
    let out = null;
    for (const s of SOURCES.filter((x) => x.live && !x.exVat)) {
      const codes = view ? view.packs.filter((x) => !x.alsoFitted).reduce((a, x) => a.concat(x.pack.codes || [], x.pack.primary || []), []).concat(extra) : terms;
      const r = bestFor(s.id, codes);
      if (r && r.item.priceNum != null && (!out || (r.item.inStock && !out.item.inStock) || (r.item.inStock === out.item.inStock && r.item.priceNum < out.item.priceNum))) out = { item: r.item, name: s.name };
    }
    return out;
  }
  async function checkLive(terms) {
    if (!(window.parts && window.parts.search) || !terms.length) return;
    const key = terms.join('|');
    live = { key, loading: true, items: [], perSupplier: [] };
    draw();
    const sups = SOURCES.filter((s) => s.live).map((s) => Object.assign({ id: s.id, name: s.name }, s.live));
    let r = null;
    try { r = await window.parts.search({ queries: terms, suppliers: sups }); } catch (e) { /* shown below */ }
    if (!live || live.key !== key) return; // superseded
    live = { key, loading: false, items: (r && r.items) || [], perSupplier: (r && r.perSupplier) || [], failed: !(r && r.ok) };
    draw();
  }

  // ---------- render ----------
  // Settles once the model / pack data / parts database lookups have finished,
  // so the Syncro note can include the part numbers the finder settles on.
  let readyP = Promise.resolve(); let pending = 0; let readyRes = null;
  function track(p) { pending += 1; if (pending === 1) readyP = new Promise((r) => { readyRes = r; }); return Promise.resolve(p).finally(() => { pending -= 1; if (!pending && readyRes) { readyRes(); readyRes = null; } }); }
  function ready(ms) { return Promise.race([readyP, new Promise((r) => setTimeout(r, ms || 4000))]); }
  function render(container, data) {
    host = container; lastData = data;
    if (!host) return;
    const b = data && data.hasBattery ? primaryBattery(data) : null;
    if (!b) return; // desktop / no battery: nothing to replace
    const card = el('section', 'drive-card bf');
    card.id = 'batteryFinder';
    host.appendChild(card);
    draw();
    if (!(window.parts && window.parts.thisPc)) pcDone = true;
    if (!pcTried && window.parts && window.parts.thisPc) {
      pcTried = true;
      track(window.parts.thisPc().then((r) => { if (r && r.ok) pc = r; }).catch(() => {}).finally(() => { pcDone = true; draw(); }));
    }
    if (!packsTried && window.batterypacks && window.batterypacks.get) {
      packsTried = true;
      track(window.batterypacks.get().then((r) => { if (r && r.ok && r.data && r.data.packs) { packsDb = r.data; codeIndex = null; } }).catch(() => {}).finally(draw));
    }
    if (!dbTried && window.partsdb && window.partsdb.get) {
      dbTried = true;
      track(window.partsdb.get().then((d) => { if (d && d.models) db = d; }).catch(() => {}).finally(draw));
    }
  }

  function draw() {
    const card = host && host.querySelector('#batteryFinder');
    if (!card || !lastData) return;
    const b = primaryBattery(lastData);
    if (!b) return;
    // Keep keyboard focus on the same control across the redraw (read it
    // before the card is emptied).
    const ae = document.activeElement;
    const focusKey = ae && card.contains(ae) ? (ae.id ? '#' + ae.id : ae.getAttribute('data-fk') ? '[data-fk="' + ae.getAttribute('data-fk') + '"]' : null) : null;
    const focusText = ae && card.contains(ae) && !focusKey ? (ae.tagName + '|' + ae.textContent) : null;
    card.innerHTML = '';
    const wear = wearOf(b);
    const g = window.TMBattery ? window.TMBattery.band(wear) : { cls: 'warn', short: 'Health unknown', key: 'unknown', health: null };
    const health = g.health;
    const pill = [g.cls, g.key === 'good' || g.key === 'fair' ? 'No replacement needed' : g.key === 'unknown' ? 'Wear unknown' : g.key === 'worn' ? 'Worth quoting' : 'Replacement recommended'];
    try { drawBody(card, b, wear, health, pill); } finally { restoreFocus(card, focusKey, focusText); }
  }
  function restoreFocus(card, key, txt) {
    let t = null;
    try { if (key) t = card.querySelector(key); } catch { t = null; }
    if (!t && txt) t = Array.from(card.querySelectorAll('button, input, summary, [tabindex]')).find((n) => (n.tagName + '|' + n.textContent) === txt) || null;
    if (t && typeof t.focus === 'function' && document.activeElement !== t) t.focus({ preventScroll: true });
  }
  function drawBody(card, b, wear, health, pill) {

    const head = el('div', 'bf-head');
    const h = el('h2', 'bf-title');
    h.appendChild(batteryIcon());
    h.appendChild(document.createTextNode('Replacement battery'));
    head.appendChild(h);
    head.appendChild(el('span', 'bf-pill bf-pill--' + pill[0], pill[1]));
    card.appendChild(head);

    if (wear != null && wear < 25 && !expanded) {
      const q = el('div', 'bf-quiet');
      q.appendChild(el('p', 'muted', 'This battery is healthy, so the finder stays out of the way.'));
      const btn = el('button', 'btn btn--ghost btn--sm', 'Show replacement options'); btn.type = 'button';
      btn.addEventListener('click', () => { expanded = true; draw(); const lead = card.querySelector('.bf-lead'); if (lead) { lead.tabIndex = -1; lead.focus({ preventScroll: true }); } });
      q.appendChild(btn);
      card.appendChild(q);
      return;
    }

    const lead = wear == null
      ? 'Windows didn’t report this pack’s design capacity, so wear is unknown. These are the part numbers that fit and where to buy one safely.'
      : wear >= 25
        ? 'This pack is down to ' + health + '% of its design capacity. These are the part numbers that fit this laptop and where to buy one safely.'
        : 'For when the customer asks anyway, or the pack is swollen despite reading healthy.';
    const all = lapPacks(lastData);
    const which = all.length > 1 ? 'For battery ' + (all.indexOf(b) + 1) + ' of ' + all.length + (b.id ? ' (' + b.id + ')' : '') + ', the one that most needs attention. ' : '';
    card.appendChild(el('p', 'bf-lead', which + lead));
    const actions = el('div', 'bf-actions');
    if (window.tmParts && window.tmParts.openBattery) {
      const qp = el('button', 'btn btn--ghost btn--sm', 'Quote in Parts'); qp.type = 'button'; qp.setAttribute('data-fk', 'quote');
      qp.addEventListener('click', () => { const t = termsFor(b); window.tmParts.openBattery(t[0] || (modelText() ? modelText() + ' battery' : '')); });
      actions.appendChild(qp);
    }
    card.appendChild(actions);

    // This laptop
    card.appendChild(el('div', 'bf-sub', 'This laptop'));
    const kv = el('div', 'kv bf-kv');
    const add = (k, v) => { kv.append(el('div', 'kv__k', k), v instanceof Node ? v : el('div', 'kv__v', v)); };
    add('Model', !pcDone ? 'Identifying…' : (modelText() || 'Couldn’t identify this model'));
    const fp = el('div', 'kv__v');
    const capOk = window.TMBattery ? window.TMBattery.capacityUsable(b) : !!b.designCapacity;
    const bits = [b.manufacturer, b.chemistry, capOk && b.designCapacity ? (b.designCapacity / 1000).toFixed(1) + ' Wh design' : ''].filter(Boolean).join(' · ');
    fp.appendChild(document.createTextNode(bits + (bits ? ' · ' : '')));
    const fitted = fittedPart(b);
    if (b.id && b.id !== 'Primary' && fitted) { fp.appendChild(document.createTextNode('reports ')); fp.appendChild(el('code', null, b.id)); }
    else fp.appendChild(document.createTextNode('no part number reported to Windows'));
    add('Fitted pack', fp);
    card.appendChild(kv);

    // Packs that fit (battery cross-reference), or part numbers when there's no pack data
    const terms = termsFor(b);
    const rm = dbModel();
    const nums = dbNumbers(rm);
    const view = packView(b);
    if (view) drawPacks(card, view, b);
    else card.appendChild(el('div', 'bf-sub', 'Part numbers that fit'));
    if (view) { /* drawn above */ } else if (terms.length) {
      const row = el('div', 'bf-pns');
      terms.forEach((t) => {
        const isExtra = extra.some((x) => norm(x) === norm(t));
        const isFitted = norm(t) === norm(fitted);
        const n = nums.find((x) => norm(x.pn) === norm(t));
        const chip = el('button', 'bf-pn' + (isExtra || isFitted ? ' bf-pn--fitted' : ''));
        chip.type = 'button'; chip.title = 'Copy ' + t;
        chip.appendChild(el('code', null, t));
        if (n && n.confidence != null && !isFitted) chip.appendChild(el('span', 'bf-conf' + (n.confidence < 80 ? ' bf-conf--mid' : ''), (n.confirmed || n.confidence >= 100) ? 'yours' : n.confidence + '%'));
        const note = isExtra ? 'typed from the label' : isFitted ? 'reported by the fitted pack' : (n && n.note) || '';
        if (note) chip.appendChild(el('span', 'bf-pn__note', note));
        chip.addEventListener('click', () => { if (window.tmCopy) window.tmCopy(t).then((ok) => { if (ok) toast('Copied ' + t); }); });
        row.appendChild(chip);
      });
      card.appendChild(row);
      card.appendChild(el('p', 'bf-hint', 'Click a number to copy it.' + (nums.length ? ' Percentages are how well each number is corroborated in the parts database.' : '') + ' Always confirm against the label on the old pack before ordering.'));
    } else {
      card.appendChild(el('p', 'bf-hint', (modelText() ? 'No verified part number for the ' + modelText() + ' yet' : 'No part number yet') + ', and the pack doesn’t report one to Windows. Type the number printed on the old pack and every source below uses it.'));
    }
    const addRow = el('div', 'bf-add');
    const inp = el('input', 'bf-input'); inp.type = 'text'; inp.id = 'bfPnInput';
    inp.placeholder = terms.length ? 'Add another number from the pack label' : 'Part number from the pack label, e.g. A41-D15';
    inp.setAttribute('aria-label', 'Part number from the pack label');
    const addBtn = el('button', 'btn btn--ghost btn--sm', 'Use this number'); addBtn.type = 'button';
    const doAdd = () => {
      const v = inp.value.trim().toUpperCase().slice(0, 40);
      if (!v || !/[A-Z0-9]/.test(v)) return;
      if (!extra.some((x) => norm(x) === norm(v))) extra.unshift(v);
      live = null; draw();
    };
    addBtn.addEventListener('click', doAdd);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });
    addRow.append(inp, addBtn);
    card.appendChild(addRow);

    // Match before you buy
    card.appendChild(el('div', 'bf-sub', 'Match before you buy'));
    const match = el('div', 'bf-match');
    const mi = (t, d) => { const m = el('div', 'bf-match__item'); m.appendChild(el('b', null, t)); m.appendChild(el('span', null, d)); match.appendChild(m); };
    mi('Part number', 'Exact match, or listed by the laptop maker as interchangeable');
    mi(capOk && b.designCapacity ? 'Capacity near ' + Math.round(b.designCapacity / 1000) + ' Wh' : 'Capacity', 'A pack claiming much more than the original is a counterfeit tell');
    mi('Voltage and connector', 'Read both off the old pack label. A different voltage means a different cell count: never fit it');
    card.appendChild(match);

    // Sources
    const ctx = { model: modelText() };
    const bt = brandText(b);
    const shown = SOURCES.filter((s) => !s.brand || s.brand.test(bt))
      .map((s) => (s.brandIs && s.notBrand && !s.brandIs.test(bt) ? Object.assign({}, s, s.notBrand) : s))
      .sort((a, c) => (a.group === c.group ? 0 : a.group === 'maker' ? -1 : 1));
    const sh = el('div', 'bf-srchead');
    sh.appendChild(el('div', 'bf-sub', 'Reputable sources'));
    const liveKey = terms.join('|');
    const isLoading = !!(live && live.loading && live.key === liveKey);
    const priced = !!(live && !live.loading && live.key === liveKey);
    const lb = el('button', 'btn btn--primary btn--sm', isLoading ? 'Checking…' : priced ? 'Check again' : 'Check live prices');
    lb.type = 'button'; lb.id = 'bfLive';
    // While checking, the button stays focusable (marked busy) so keyboard focus isn't lost.
    lb.disabled = !terms.length;
    if (isLoading) { lb.setAttribute('aria-disabled', 'true'); lb.setAttribute('aria-busy', 'true'); }
    if (!terms.length) lb.title = 'Add a part number first';
    lb.addEventListener('click', () => { if (!isLoading) checkLive(terms); });
    // The two next steps sit at the top of the finder, with the best price found.
    {
      actions.insertBefore(lb, actions.firstChild);
      const best = priced ? bestOverall(terms, view) : null;
      if (best) { const bt = el('span', 'bf-best'); bt.append(document.createTextNode('Best found: '), el('b', null, money(best.item.priceNum)), document.createTextNode(' at ' + best.name + (best.item.inStock ? ', in stock' : ', out of stock'))); actions.appendChild(bt); }
    }
    card.appendChild(sh);
    if (priced && live.failed) card.appendChild(el('p', 'bf-hint bf-hint--warn', 'Live prices couldn’t be fetched. Check the connection, or open each source below.'));
    // One status node reused across redraws, so its text change is announced.
    if (!sayNode) { sayNode = el('div', 'tm-sr-only'); sayNode.setAttribute('role', 'status'); sayNode.setAttribute('aria-live', 'polite'); }
    if (sayNode.parentNode !== card.parentNode) card.after(sayNode); // outside the redrawn card
    const msg = isLoading ? 'Checking live prices…' : priced ? (live.failed ? 'Live prices couldn’t be fetched.' : (live.items || []).length ? 'Live prices updated.' : 'No live prices found for these numbers.') : '';
    if (sayNode.textContent !== msg) setTimeout(() => { if (sayNode) sayNode.textContent = msg; }, 50);

    const list = el('div', 'bf-srcs');
    let lastGroup = '';
    shown.forEach((s) => {
      if (s.group !== lastGroup) { lastGroup = s.group; list.appendChild(el('div', 'bf-grp', s.group === 'maker' ? 'Maker and authorised resellers' : 'Established specialists')); }
      const row = el('div', 'bf-src');
      const mid = el('div', 'bf-src__mid');
      const name = el('div', 'bf-src__name', s.name);
      name.appendChild(el('span', 'bf-tag bf-tag--' + s.tagCls, s.tag));
      mid.appendChild(name);
      mid.appendChild(el('div', 'bf-src__why', s.why));
      row.appendChild(mid);

      const price = el('div', 'bf-src__price');
      const q = termForSource(s, terms, ctx);
      let openHref = s.url(q, ctx);
      if (s.live) {
        const ps = priced ? (live.perSupplier || []).find((p) => p.id === s.id) : null;
        // With pack data: best listing for the fitted/standard pack(s), then any different pack that also fits.
        // Once the fitted pack is known, only it supplies the headline price; any other pack is "Other pack".
        const mainPacks = view ? (view.fittedKnown ? view.packs.filter((x) => x.fitted) : view.likely ? [view.likely] : view.packs.filter((x) => x.role === 'standard' && !x.alsoFitted)) : [];
        const altPacks = view ? view.packs.filter((x) => !mainPacks.includes(x) && !x.alsoFitted) : [];
        const codesOf = (rows) => rows.reduce((a, x) => a.concat(x.pack.codes || [], x.pack.primary || []), []).concat(extra);
        const ownPacks = view ? view.packs.filter((x) => !x.alsoFitted) : [];
        const best = priced ? bestFor(s.id, view && (mainPacks.length || ownPacks.length) ? codesOf(mainPacks.length ? mainPacks : ownPacks) : terms) : null;
        const altBest = priced && altPacks.length ? bestFor(s.id, codesOf(altPacks)) : null;
        if (isLoading) { const sp = el('span', 'spinner bf-spin'); sp.setAttribute('aria-hidden', 'true'); price.appendChild(sp); }
        else if (best) {
          const it = best.item;
          price.appendChild(el('div', 'bf-cost', (it.priceNum != null ? money(it.priceNum) : it.price) + (s.exVat ? ' ex VAT' : '')));
          const k = kindOf(it.title);
          const meta = el('div', 'bf-stock');
          meta.appendChild(el('span', it.inStock ? 'bf-stock--in' : null, it.inStock ? 'In stock' : 'Out of stock'));
          meta.appendChild(document.createTextNode(' · '));
          meta.appendChild(el('span', 'bf-kind--' + (k || 'none'), k === 'genuine' ? 'Genuine' : k === 'compat' ? 'Compatible' : 'Not stated'));
          if (best.more > 0) meta.appendChild(document.createTextNode(' · ' + best.more + ' more'));
          price.appendChild(meta);
          if (altBest && altBest.item.priceNum != null) price.appendChild(el('div', 'bf-alt', 'Other pack ' + money(altBest.item.priceNum)));
          const mt = matchedCode(it.title, view);
          row.title = it.title + (mt ? '\nMatched ' + mt : '');
          if (it.url) openHref = it.url;
        } else if (altBest) {
          const it = altBest.item;
          price.appendChild(el('div', 'bf-cost', it.priceNum != null ? money(it.priceNum) : it.price));
          price.appendChild(el('div', 'bf-stock' + (it.inStock ? ' bf-stock--in' : ''), it.inStock ? 'In stock' : 'Out of stock'));
          price.appendChild(el('div', 'bf-alt', 'Other pack, not the fitted one'));
          row.title = it.title;
          if (it.url) openHref = it.url;
        } else if (priced && ps && ps.status === 'open') price.appendChild(el('span', 'bf-dash', s.id === 'target' ? 'add keys in Settings' : 'open to check'));
        else if (priced && ps && ps.status === 'blocked') price.appendChild(el('span', 'bf-dash', 'couldn’t reach'));
        else if (priced) price.appendChild(el('span', 'bf-dash', 'no exact match'));
        else price.appendChild(el('span', 'bf-dash', '—'));
      } else price.appendChild(el('span', 'bf-dash', 'Open to check'));
      row.appendChild(price);

      const open = el('button', 'btn btn--sm btn--ghost', 'Open ↗'); open.type = 'button'; open.setAttribute('data-fk', 'open-' + s.id);
      open.setAttribute('aria-label', 'Open ' + s.name);
      open.addEventListener('click', () => openUrl(openHref));
      row.appendChild(open);
      list.appendChild(row);
    });
    card.appendChild(list);

    const foot = el('div', 'bf-foot');
    foot.appendChild(alertIcon());
    const ft = el('div');
    ft.appendChild(el('strong', null, 'Marketplaces are left out on purpose. '));
    ft.appendChild(document.createTextNode('eBay, Amazon and AliExpress listings are where most counterfeit and uncertified lithium packs come from, so they are never searched from this tab. Live results are tagged from the listing title; check the listing before ordering. '));
    foot.appendChild(ft);
    card.appendChild(foot);
  }

  function matchedCode(title, view) {
    if (!view) return '';
    const t = norm(title);
    for (const x of view.packs) for (const c of (x.pack.codes || [])) { const k = norm(c); if (k.length >= 4 && t.includes(k)) return c; }
    return '';
  }
  function copyCode(c) { if (window.tmCopy) window.tmCopy(c).then((ok) => { if (ok) toast('Copied ' + c); }); }
  // Pack cards: specs, every number each pack is sold under, and what changes for a different pack.
  function drawPacks(card, view, b) {
    card.appendChild(el('div', 'bf-sub', 'Packs that fit'));
    const standards = view.packs.filter((x) => x.role === 'standard' && !x.fitted && !x.alsoFitted);
    if (!view.fittedKnown && standards.length > 1) card.appendChild(el('p', 'bf-choose', view.likely
      ? 'This model shipped with more than one pack. Windows doesn\u2019t give the part number, but the ' + view.likely.likelyWh + ' Wh design capacity matches ' + view.likely.pack.primary + '. Confirm against the label on the old pack.'
      : 'This model shipped with more than one pack, and Windows doesn\u2019t say which is fitted. Check the label on the old pack, or type its number below.'));
    const fittedRow = view.packs.find((x) => x.fitted);
    const wrap = el('div', 'bf-packs' + (!view.fittedKnown && standards.length > 1 ? ' bf-packs--two' : ''));
    view.packs.forEach((x) => {
      const p = x.pack;
      const badge = x.fitted ? ['fitted', x.typed ? 'From the label' : 'Fitted'] : x.alsoFitted ? ['std', 'Other battery in this laptop'] : x.likely ? ['std', 'Likely fitted'] : x.role === 'alternative' ? ['alt', 'Also fits'] : (view.fittedKnown ? ['std', 'Other standard pack'] : standards.length > 1 ? ['std', 'Possible fit'] : ['std', 'Fits this laptop']);
      const c = el('div', 'bf-pack bf-pack--' + badge[0]);
      const top = el('div', 'bf-pack__top');
      top.appendChild(el('span', 'bf-badge bf-badge--' + badge[0], badge[1]));
      const code = el('button', 'bf-pack__code', p.primary); code.type = 'button'; code.setAttribute('data-fk', 'code-' + x.id); code.title = 'Copy ' + p.primary; code.addEventListener('click', () => copyCode(p.primary));
      top.appendChild(code);
      const spec = el('span', 'bf-spec');
      const ref = fittedRow && fittedRow !== x ? fittedRow.pack : null;
      const chip = (txt, differs) => spec.appendChild(el('span', differs ? 'bf-spec--diff' : null, txt));
      if (p.wh) chip(p.wh + ' Wh', ref && ref.wh && Math.abs(ref.wh - p.wh) > 2);
      if (p.cells) chip(p.cells + '-cell', ref && ref.cells && ref.cells !== p.cells);
      if (p.volts) chip(p.volts + ' V', ref && ref.volts && Math.abs(ref.volts - p.volts) > 0.35);
      top.appendChild(spec);
      if (x.conf != null) top.appendChild(el('span', 'bf-conf bf-pack__conf' + (x.conf < 80 ? ' bf-conf--mid' : ''), x.conf + '%'));
      c.appendChild(top);
      const aka = el('div', 'bf-aka'); aka.appendChild(el('span', 'bf-aka__lbl', 'Sold as'));
      const others = (p.codes || []).filter((k) => norm(k) !== norm(p.primary));
      const open = openCodes.has(x.id); const LIMIT = 8;
      (open ? others : others.slice(0, LIMIT)).forEach((k) => {
        const isWin = b && norm(k) === norm(b.id) && norm(k) !== norm(p.primary);
        const ch = el('button', 'bf-chip' + (isWin ? ' bf-chip--win' : ''), k); ch.type = 'button'; ch.setAttribute('data-fk', 'chip-' + x.id + '-' + norm(k)); ch.title = isWin ? 'The number Windows reports' : 'Copy ' + k;
        ch.addEventListener('click', () => copyCode(k)); aka.appendChild(ch);
      });
      if (others.length > LIMIT) { const more = el('button', 'bf-chip bf-chip--more', open ? 'Show fewer' : '+' + (others.length - LIMIT) + ' more'); more.type = 'button'; more.setAttribute('data-fk', 'more-' + x.id); more.addEventListener('click', () => { if (open) openCodes.delete(x.id); else openCodes.add(x.id); draw(); }); aka.appendChild(more); }
      if (!others.length) aka.appendChild(el('span', 'bf-hint', 'No other numbers known'));
      c.appendChild(aka);
      if (x.differs) { const d = el('div', 'bf-differs'); d.appendChild(alertIcon()); d.appendChild(el('span', null, x.differs)); c.appendChild(d); }
      wrap.appendChild(c);
    });
    card.appendChild(wrap);
    card.appendChild(el('p', 'bf-hint', 'Click any number to copy it. Percentages are how well each pack is corroborated by maker sources and UK listings. Always confirm against the label on the old pack before ordering.'));
    if (view.note) {
      const det = el('details', 'bf-notes'); det.appendChild(el('summary', null, 'Research notes for this model')); det.appendChild(el('p', null, view.note)); card.appendChild(det);
    }
  }

  function svgIcon(cls, paths) {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', cls);
    paths.forEach(([tag, attrs]) => { const p = document.createElementNS(NS, tag); Object.keys(attrs).forEach((k) => p.setAttribute(k, attrs[k])); s.appendChild(p); });
    return s;
  }
  function batteryIcon() { return svgIcon('bf-ico bf-ico--accent', [['rect', { x: 1, y: 6, width: 18, height: 12, rx: 2, ry: 2 }], ['line', { x1: 23, y1: 13, x2: 23, y2: 11 }]]); }
  function alertIcon() { return svgIcon('bf-ico bf-ico--warn', [['path', { d: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z' }], ['line', { x1: 12, y1: 9, x2: 12, y2: 13 }], ['line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }]]); }

  // Part numbers the finder settled on, for the Syncro note.
  function summary(data) {
    const b = data && data.hasBattery ? primaryBattery(data) : null;
    if (!b) return [];
    const view = packView(b);
    if (view) {
      // Never fall back to the other battery's pack: that's the healthy one.
      const own = view.packs.filter((x) => !x.alsoFitted);
      const main = view.fittedKnown ? own.filter((x) => x.fitted) : view.likely ? [view.likely] : own.filter((x) => x.role === 'standard');
      const use = main.length ? main : own;
      if (use.length) return [...new Set(use.reduce((a, x) => a.concat(searchCodes(x.pack)), []))].slice(0, 6);
      return termsFor(b, true);
    }
    return termsFor(b);
  }

  window.TMBatteryFinder = { render, summary, ready, _test: { fittedPart, kindOf, searchCodes, packView: (b) => packView(b), setData: (pd, d, p) => { packsDb = pd; codeIndex = null; db = d; pc = p; pcDone = true; } } };
})();
