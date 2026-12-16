'use strict';

// Parts & Quotes tab: iPhone / iPad screen + battery and laptop-screen finder
// with instant customer quotes. Trade prices and supplier links are editable and
// saved to the portable tools.json (travel on the stick). Each part can be copied,
// quoted onto the active Syncro ticket as a note, or added to it as a billable
// line item (which also keeps the matching catalogue product in sync).
(function () {
  const D = window.TM_PARTS || {};
  const els = {};
  let store = { settings: { shopFee: 35, markupValue: 15, markupType: 'amount', includeVat: true }, prices: {}, urls: {}, laptopCost: {}, laptopSuppliers: {}, services: [] };
  // The part last priced on this tab (its trade price edited, or added to a
  // ticket), for "Diagnosis and quote". Memory only, for this run of the app.
  let lastPriced = null; // { name, description, trade }
  function notePriced(name, description, trade) {
    const t = Number(trade);
    if (!name || !Number.isFinite(t) || t < 0) return;
    lastPriced = { name: String(name), description: String(description || name), trade: t };
  }
  let sub = 'phone', tier = 'preferred', lq = '', lkind = 'screen', ptype = 'screen';
  function ptDef() { return (D.partTypes || []).find((t) => t.id === ptype) || { id: ptype, label: ptype, short: 'Part', search: ptype, gotchas: '' }; }
  function isDb() { return ptype === 'screen' || ptype === 'battery'; }
  function setPtype(v) { ptype = v; lkind = (v === 'screen') ? 'screen' : 'battery'; }
  let partsDb = { entries: {} };
  // The researched database files the lid under 'lid' and the fan under 'fan';
  // this tab calls them 'lcdback' and 'cooling'. Look up and save under the
  // database's name, and still read anything already pinned under the tab's
  // own name so nothing is lost.
  const DB_PART = { lcdback: 'lid', cooling: 'fan' };
  function dbPart(t) { return DB_PART[t] || t; }
  function dbPartKeys(t) { const d = dbPart(t); return d === t ? [t] : [d, t]; }
  // Saved numbers for a model + the current part type, from every key that can hold them.
  // Each number is returned with the key's part name (_part) so a removal goes to the right entry.
  function numbersFor(rm) {
    if (!rm) return [];
    const id = dbModelIdFor(rm); const ent = partsDb.entries || {}; const out = []; const seen = {};
    dbPartKeys(ptype).forEach((part) => {
      const e = ent[id + '|' + part];
      ((e && Array.isArray(e.numbers)) ? e.numbers : []).forEach((n) => {
        const k = String(n && n.pn).toUpperCase(); if (!n || seen[k]) return;
        seen[k] = true; out.push(Object.assign({}, n, { _part: part }));
      });
    });
    return out;
  }
  function pinnedFor(rm) { return numbersFor(rm); }
  let detect = null; // last "this PC" detection, for the banner
  let syncroBusy = false; // guards the Syncro write calls against a double-click creating duplicates
  let liveResults = null; // { query, loading, items, perSupplier } for in-app price compare
  const EDID_MAKERS = { AUO: 'AU Optronics', BOE: 'BOE', LGD: 'LG Display', SHP: 'Sharp', CMN: 'Innolux', CMO: 'Innolux', INL: 'Innolux', SDC: 'Samsung', SEC: 'Samsung', SAM: 'Samsung', IVO: 'InfoVision', PnP: '', APP: 'Apple', LEN: 'Lenovo' };
  let phoneModel = '14pm';
  let ipadModel = (D.ipads && D.ipads[0] ? D.ipads[0].id : '');
  let loaded = false;

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  // Element holding a line icon followed by text (falls back to text alone).
  function iel(tag, cls, icon, text) { const n = el(tag, cls); if (window.TMIcon) n.appendChild(window.TMIcon.label(icon, text, 'tm-ico--sm')); else n.textContent = text; return n; }
  function icoOnly(cls, icon) { const n = el('span', cls); if (window.TMIcon) n.appendChild(window.TMIcon(icon)); return n; }
  function money(n) { return '£' + (Number(n) || 0).toFixed(2); }
  function escHtml(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function toast(m) { const t = $('#toast'); if (!t) return; t.textContent = m; t.classList.add('toast--show'); setTimeout(() => t.classList.remove('toast--show'), 2800); }
  function persist(patch) { if (window.parts && window.parts.save) window.parts.save(patch).then((r) => { if (r && r.ok === false) toast(r.error || 'That change could not be saved on the USB stick. Try again.'); }).catch(() => {}); }
  function openUrl(u) { if (window.sys && window.sys.openUrl) window.sys.openUrl(u); }
  function copyText(txt, msg) { window.tmCopy(txt).then((ok) => { if (ok) toast(msg || 'Copied.'); }); }

  // ---- device helpers (iPhone + iPad share one engine) ----
  function deviceById(id) { return (D.iphones || []).find((x) => x.id === id) || (D.ipads || []).find((x) => x.id === id); }
  function isIpad(id) { return !!(D.ipads || []).find((x) => x.id === id); }
  function baseScreen(i) { return 42 + ((D.iphones.length - 1 - (i < 0 ? 8 : i)) * 5); }
  function baseBattery(i) { return 16 + ((D.iphones.length - 1 - (i < 0 ? 8 : i)) * 1.5); }
  function screenBaseOf(id) { const ip = (D.ipads || []).find((x) => x.id === id); if (ip) return ip.screenBase; return baseScreen((D.iphones || []).findIndex((x) => x.id === id)); }
  function batteryBaseOf(id) { const ip = (D.ipads || []).find((x) => x.id === id); if (ip) return ip.batteryBase; return baseBattery((D.iphones || []).findIndex((x) => x.id === id)); }
  function screenSuppliersAll(id) { return isIpad(id) ? (D.ipadScreenSuppliers || []) : (D.screenSuppliers || []); }
  function batterySuppliersAll(id) { return isIpad(id) ? (D.ipadBatterySuppliers || []) : (D.batterySuppliers || []); }

  // ---- pricing maths ----
  function basePrice(trade) { // customer price EXCLUDING VAT (part + fee + markup)
    const s = store.settings;
    let v = (Number(trade) || 0) + (Number(s.shopFee) || 0);
    if (s.markupType === 'amount') v += (Number(s.markupValue) || 0);
    else v += v * ((Number(s.markupValue) || 0) / 100);
    return v;
  }
  // Round the ex-VAT figure to pence FIRST, then add VAT: Syncro is sent the
  // rounded ex-VAT price and adds 20% itself, so this is what it will bill.
  function quote(trade) { return addVat(Math.round(basePrice(trade) * 100) / 100); }
  // VAT on an ex-VAT amount that is already in pence, when VAT is switched on.
  // Shared with "Diagnosis and quote" (window.TMPartsPricing) so both add it the same way.
  function addVat(ex) { const e = Math.round((Number(ex) || 0) * 100) / 100; return store.settings.includeVat ? Math.round(e * 120) / 100 : e; }
  // Profit badge. Margin is gross margin on the EX-VAT customer price:
  // profit = (part + shop fee + markup) - part cost; margin% = profit / ex-VAT price.
  // VAT is HMRC's, not profit, so it is excluded; card fees are not modelled.
  function profitOf(cost) { const c = Number(cost) || 0; const sellEx = basePrice(c); const profit = sellEx - c; const pct = sellEx > 0 ? (profit / sellEx) * 100 : 0; return { profit, pct, sellEx }; }
  function marginBadge(cost) {
    const c = Number(cost) || 0; if (!(c > 0)) return null;
    const { profit, pct } = profitOf(c);
    const cls = pct >= 50 ? 'parts-margin--hi' : pct >= 30 ? 'parts-margin--mid' : 'parts-margin--lo';
    const b = el('span', 'parts-margin ' + cls);
    b.appendChild(el('span', 'parts-margin__amt', '+' + money(profit)));
    b.appendChild(el('span', 'parts-margin__pct', Math.round(pct) + '%'));
    b.title = 'Profit ' + money(profit) + ' · ' + pct.toFixed(1) + '% gross margin of the ex-VAT price (part + fee + markup, minus cost). Excludes VAT and card fees.';
    return b;
  }
  function sTrade(id, sup) { const k = 's:' + id + '_' + sup.supplier; return store.prices[k] != null ? Number(store.prices[k]) : Math.max(12, screenBaseOf(id) + sup.off); }
  function bTrade(id, sup) { const k = 'b:' + id + '_' + sup.supplier; return store.prices[k] != null ? Number(store.prices[k]) : Math.max(8, batteryBaseOf(id) + sup.off); }
  function isCustom(prefix, id, supplier) { return store.prices[prefix + ':' + id + '_' + supplier] != null; }

  function cardSearchTerm(kind, dev, sup) {
    if (kind === 's') { const t = sup && sup.type ? (' ' + sup.type) : ''; return (dev.name || '') + t + ' screen'; }
    return (dev.name || '') + ' battery';
  }
  function buyUrl(kind, dev, sup, term) {
    const u = store.urls[kind + 'u:' + dev.id + '_' + sup.supplier];
    if (u) return u;
    const b = D.searchUrl[sup.supplier];
    return b ? b(term) : 'https://www.google.co.uk/search?q=' + encodeURIComponent(sup.supplier + ' ' + term);
  }

  // ---- inline edits ----
  async function editPrice(kind, id, sup, curr, redraw) {
    const v = await window.tmPrompt({
      title: 'Trade price',
      message: 'Trade price (£) for ' + sup.supplier + ' — ' + (kind === 's' ? 'screen' : 'battery') + '.\nLeave blank to reset to the estimate.',
      value: curr.toFixed(2),
    });
    if (v === null) return;
    const k = kind + ':' + id + '_' + sup.supplier;
    if (!v.trim()) delete store.prices[k]; else store.prices[k] = parseFloat(v) || 0;
    { const dev = deviceById(id) || {}; const lbl = kind === 's' ? 'Screen replacement' : 'Battery replacement'; notePriced((dev.name || 'Device') + ' — ' + lbl, lbl + (kind === 's' && sup.type ? (' — ' + sup.type) : '') + ' (fitting included)', kind === 's' ? sTrade(id, sup) : bTrade(id, sup)); }
    persist({ prices: store.prices }); redraw();
  }
  async function editUrl(kind, id, supplier, curr, redraw) {
    const v = await window.tmPrompt({
      title: 'Direct product link',
      message: 'Direct product link for ' + supplier + '.\nLeave blank to reset to a catalogue search.',
      value: curr,
    });
    if (v === null) return;
    const k = kind + 'u:' + id + '_' + supplier;
    if (v.trim()) {
      let web = false;
      try { const u = new URL(v.trim()); web = (u.protocol === 'https:' || u.protocol === 'http:') && v.trim().length <= 500; } catch (e) { web = false; }
      if (!web) { toast('That is not a web address, so it was not saved. Paste the full link, starting with https://'); return; }
    }
    if (!v.trim()) delete store.urls[k]; else store.urls[k] = v.trim();
    persist({ urls: store.urls }); redraw();
  }

  // ---- Syncro: add a part to the active ticket (billable line item + product sync) ----
  // A held Enter repeats the click on a focused button. For buttons that write
  // to Syncro, only the first press counts.
  function noRepeatEnter(btn) {
    if (btn) btn.addEventListener('keydown', (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });
    return btn;
  }
  async function addPartToTicket(dev, partLabel, sup, trade, btn) {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.id) { toast('Load a ticket in the top bar first.'); return; }
    if (!(window.syncro && window.syncro.addTicketPart)) { toast('Update the app to use this.'); return; }
    if (syncroBusy) { toast('A Syncro update is already running.'); return; }
    const name = (dev.name || 'Device') + ' — ' + partLabel;
    const exVat = Math.round(basePrice(trade) * 100) / 100;
    // The description prints on the customer's invoice, so it never names the
    // supplier, the supplier's listing or a stock code. Where the part came
    // from goes on the ticket as a private note instead (below).
    const desc = partLabel + (sup.type ? (' — ' + sup.type) : '') + ' (fitting included)';
    const source = ((sup.supplier || '') + (sup.product ? (' ' + sup.product) : '')).trim();
    notePriced(name, desc, trade);
    // Busy from here, before the wrong-customer question, so a second press
    // while it is open cannot start another add.
    syncroBusy = true;
    if (btn) btn.disabled = true;
    try {
      if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Add this part to the ticket'))) return;
      toast('Adding to ticket…');
      const r = await window.syncro.addTicketPart({ ticketId: t.id, name, description: desc, price: exVat, cost: Math.round(Number(trade) * 100) / 100, taxable: !!store.settings.includeVat });
      if (r && r.ok) {
        const act = r.productAction === 'created' ? ' · product created' : r.productAction === 'updated' ? ' · product price updated' : '';
        let noteMsg = '';
        if (source && window.syncro.postNote) {
          const body = '<p><strong>Part source</strong> (staff only): ' + escHtml(name) + '</p><p>' + escHtml(source) + '</p>';
          try { const n = await window.syncro.postNote({ ticketId: t.id, subject: 'Part source', body, hidden: true }); if (!(n && n.ok)) noteMsg = ' · supplier note not saved'; }
          catch (e2) { noteMsg = ' · supplier note not saved'; }
        }
        toast('Added to ticket #' + t.number + ' — ' + money(quote(trade)) + act + noteMsg);
      } else toast('Syncro: ' + ((r && r.message) || 'failed'));
    } catch (e) { toast('Syncro error.'); }
    finally { syncroBusy = false; if (btn) btn.disabled = false; }
  }

  // Build estimate line items for a phone/tablet quote (screen + battery).
  // Price is ex-VAT (Syncro applies tax from the taxable flag), cost is trade —
  // matching the per-line convention in addPartToTicket.
  function estimateLinesForMobile(id) {
    const d = deviceById(id) || {};
    const { scr, bat } = quoteParts(id);
    const taxable = !!store.settings.includeVat;
    const mk = (label, trade) => ({ item: (d.name || 'Device') + ' — ' + label, name: (d.name || 'Device') + ' — ' + label, price: Math.round(basePrice(trade) * 100) / 100, cost: Math.round(Number(trade) * 100) / 100, quantity: 1, taxable });
    const lines = [];
    if (scr) lines.push(mk('Screen replacement', sTrade(id, scr)));
    if (bat) lines.push(mk('Battery replacement', bTrade(id, bat)));
    return lines;
  }
  async function sendMobileQuoteToEstimate(id, btn) {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.id) { toast('Load a ticket in the top bar first.'); return; }
    if (!t.customerId) { toast('That ticket has no customer on file.'); return; }
    if (!(window.syncro && window.syncro.createEstimate)) { toast('Update the app to use this.'); return; }
    const lines = estimateLinesForMobile(id);
    if (!lines.length) { toast('No priced parts to quote.'); return; }
    if (syncroBusy) { toast('A Syncro update is already running.'); return; }
    const d = deviceById(id) || {};
    syncroBusy = true;
    if (btn) btn.disabled = true;
    try {
      if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Create this estimate'))) return;
      toast('Creating estimate…');
      const r = await window.syncro.createEstimate({ customerId: t.customerId, ticketId: t.id, name: (d.name || 'Device') + ' repair quote', lines });
      if (r && r.ok) {
        toast(r.message || 'Estimate created.');
        if (r.url && window.sys && window.sys.openUrl) { try { window.sys.openUrl(r.url); } catch { /* ignore */ } }
        if (window.TMJobs && !(Array.isArray(r.failed) && r.failed.length)) window.TMJobs.signal('quote', { text: 'Estimate sent', kind: 'ok' });
      } else { toast('Syncro: ' + ((r && r.message) || 'failed')); }
    } catch (e) { toast('Syncro error.'); }
    finally { syncroBusy = false; if (btn) btn.disabled = false; }
  }

  // ---- pricing settings bar ----
  function renderPricing() {
    const s = store.settings;
    els.pricing.innerHTML = '';
    function field(label, node) { const w = el('label', 'parts-field'); w.appendChild(el('span', null, label)); w.appendChild(node); return w; }
    const fee = el('input'); fee.type = 'number'; fee.step = '0.50'; fee.value = s.shopFee; fee.className = 'parts-input';
    fee.addEventListener('change', () => { s.shopFee = parseFloat(fee.value) || 0; persist({ settings: { shopFee: s.shopFee } }); renderBody(); });
    const mv = el('input'); mv.type = 'number'; mv.step = '0.50'; mv.value = s.markupValue; mv.className = 'parts-input';
    mv.addEventListener('change', () => { s.markupValue = parseFloat(mv.value) || 0; persist({ settings: { markupValue: s.markupValue } }); renderBody(); });
    const mt = el('select'); mt.className = 'parts-input';
    [['amount', '£ fixed'], ['percent', '% of part + fee']].forEach(([v, t]) => { const o = el('option', null, t); o.value = v; if (s.markupType === v) o.selected = true; mt.appendChild(o); });
    mt.addEventListener('change', () => { s.markupType = mt.value; persist({ settings: { markupType: s.markupType } }); renderPricing(); renderBody(); });
    const vat = el('input'); vat.type = 'checkbox'; vat.checked = s.includeVat !== false;
    const vatLabel = el('label', 'parts-field parts-field--check'); vatLabel.appendChild(vat); vatLabel.appendChild(el('span', null, 'Add 20% VAT'));
    vat.addEventListener('change', () => { s.includeVat = vat.checked; persist({ settings: { includeVat: s.includeVat } }); renderBody(); }); // renderBody redraws this bar, so the hint follows the tick

    els.pricing.appendChild(field('Shop / fitting fee (£)', fee));
    els.pricing.appendChild(field('Markup', mv));
    els.pricing.appendChild(field('Markup type', mt));
    els.pricing.appendChild(vatLabel);
    els.pricing.appendChild(el('span', 'muted parts-pricing__hint', 'Customer price = part + fee + markup' + (s.includeVat ? ' + VAT' : '') + '. Saved on the stick. ' + (s.includeVat
      ? 'Syncro gets the ex-VAT price and adds tax itself.'
      : 'VAT is off: parts and estimates go to Syncro marked not taxable, so Syncro will not add VAT. Tick “Add 20% VAT” first if this customer should be charged VAT.')));
  }

  function gotchaBox(title, text) {
    const b = el('div', 'parts-gotcha');
    b.appendChild(el('span', 'parts-gotcha__ico', '⚠'));
    const t = el('div'); t.appendChild(el('strong', null, title)); t.appendChild(el('p', 'muted', text));
    b.appendChild(t); return b;
  }
  function gotchaInline(text) { const d = el('div', 'parts-gotcha parts-gotcha--sm'); d.appendChild(el('span', 'parts-gotcha__ico', '⚠')); d.appendChild(el('p', 'muted', text)); return d; }
  function closeBar(pct) { const w = el('div', 'parts-bar'); const f = el('div', 'parts-bar__fill'); f.style.width = Math.max(0, Math.min(100, pct)) + '%'; w.appendChild(f); return w; }

  // ---- one supplier card (screen or battery, iPhone or iPad) ----
  function partCard(kind, dev, sup, redraw) {
    const id = dev.id;
    const trade = kind === 's' ? sTrade(id, sup) : bTrade(id, sup);
    const custom = isCustom(kind, id, sup.supplier);
    const term = cardSearchTerm(kind, dev, sup);
    const card = el('div', 'parts-card' + (sup.preferred ? ' parts-card--pref' : ''));
    const head = el('div', 'parts-card__head');
    const tags = el('div', 'parts-card__tags');
    tags.appendChild(el('span', 'parts-tag', sup.supplier));
    if (sup.preferred) tags.appendChild(iel('span', 'parts-tag parts-tag--pref', 'star', 'Preferred'));
    head.appendChild(tags);
    card.appendChild(head);
    card.appendChild(el('h4', 'parts-card__name', sup.product));
    const kv = el('div', 'parts-card__kv');
    function row(k, v, cls) { kv.appendChild(el('span', 'parts-card__k', k)); kv.appendChild(el('span', 'parts-card__v' + (cls ? ' ' + cls : ''), v)); }
    if (kind === 's') { row('Panel', sup.type || dev.panel); row('Closeness', sup.closeness + '%', 'good'); }
    else { row('Capacity', sup.capacity); row('Health', sup.health); }
    row('Warranty', sup.warranty);
    card.appendChild(kv);
    if (kind === 's') card.appendChild(closeBar(sup.closeness));

    // copyable precise search term (the "SKU" to paste into the supplier site)
    const skuRow = el('div', 'parts-sku');
    skuRow.appendChild(icoOnly('parts-sku__ico', 'search'));
    skuRow.appendChild(el('code', 'parts-sku__term', term));
    const cp = el('button', 'btn btn--ghost btn--sm', 'Copy');
    cp.addEventListener('click', (e) => { e.preventDefault(); copyText(term, 'Search term copied.'); });
    skuRow.appendChild(cp);
    card.appendChild(skuRow);

    // trade + quote + buy
    const foot = el('div', 'parts-card__foot');
    const left = el('div');
    const tradeLine = el('div', 'parts-card__trade');
    tradeLine.appendChild(el('span', 'muted', 'Trade: '));
    tradeLine.appendChild(el('strong', custom ? 'parts-custom' : null, money(trade)));
    const editP = el('button', 'btn btn--ghost btn--sm', custom ? 'Edit ✓' : 'Edit');
    editP.addEventListener('click', (e) => { e.preventDefault(); editPrice(kind, id, sup, trade, redraw); });
    tradeLine.appendChild(editP);
    left.appendChild(tradeLine);
    left.appendChild(el('div', 'parts-card__quote', 'Customer: ' + money(quote(trade))));
    { const mb = marginBadge(trade); if (mb) left.appendChild(mb); }
    foot.appendChild(left);
    const buy = el('button', 'btn btn--primary btn--sm', 'Buy part');
    buy.addEventListener('click', (e) => { e.preventDefault(); openUrl(buyUrl(kind, dev, sup, term)); });
    const editU = el('button', 'btn btn--ghost btn--sm', (store.urls[kind + 'u:' + id + '_' + sup.supplier] ? 'Link ✓' : 'Link'));
    editU.addEventListener('click', (e) => { e.preventDefault(); editUrl(kind, id, sup.supplier, buyUrl(kind, dev, sup, term), redraw); });
    const bwrap = el('div', 'parts-card__buy'); bwrap.appendChild(editU); bwrap.appendChild(buy);
    foot.appendChild(bwrap);
    card.appendChild(foot);

    // add to Syncro ticket as a billable line item
    const act = el('div', 'parts-card__act');
    const ticketBtn = el('button', 'btn btn--ghost btn--sm parts-ticketbtn', '＋ Add to ticket');
    noRepeatEnter(ticketBtn).addEventListener('click', (e) => { e.preventDefault(); addPartToTicket(dev, kind === 's' ? 'Screen replacement' : 'Battery replacement', sup, trade, ticketBtn); });
    act.appendChild(ticketBtn);
    card.appendChild(act);
    return card;
  }

  // ---- header quote (device-aware) ----
  function quoteParts(id) { const sl = screenSuppliersAll(id); const scr = sl.filter((s) => s.preferred)[0] || sl[0]; const bat = batterySuppliersAll(id)[0]; return { scr, bat }; }
  function quoteHtml(id) {
    const d = deviceById(id) || {}; const { scr, bat } = quoteParts(id);
    const vat = store.settings.includeVat ? 'inc. VAT' : 'ex. VAT';
    return '<p><strong>' + (d.name || 'Device') + ' repair quote</strong> (fitting included, ' + vat + ')</p><ul>' +
      (scr ? '<li>Screen replacement: <strong>' + money(quote(sTrade(id, scr))) + '</strong></li>' : '') +
      (bat ? '<li>Battery replacement: <strong>' + money(quote(bTrade(id, bat))) + '</strong></li>' : '') +
      '</ul><p><em>Prepared with TM Toolset &middot; ' + new Date().toLocaleDateString('en-GB') + '</em></p>';
  }
  function quoteText(id) {
    const d = deviceById(id) || {}; const { scr, bat } = quoteParts(id);
    const vat = store.settings.includeVat ? 'inc. VAT' : 'ex. VAT';
    return (d.name || 'Device') + ' repair quote (fitting included, ' + vat + '):\n' +
      (scr ? '- Screen replacement: ' + money(quote(sTrade(id, scr))) + '\n' : '') +
      (bat ? '- Battery replacement: ' + money(quote(bTrade(id, bat))) : '');
  }

  // ---- iPhone / iPad view (shared) ----
  function curModel() { return sub === 'ipad' ? ipadModel : phoneModel; }
  function setModel(v) { if (sub === 'ipad') ipadModel = v; else phoneModel = v; }

  function renderMobile() {
    const list = sub === 'ipad' ? (D.ipads || []) : (D.iphones || []);
    let dev = deviceById(curModel()); if (!dev) { dev = list[0]; setModel(dev.id); }
    const id = dev.id;
    const wrap = el('div', 'parts-view');

    const hc = el('div', 'info-card parts-head');
    const msel = el('select', 'parts-input parts-model');
    msel.setAttribute('aria-label', (sub === 'ipad' ? 'iPad' : 'iPhone') + ' model');
    list.forEach((x) => { const o = el('option', null, x.name + ' (' + x.a + ')'); o.value = x.id; if (x.id === id) o.selected = true; msel.appendChild(o); });
    msel.addEventListener('change', () => { setModel(msel.value); renderBody(); });
    const col1 = el('div', 'parts-head__col');
    col1.appendChild(el('label', 'parts-lbl', (sub === 'ipad' ? 'iPad' : 'iPhone') + ' model'));
    col1.appendChild(msel);
    col1.appendChild(el('p', 'muted parts-note', 'Display: ' + dev.panel));
    hc.appendChild(col1);

    const { scr, bat } = quoteParts(id);
    const priceBox = (label, val) => { const b = el('div', 'parts-price'); b.appendChild(el('div', 'parts-price__lbl', label)); b.appendChild(el('div', 'parts-price__val', money(val))); return b; };
    const col2 = el('div', 'parts-head__col parts-head__prices');
    col2.appendChild(priceBox('Screen (customer)', scr ? quote(sTrade(id, scr)) : 0));
    col2.appendChild(priceBox('Battery (customer)', bat ? quote(bTrade(id, bat)) : 0));
    hc.appendChild(col2);

    const col3 = el('div', 'parts-head__col parts-head__actions');
    const copyBtn = el('button', 'btn btn--ghost', 'Copy quote');
    copyBtn.addEventListener('click', () => copyText(quoteText(id), 'Quote copied.'));
    const tkBtn = noRepeatEnter(el('button', 'btn btn--primary', 'Quote → ticket note'));
    tkBtn.addEventListener('click', async () => {
      const t = window.activeTicket && window.activeTicket.get();
      if (!t || !t.id) { toast('Load a ticket in the top bar first.'); return; }
      if (syncroBusy) { toast('A Syncro update is already running.'); return; }
      syncroBusy = true; tkBtn.disabled = true;
      try {
        if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Add this quote to the ticket'))) return;
        const r = await window.syncro.postNote({ ticketId: t.id, subject: 'Repair quote', body: quoteHtml(id), hidden: true });
        toast(r && r.ok ? ('Quote note added to ticket #' + t.number + '.') : ('Syncro: ' + ((r && r.message) || 'failed')));
      } catch (e) { toast('Syncro error.'); }
      finally { syncroBusy = false; tkBtn.disabled = false; }
    });
    const estBtn = el('button', 'btn btn--ghost', 'Quote → estimate');
    estBtn.title = 'Create a Syncro estimate for this customer with the screen and battery lines';
    noRepeatEnter(estBtn).addEventListener('click', () => sendMobileQuoteToEstimate(id, estBtn));
    col3.appendChild(copyBtn); col3.appendChild(tkBtn); col3.appendChild(estBtn);
    hc.appendChild(col3);
    wrap.appendChild(hc);

    // screens
    wrap.appendChild(gotchaBox('Screen bench notes — ' + dev.name + ' (' + dev.a + ')', dev.screenGotchas));
    const stoolbar = el('div', 'parts-toolbar');
    stoolbar.appendChild(el('h3', 'parts-h3', 'Screen suppliers'));
    const seg = el('div', 'parts-seg');
    const bt1 = iel('button', 'btn btn--sm' + (tier === 'preferred' ? ' btn--primary' : ' btn--ghost'), 'star', 'Preferred');
    bt1.setAttribute('aria-pressed', String(tier === 'preferred'));
    bt1.addEventListener('click', () => { tier = 'preferred'; renderBody(); });
    const bt2 = el('button', 'btn btn--sm' + (tier === 'all' ? ' btn--primary' : ' btn--ghost'), 'All ' + screenSuppliersAll(id).length + ' tiers');
    bt2.setAttribute('aria-pressed', String(tier === 'all'));
    bt2.addEventListener('click', () => { tier = 'all'; renderBody(); });
    seg.appendChild(bt1); seg.appendChild(bt2); stoolbar.appendChild(seg);
    wrap.appendChild(stoolbar);
    const sgrid = el('div', 'parts-grid');
    screenSuppliersAll(id).filter((s) => (tier === 'preferred' ? s.preferred : true)).forEach((sup) => sgrid.appendChild(partCard('s', dev, sup, renderBody)));
    wrap.appendChild(sgrid);

    // batteries
    wrap.appendChild(gotchaBox('Battery bench notes — ' + dev.name, dev.batteryGotchas));
    wrap.appendChild(el('h3', 'parts-h3', 'Battery suppliers'));
    const bgrid = el('div', 'parts-grid');
    batterySuppliersAll(id).forEach((sup) => bgrid.appendChild(partCard('b', dev, sup, renderBody)));
    wrap.appendChild(bgrid);

    // competitor benchmark (iPhone only — we hold retail data for phones)
    if (sub === 'phone' && (D.competitors || []).length) {
      const comp = el('div', 'info-card');
      comp.appendChild(el('h3', 'parts-h3', 'Local competitor screen prices — ' + dev.name));
      const cgrid = el('div', 'parts-comp');
      (D.competitors || []).forEach((c) => {
        const cc = el('div', 'parts-comp__cell');
        cc.appendChild(el('div', 'parts-comp__name', c.name));
        cc.appendChild(el('div', 'parts-comp__loc', c.loc));
        cc.appendChild(el('div', 'parts-comp__price', '£' + (c.prices[id] || '—')));
        cgrid.appendChild(cc);
      });
      comp.appendChild(cgrid);
      wrap.appendChild(comp);
    }

    els.body.innerHTML = ''; els.body.appendChild(wrap);
  }

  // ---- laptop finder ----
  function supEnabled(id) { return store.laptopSuppliers[id] !== false; } // all on unless explicitly off
  function enabledSuppliers(kind) { return (D.laptopSuppliers || []).filter((s) => (s.kinds === 'both' || s.kinds === kind) && supEnabled(s.id)); }
  function lScreenCost(lp) { const k = 's:' + lp.id; return store.laptopCost[k] != null ? Number(store.laptopCost[k]) : (lp.screen ? lp.screen.cost : 0); }
  function lBattCost(lp) { const k = 'b:' + lp.id; return store.laptopCost[k] != null ? Number(store.laptopCost[k]) : (lp.battery ? lp.battery.cost : 0); }
  // Pull the clean part-number token out of an annotated string.
  function partTerm(pn) { const m = String(pn).match(/[A-Z0-9]{2,}(?:[-.][A-Z0-9]+)+|[A-Z]{1,3}\d[A-Z0-9]{2,}(?:\.\d+)?|[A-Z0-9]{5,}/); return m ? m[0] : String(pn).replace(/\s*[([=].*$/, '').trim(); }
  function looksAmbiguous(code) { return /[B8O0I1S5Z2G6]/.test(code) && /[A-Z]/.test(code) && /\d/.test(code); }
  function isPartNumber(q) { const s = String(q || '').trim(); return !/\s/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s) && s.length >= 5; }
  // Token-match a free model string (e.g. "Lenovo ThinkPad T14 Gen 3") to a curated entry.
  function resolveModel(query) {
    const ql = String(query || '').toLowerCase();
    const toks = ql.split(/[^a-z0-9]+/).filter((t) => t.length > 1);
    if (!toks.length) return null;
    // Most matched words wins, as before; curated entries are considered first and
    // keep ties. Between two database entries with the same count, the one whose own
    // name matches more wins ("HP 255 G8" -> 255 G8, not the 250 G8 that lists
    // "255 g8" as an alias).
    let best = null, bestScore = 0, bestOwn = 0;
    const consider = (obj) => { const own = (obj.brand + ' ' + obj.model).toLowerCase(); const hay = own + ' ' + String(obj.aliases || '').toLowerCase(); let s = 0, ownHits = 0; toks.forEach((t) => { if (hay.includes(t)) { s += 1; if (own.includes(t)) ownHits += 1; } }); if (s > bestScore || (s === bestScore && best && best._db && obj._db && ownHits > bestOwn)) { bestScore = s; bestOwn = ownHits; best = obj; } };
    (D.laptops || []).forEach(consider);
    const models = (partsDb && partsDb.models) || {};
    Object.keys(models).forEach((id) => { const e = models[id]; consider({ id, brand: e.brand, model: e.model, aliases: e.aliases, _db: true }); });
    return (best && bestScore >= Math.min(2, toks.length)) ? best : null;
  }
  // Map a resolved model (curated or researched) to the database model id that
  // actually holds its entries — so a curated model finds its researched twin.
  function dbModelIdFor(rm) {
    if (!rm) return null;
    const ent = partsDb.entries || {};
    if (Object.keys(ent).some((k) => k.indexOf(rm.id + '|') === 0)) return rm.id;
    const toks = (rm.brand + ' ' + rm.model + ' ' + (rm.aliases || '')).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
    const models = partsDb.models || {};
    let best = null, bestScore = 0, bestOwn = 0;
    Object.keys(models).forEach((id) => { const e = models[id]; const own = (e.brand + ' ' + e.model).toLowerCase(); const hay = own + ' ' + String(e.aliases || '').toLowerCase(); let s = 0, ownHits = 0; toks.forEach((t) => { if (hay.indexOf(t) >= 0) { s += 1; if (own.indexOf(t) >= 0) ownHits += 1; } }); if (s > bestScore || (s === bestScore && ownHits > bestOwn)) { bestScore = s; bestOwn = ownHits; best = id; } });
    return (best && bestScore >= 2) ? best : rm.id;
  }
  // Researched/pinned part numbers for a resolved model + the current part type.
  function dbNumbersFor(rm) { return numbersFor(rm); }
  function confidenceOf(rm, pn) { const ns = dbNumbersFor(rm); const m = ns.find((n) => String(n.pn).toUpperCase() === String(pn).toUpperCase()); return m ? (m.confidence || 0) : null; }
  // Turn whatever the tech searched into the best supplier query terms: a bare part
  // number as-is; a known model → its compatible panel/battery numbers; otherwise
  // the model with a category keyword so suppliers don't return chargers/keyboards.
  function liveTermsFor(query) {
    const q = String(query || '').trim();
    // Screen / battery: resolve a model to its exact part numbers (curated panels
    // first, then the researched/pinned database).
    if (isDb()) {
      if (isPartNumber(q)) return { terms: [q], resolved: null };
      const lp = resolveModel(q);
      if (lp && lp[lkind]) {
        const pns = (lkind === 'screen' ? lp[lkind].panels : lp[lkind].parts) || [];
        const terms = pns.map(partTerm).filter((t) => t && !/\s/.test(t)).slice(0, 3);
        if (terms.length) return { terms, resolved: lp };
      }
      const dbNums = lp ? dbNumbersFor(lp).map((n) => n.pn) : [];
      if (dbNums.length) return { terms: dbNums.slice(0, 4), resolved: lp, pinned: true };
      return { terms: [q + (lkind === 'screen' ? ' laptop screen' : ' laptop battery')], resolved: lp || null };
    }
    // Other part types: if you've pinned exact numbers for this model+part, use
    // them; otherwise search the model + the part keyword (so suppliers return
    // the right category, not accessories).
    const lp = resolveModel(q);
    const pinned = lp ? pinnedFor(lp).map((n) => n.pn) : [];
    if (pinned.length) return { terms: pinned.slice(0, 4), resolved: lp, pinned: true };
    const base = (lp ? (lp.brand + ' ' + lp.model) : q);
    const kw = ptDef().search;
    const term = (kw ? (base + ' ' + kw) : base).trim();
    return { terms: [term], resolved: lp || null };
  }

  // Pull candidate part numbers out of the live result titles, for pinning.
  function harvestCandidates(items, rm) {
    const stop = new Set(['FHD', 'HD', 'LED', 'LCD', 'IPS', 'OLED', 'USB', 'SSD', 'NVME', 'DDR4', 'DDR5', 'INCH', 'NEW', 'OEM', 'REPLACEMENT', 'LAPTOP', 'SCREEN', 'BATTERY', 'KEYBOARD', 'CHARGING', 'CHARGER', 'ADAPTER', 'GENUINE', 'ORIGINAL', 'BLACK', 'SILVER']);
    const modelToks = new Set((((rm ? rm.brand + ' ' + rm.model + ' ' + (rm.aliases || '') : '')).toUpperCase().match(/[A-Z0-9]+/g) || []));
    const pinnedSet = new Set((rm ? pinnedFor(rm) : []).map((n) => String(n.pn).toUpperCase()));
    const freq = {};
    (items || []).forEach((it) => {
      const toks = (it.title || '').toUpperCase().match(/\b[0-9A-Z][0-9A-Z.\-]{4,}\b/g) || [];
      toks.forEach((raw) => {
        const c = raw.replace(/[.\-]+$/, '');
        if (c.length < 5 || c.length > 22) return;
        if (!/[0-9]/.test(c) || !/[A-Z]/.test(c)) return;
        if (stop.has(c) || modelToks.has(c) || pinnedSet.has(c)) return;
        // Skip connector/spec noise (5-PIN, 5.5MM, 3.25A, 65W, 20V, 1920X1080…)
        if (/PIN$/i.test(c) || /^\d+(\.\d+)?(MM|CM|A|V|W|WH|HZ|GHZ|GB|TB)$/i.test(c) || /^\d+X\d+$/i.test(c)) return;
        freq[c] = (freq[c] || 0) + 1;
      });
    });
    return Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([pn, n]) => ({ pn, n }));
  }
  async function pinNumber(rm, pn, note) {
    if (!(window.partsdb && window.partsdb.pin)) { toast('Update the app to use this.'); return; }
    try {
      const r = await window.partsdb.pin({ modelId: dbModelIdFor(rm), model: rm.brand + ' ' + rm.model, part: dbPart(ptype), pn, note: note || '' });
      if (r && r.db) partsDb = r.db;
      if (!r || r.ok === false) { toast((r && r.message) || 'The part number could not be pinned. Try again.'); return; }
      toast(r.pushed ? ('Pinned & synced “' + pn + '”.') : r.pushMsg ? ('Pinned on this stick. Sync: ' + r.pushMsg) : ('Pinned “' + pn + '” (set a GitHub token to sync).'));
      if (els.lresults) drawLaptopResults(els.lresults);
    } catch (e) { toast('The part number could not be pinned. Try again.'); }
  }
  async function unpinNumber(rm, pn, part) {
    try {
      const r = await window.partsdb.remove({ modelId: dbModelIdFor(rm), model: rm.brand + ' ' + rm.model, part: part || dbPart(ptype), pn });
      if (r && r.db) partsDb = r.db;
      if (!r || r.ok === false) toast((r && r.message) || 'The part number could not be removed. Try again.');
      else toast(r.pushed ? ('Removed “' + pn + '” here and from the shared database.') : r.pushMsg ? ('Removed on this stick. Sync: ' + r.pushMsg) : ('Removed “' + pn + '” on this stick (set a GitHub token to remove it everywhere).'));
      if (els.lresults) drawLaptopResults(els.lresults);
    } catch (e) { toast('The part number could not be removed. Try again.'); }
  }
  function confBadge(conf) {
    if (conf == null) return null;
    const cls = conf >= 80 ? 'parts-conf--hi' : conf >= 65 ? 'parts-conf--mid' : 'parts-conf--lo';
    return el('span', 'parts-conf ' + cls, (conf >= 100 ? '✓ yours' : conf + '%'));
  }
  function pinBox(rm) {
    const box = el('div', 'parts-pinbox');
    box.appendChild(iel('div', 'parts-pinbox__hd', 'pin', 'Saved part numbers for ' + rm.brand + ' ' + rm.model + ' — ' + ptDef().short));
    const pinned = pinnedFor(rm);
    const prow = el('div', 'parts-chips');
    if (pinned.length) {
      pinned.forEach((n) => {
        const c = el('span', 'parts-pin');
        c.appendChild(el('code', null, n.pn));
        const b = confBadge(n.confidence != null ? n.confidence : (n.confirmed ? 100 : null)); if (b) c.appendChild(b);
        if (n.note) c.appendChild(el('span', 'parts-pin__note', n.note));
        const x = el('button', 'parts-pin__x', '×'); x.title = 'Remove'; x.setAttribute('aria-label', 'Remove pinned part number ' + n.pn);
        x.addEventListener('click', async () => {
          // The removal is recorded, so syncing does not bring the number back.
          // With a GitHub token it also leaves the shared database.
          if (!await window.tmConfirm('Remove saved part number “' + n.pn + '”?\n\nIt is removed from this stick now. If a GitHub token is saved it is also removed from the shared database, and from your other devices the next time they sync. To bring it back, pin it again.')) return;
          unpinNumber(rm, n.pn, n._part);
        });
        c.appendChild(x); prow.appendChild(c);
      });
    } else prow.appendChild(el('span', 'muted', 'None yet — pin one below and it becomes the search next time (and syncs to your other devices).'));
    box.appendChild(prow);
    if (pinned.some((n) => n.source === 'researched')) box.appendChild(el('div', 'muted parts-pinbox__sub', 'Figures with a % are researched (OEM + eBay corroborated) — confirm one on a real repair and it becomes 100% “yours”.'));
    // candidates spotted in the live listings
    const cands = harvestCandidates(liveResults.items, rm);
    if (cands.length) {
      box.appendChild(el('div', 'parts-pinbox__sub', 'Spotted in the listings — pin the right one:'));
      const crow = el('div', 'parts-chips');
      cands.forEach((c) => { const b = el('button', 'parts-chip', '+ ' + c.pn + (c.n > 1 ? ' ·' + c.n : '')); b.addEventListener('click', () => pinNumber(rm, c.pn)); crow.appendChild(b); });
      box.appendChild(crow);
    }
    // manual add
    const add = el('div', 'parts-pinadd');
    const inp = el('input', 'parts-input'); inp.type = 'text'; inp.placeholder = 'Add a part number by hand…'; inp.setAttribute('aria-label', 'Add a part number by hand');
    const btn = el('button', 'btn btn--ghost btn--sm', 'Pin'); btn.addEventListener('click', () => { const v = inp.value.trim(); if (v) { pinNumber(rm, v); inp.value = ''; } });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const v = inp.value.trim(); if (v) { pinNumber(rm, v); inp.value = ''; } } });
    add.appendChild(inp); add.appendChild(btn); box.appendChild(add);
    return box;
  }

  // Part number with letters vs digits colour-coded, so B/8 and O/0 can't be mixed up.
  function pnEl(pn) {
    const code = partTerm(pn); const rest = String(pn).replace(code, '').trim();
    const holder = el('span', 'parts-pn__wrap');
    const wrap = el('code', 'parts-pn__code');
    for (const ch of code) { wrap.appendChild(el('span', /[0-9]/.test(ch) ? 'pn-d' : /[A-Za-z]/.test(ch) ? 'pn-a' : 'pn-x', ch)); }
    holder.appendChild(wrap);
    if (rest) holder.appendChild(el('span', 'muted parts-pn__note', ' ' + rest));
    return holder;
  }

  // What "Sync part numbers now" did, in plain words.
  function syncMessage(r) {
    if (!r) return 'Sync failed. Try again.';
    if (!r.ok) return r.message || 'Sync failed. Try again.';
    if (r.uploaded) return 'Database synced. Your changes were uploaded.';
    if (r.pending) return 'Downloaded only: ' + (r.message || 'your changes were not uploaded.');
    return 'Database synced. Nothing new to upload.';
  }
  let accountsRefresh = null, accountsListening = false;
  function supplierChooser(redraw) {
    const panel = el('details', 'parts-suppliers');
    panel.appendChild(iel('summary', null, 'sliders', 'Suppliers to search (all on — untick any you don’t use)'));
    const grid = el('div', 'parts-suppliers__grid');
    (D.laptopSuppliers || []).forEach((s) => {
      const lab = el('label', 'parts-supchk');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = supEnabled(s.id);
      cb.addEventListener('change', () => { if (cb.checked) delete store.laptopSuppliers[s.id]; else store.laptopSuppliers[s.id] = false; persist({ laptopSuppliers: store.laptopSuppliers }); redraw(); });
      lab.appendChild(cb);
      const t = el('span', 'parts-supchk__t');
      t.appendChild(el('strong', null, s.name));
      t.appendChild(el('span', 'parts-supchk__k', s.kinds === 'both' ? 'screens + batteries' : s.kinds === 'battery' ? 'batteries only' : 'screens only'));
      if (s.note) t.appendChild(el('span', 'muted parts-supchk__note', s.note));
      lab.appendChild(t); grid.appendChild(lab);
    });
    panel.appendChild(grid);

    // Supplier keys now live in Settings → Supplier accounts. Show what is
    // set here, with a jump to Settings and the one action that isn't a
    // setting (sync the part-number database now).
    const ac = el('div', 'parts-ebay');
    ac.appendChild(el('div', 'parts-ebay__hd', 'Accounts: Target and eBay keys give live trade and eBay prices; a GitHub token syncs your pinned part numbers. Add or change them in Settings → Supplier accounts.'));
    const arow = el('div', 'parts-ebay__row');
    const astatus = el('span', 'muted parts-ebay__status', 'checking…');
    const manage = el('button', 'btn btn--ghost btn--sm', 'Manage keys in Settings');
    const gsync = el('button', 'btn btn--ghost btn--sm', 'Sync part numbers now');
    arow.appendChild(astatus); arow.appendChild(manage); arow.appendChild(gsync);
    ac.appendChild(arow); panel.appendChild(ac);
    async function showAccounts() {
      const get = async (api, key) => { try { return !!(api && api.get && (await api.get())[key]); } catch (e) { return false; } };
      const [t, e, g] = await Promise.all([get(window.target, 'hasKeys'), get(window.ebay, 'hasKeys'), get(window.github, 'hasToken')]);
      astatus.textContent = 'Target ' + (t ? 'on' : 'not set') + ' · eBay ' + (e ? 'on' : 'not set') + ' · Sync ' + (g ? 'on' : 'not set');
    }
    showAccounts();
    // One document listener for the module; it refreshes whichever summary is on screen now.
    accountsRefresh = () => { if (astatus.isConnected) showAccounts(); };
    if (!accountsListening) { accountsListening = true; document.addEventListener('tm:supplier-keys', () => { if (accountsRefresh) accountsRefresh(); }); }
    manage.addEventListener('click', () => { if (window.tmOpenSupplierAccounts) window.tmOpenSupplierAccounts(); });
    gsync.addEventListener('click', async () => { gsync.disabled = true; gsync.textContent = 'Syncing…'; try { const r = await window.partsdb.sync(); if (r && r.db && r.db.entries) partsDb = r.db; toast(syncMessage(r)); if (r && r.db && sub === 'laptops') renderBody(); } catch (e) { toast('Sync failed. Check the internet connection, then try again.'); } gsync.disabled = false; gsync.textContent = 'Sync part numbers now'; });
    return panel;
  }

  function identifyHelp() {
    const d = el('details', 'parts-help');
    d.appendChild(iel('summary', null, 'clipboard', lkind === 'screen' ? 'How to nail the exact screen (revisions & misreads — read me)' : 'How to nail the exact battery'));
    const body = el('div', 'parts-help__body');
    if (lkind === 'screen') {
      body.innerHTML = '<p>One laptop can ship several panels. The <strong>panel part number</strong> on the sticker (behind the panel) is what matters. Match these and a different brand/part is still compatible — that’s how you find cheaper alternatives:</p>'
        + '<ul><li><strong>Resolution</strong> — HD 1366×768 vs FHD 1920×1080 vs FHD+ 1920×1200.</li>'
        + '<li><strong>Refresh</strong> — 60 vs 120/144/165Hz. A mismatch can mean no image.</li>'
        + '<li><strong>Connector</strong> — 30-pin vs 40-pin eDP, and which side.</li>'
        + '<li><strong>Size, brackets, finish</strong> — matte vs glossy; bracket tabs can differ by revision.</li>'
        + '<li><strong>Touch panels</strong> — these can need a matching <strong>controller/firmware revision</strong>; an otherwise-identical touch assembly may not register correctly, so match the full part/revision, not just the size.</li>'
        + '<li><strong>Same number, different revision = different connector.</strong> A panel like <code>N156HGA-EA3 REV.C1</code> vs <code>REV.C5</code> can have a different PCB size and <strong>connector position</strong> (one may even say “smaller PCB 260mm”), or ship “with brackets” vs “without”. So the model number alone isn’t always enough — match the <strong>revision suffix and the connector location</strong> (which side, how many pins) to what came out, or you can get the right number with the wrong cable.</li></ul>'
        + '<p class="pn-legend">⚠ <strong>Easy-to-misread characters:</strong> below, <span class="pn-a">letters are blue</span> and <span class="pn-d">digits are amber</span> — so a <span class="pn-a">B</span> can’t be mistaken for an <span class="pn-d">8</span>, nor <span class="pn-a">O</span> for <span class="pn-d">0</span>. Always double-check B/8, O/0, I/1, S/5, Z/2, G/6 before ordering.</p>';
    } else {
      body.innerHTML = '<p>Go by the <strong>battery part number</strong> on the cell (e.g. <code>AP18C8K</code>, <code>WY9MP</code>, <code>SI03XL</code>), not just the laptop model:</p>'
        + '<ul><li>Match the part number or a listed-compatible one.</li>'
        + '<li><strong>Wh / cell count</strong> — 3-cell vs 4-cell are different sizes.</li>'
        + '<li><strong>Connector</strong> position and keying.</li>'
        + '<li><strong>Swollen battery?</strong> Don’t pierce or force it — isolate and dispose safely.</li></ul>'
        + '<p class="pn-legend">⚠ Below, <span class="pn-a">letters are blue</span>, <span class="pn-d">digits amber</span> — watch B/8, O/0, I/1, S/5.</p>';
    }
    d.appendChild(body); return d;
  }

  function liveSupplierPayload() {
    return enabledSuppliers(lkind).filter((s) => s.live).map((s) => ({ id: s.id, name: s.name, live: s.live, base: s.base || '' }));
  }
  async function runLiveCompare(query) {
    const q = String(query || '').trim();
    if (!q) { toast('Type a model or part number first.'); return; }
    if (!(window.parts && window.parts.search)) { toast('Update the app to use this.'); return; }
    const sups = liveSupplierPayload();
    if (!sups.length) { toast('None of the ticked suppliers can be read in the app. Tick AJ Parts, Target or eBay.'); return; }
    const { terms, resolved, pinned } = liveTermsFor(q);
    liveResults = { query: q, terms, resolved, pinned, loading: true, items: [], perSupplier: [] };
    // Log the lookup for the parts-history intelligence.
    if (window.parts && window.parts.historyLog) {
      const model = resolved ? (resolved.brand + ' ' + resolved.model) : q;
      let items;
      if (isDb() && terms.every(isPartNumber)) items = terms.map((t) => ({ pn: t, maker: ptype === 'screen' ? panelMaker(t) : '' }));
      else if (model) items = [{ pn: (model + ' · ' + ptDef().short), maker: '' }];
      if (items) window.parts.historyLog({ kind: ptype, model, items }).catch(() => {});
    }
    if (els.lresults) drawLaptopResults(els.lresults);
    let r = null;
    try { r = await window.parts.search({ queries: terms, suppliers: sups }); } catch (e) { /* ignore */ }
    liveResults = { query: q, terms, resolved, pinned, loading: false, items: ((r && r.items) || []).slice().sort(byStockThenPrice), perSupplier: (r && r.perSupplier) || [] };
    if (els.lresults) drawLaptopResults(els.lresults);
  }

  function loadPartsDb() {
    if (!(window.partsdb && window.partsdb.get)) return;
    window.partsdb.get().then((db) => { if (db && db.entries) partsDb = db; }).catch(() => {});
    if (window.partsdb.sync) window.partsdb.sync().then((r) => { if (r && r.db && r.db.entries) { partsDb = r.db; if (sub === 'laptops') renderBody(); } }).catch(() => {});
  }

  // Guess the panel maker from the part-number prefix.
  function panelMaker(pn) {
    const s = String(pn || '').toUpperCase();
    if (/^(LP|LM)/.test(s)) return 'LG Display';
    if (/^(NV|NE)/.test(s)) return 'BOE';
    if (/^B\d/.test(s)) return 'AU Optronics';
    if (/^N\d/.test(s)) return 'Innolux';
    if (/^LQ/.test(s)) return 'Sharp';
    if (/^M\d/.test(s)) return 'Innolux';
    if (/^HSD/.test(s)) return 'HannStar';
    if (/^(CLAA|CMO)/.test(s)) return 'Chi Mei';
    if (/^TV/.test(s)) return 'BOE';
    return '';
  }
  // Live prices arrive on two bases. Target is a trade price EX VAT (it.trade,
  // or vat: 'ex' on the supplier entry in parts-data.js); shops and eBay show
  // the price INC VAT. They are only compared like for like (both inc VAT),
  // and each price is labelled with its own basis.
  function isExVat(it) { if (it && it.trade) return true; const s = (D.laptopSuppliers || []).find((x) => x.id === (it && it.supplierId)); return !!(s && s.vat === 'ex'); }
  function vatLabel(it) { return isExVat(it) ? 'ex VAT' : 'inc VAT'; }
  function incVatPrice(it) { return (it && it.priceNum != null) ? (isExVat(it) ? it.priceNum * 1.2 : it.priceNum) : null; }
  function byStockThenPrice(a, b) { const pa = incVatPrice(a), pb = incVatPrice(b); return (a.inStock === b.inStock ? 0 : a.inStock ? -1 : 1) || ((pa || 1e9) - (pb || 1e9)); }
  // Cheapest in-stock listing for a term, compared inc VAT. Returns the listing.
  function minItemForTerm(t) { let m = null; (liveResults.items || []).forEach((it) => { if (it.term === t && it.priceNum != null && it.inStock) { if (m == null || incVatPrice(it) < incVatPrice(m)) m = it; } }); return m; }
  const termsArePns = () => (liveResults.terms || []).length > 0 && liveResults.terms.every(isPartNumber);

  function panelSummary() {
    const terms = liveResults.terms || [];
    const noun = lkind === 'screen' ? 'panel' : 'battery';
    const box = el('div', 'parts-psum');
    const one = terms.length === 1;
    // Only claim "single / multiple panels for this model" when a model actually
    // resolved. A bare part-number search tells us nothing about the model's panel
    // count, so make no "order without opening it up" guarantee there.
    let hdCls, hdText;
    if (!liveResults.resolved) {
      hdCls = '';
      hdText = 'Searching this exact ' + noun + ' number (' + terms[0] + '). Check the revision / connector against the old part before ordering.';
    } else if (one) {
      hdCls = ' parts-psum__hd--ok';
      hdText = '✓ This model uses a single ' + noun + ' (' + terms[0] + ') — you can usually order without opening it up.';
    } else {
      hdCls = ' parts-psum__hd--warn';
      hdText = '⚠ This model takes ' + terms.length + ' different ' + noun + 's — they’re cross-compatible, but check the number on the back before you order.';
    }
    box.appendChild(el('div', 'parts-psum__hd' + hdCls, hdText));
    const row = el('div', 'parts-psum__row');
    terms.forEach((t, i) => {
      const chip = el('div', 'parts-psum__chip hue' + (i % 4));
      chip.appendChild(pnEl(t));
      const mk = lkind === 'screen' ? panelMaker(t) : '';
      if (mk) chip.appendChild(el('span', 'parts-psum__mk', mk));
      const min = minItemForTerm(t);
      chip.appendChild(el('span', 'parts-psum__price', min != null ? ('from ' + money(min.priceNum) + ' ' + vatLabel(min)) : (liveResults.loading ? '…' : 'not found')));
      row.appendChild(chip);
    });
    box.appendChild(row);
    return box;
  }

  function livePanel() {
    const wrap = el('div', 'parts-live');
    wrap.appendChild(el('h3', 'parts-h3', 'Live prices — “' + liveResults.query + '”'));
    if (liveResults.resolved) wrap.appendChild(el('div', 'parts-live__note', '✓ Matched ' + liveResults.resolved.brand + ' ' + liveResults.resolved.model + (liveResults.pinned ? ' — using your pinned part number' + (liveResults.terms.length > 1 ? 's' : '') : '')));
    if (termsArePns()) wrap.appendChild(panelSummary());
    else if (liveResults.terms) wrap.appendChild(el('div', 'parts-live__note', 'Searching: ' + liveResults.terms.join(', ')));

    if (liveResults.loading) {
      const ld = el('div', 'parts-live__loading'); ld.appendChild(el('span', 'spinner', '')); ld.appendChild(el('span', 'muted', 'Fetching prices from your suppliers…'));
      wrap.appendChild(ld); return wrap;
    }
    const status = el('div', 'parts-live__status');
    (liveResults.perSupplier || []).forEach((ps) => {
      const lbl = ps.name + (ps.status === 'ok' ? ' · ' + ps.count : ps.status === 'blocked' ? ' · couldn’t read' : ' · open only');
      status.appendChild(el('span', 'parts-live__stat parts-live__stat--' + ps.status, lbl));
    });
    wrap.appendChild(status);
    if (!liveResults.items.length) {
      wrap.appendChild(el('p', 'muted', 'No live results came back. Use the “open on site” buttons below. eBay prices need your eBay keys (Settings → Supplier accounts), and a supplier may not answer on some connections.'));
      if (liveResults.resolved) wrap.appendChild(pinBox(liveResults.resolved));
      return wrap;
    }
    // Group by the panel/battery number searched; dedupe near-identical listings.
    if (termsArePns()) {
      if (lkind === 'screen') wrap.appendChild(el('div', 'parts-live__warn', '⚠ Same number can ship different revisions — check the connector position/pins and “with vs without brackets” against the old panel before ordering.'));
      groupByTerm().forEach((g, i) => wrap.appendChild(groupBlock(g, i)));
    } else {
      const list = el('div', 'parts-live__list');
      liveResults.items.forEach((it) => list.appendChild(liveRow(it)));
      wrap.appendChild(list);
    }
    if (liveResults.resolved) wrap.appendChild(pinBox(liveResults.resolved));
    return wrap;
  }

  function groupByTerm() {
    const terms = liveResults.terms || [];
    return terms.map((t) => {
      const raw = (liveResults.items || []).filter((it) => it.term === t);
      const seen = {}; const ded = [];
      raw.forEach((it) => {
        const k = (it.supplierId || it.supplier) + '|' + (it.priceNum || 0);
        if (seen[k]) { seen[k]._more = (seen[k]._more || 1) + 1; return; }
        const copy = Object.assign({ _more: 1 }, it); seen[k] = copy; ded.push(copy);
      });
      ded.sort(byStockThenPrice);
      return { term: t, maker: lkind === 'screen' ? panelMaker(t) : '', items: ded };
    });
  }
  function groupBlock(g, i) {
    const sec = el('div', 'parts-grp hue' + (i % 4));
    const hd = el('div', 'parts-grp__hd');
    hd.appendChild(pnEl(g.term));
    if (g.maker) hd.appendChild(el('span', 'parts-grp__mk', g.maker));
    const cb = confBadge(confidenceOf(liveResults.resolved, g.term)); if (cb) hd.appendChild(cb);
    sec.appendChild(hd);
    if (!g.items.length) { sec.appendChild(el('p', 'muted parts-grp__none', 'No live results for this one — try the “open on site” buttons below.')); return sec; }
    const list = el('div', 'parts-live__list');
    g.items.forEach((it) => list.appendChild(liveRow(it)));
    sec.appendChild(list);
    return sec;
  }
  function liveRow(it) {
    const r = el('div', 'parts-live__row' + (it.inStock ? '' : ' parts-live__row--oos'));
    r.appendChild(el('span', 'parts-tag', it.supplier));
    const mid = el('div', 'parts-live__mid');
    mid.appendChild(el('div', 'parts-live__title', it.title));
    mid.appendChild(el('div', 'muted parts-live__stock', it.stock + (it._more > 1 ? ' · +' + (it._more - 1) + ' more at this price' : '')));
    r.appendChild(mid);
    const price = el('div', 'parts-live__price');
    price.appendChild(el('div', 'parts-live__cost', it.price + (it.priceNum != null ? (' ' + vatLabel(it)) : '')));
    if (it.priceNum != null) { price.appendChild(el('div', 'muted parts-live__cust', 'sell ' + money(quote(it.priceNum)))); const mb = marginBadge(it.priceNum); if (mb) price.appendChild(mb); }
    r.appendChild(price);
    const acts = el('div', 'parts-live__acts');
    const buy = el('button', 'btn btn--primary btn--sm', 'Buy ↗'); buy.addEventListener('click', () => openUrl(it.url)); acts.appendChild(buy);
    const tk = noRepeatEnter(el('button', 'btn btn--ghost btn--sm', '＋ Ticket')); tk.addEventListener('click', () => addPartToTicket({ id: 'live', name: (it.term || liveResults.query) }, ptDef().short + ' replacement', { supplier: it.supplier, product: it.title.slice(0, 70) }, it.priceNum || 0, tk)); acts.appendChild(tk);
    r.appendChild(acts);
    return r;
  }

  async function findThisPc(btn) {
    if (!(window.parts && window.parts.thisPc)) { toast('Update the app to use this.'); return; }
    const orig = [...btn.childNodes]; btn.disabled = true; btn.textContent = 'Detecting…';
    let r = null;
    try { r = await window.parts.thisPc(); } catch (e) { /* ignore */ }
    btn.disabled = false; btn.replaceChildren(...orig);
    if (!r || !r.ok) { toast('Couldn’t read this PC’s model.'); return; }
    detect = r;
    lq = (r.query || '').trim();
    if (!r.isLaptop) toast('This looks like a desktop — no built-in screen, but I’ll search by model.');
    renderBody();
    runLiveCompare(lq);
  }
  function detectBanner() {
    const d = detect || {};
    const b = el('div', 'parts-detect');
    b.appendChild(icoOnly('parts-detect__ico', 'laptop'));
    const t = el('div', 'parts-detect__t');
    const title = el('div', 'parts-detect__title');
    title.appendChild(el('strong', null, 'This PC: ' + (d.brand ? d.brand + ' ' : '') + (d.friendly || d.model || 'Unknown')));
    if (!d.isLaptop) title.appendChild(el('span', 'parts-tag parts-detect__badge', 'desktop — no internal screen'));
    t.appendChild(title);
    const bits = [];
    if (lkind === 'screen' && d.panelMaker) { const mk = EDID_MAKERS[d.panelMaker] || d.panelMaker; bits.push('Fitted panel: ' + mk + (d.panelCode ? (' ' + d.panelCode) : '') + (d.panelName ? (' “' + d.panelName + '”') : '')); }
    bits.push('Searching “' + (d.query || '') + '” below — always confirm against the sticker.');
    t.appendChild(el('div', 'muted parts-detect__sub', bits.join(' · ')));
    b.appendChild(t);
    const x = el('button', 'btn btn--ghost btn--sm', 'Clear');
    x.addEventListener('click', () => { detect = null; renderBody(); });
    b.appendChild(x);
    return b;
  }

  function partTypeGotcha() {
    const d = ptDef();
    const box = el('details', 'parts-help'); box.open = true;
    box.appendChild(el('summary', null, '⚠ ' + d.short + ' — read this first'));
    const body = el('div', 'parts-help__body');
    body.appendChild(el('p', null, d.gotchas || 'Enter the laptop model below and it’ll search your suppliers for this part.'));
    box.appendChild(body);
    return box;
  }

  function renderLaptops() {
    const wrap = el('div', 'parts-view');
    const results = el('div');
    results.setAttribute('role', 'status');
    results.setAttribute('aria-live', 'polite');
    const redraw = () => drawLaptopResults(results);

    const bar = el('div', 'parts-toolbar parts-ltoolbar');
    const ptWrap = el('label', 'parts-ptype');
    ptWrap.appendChild(el('span', 'parts-ptype__lbl', 'Part'));
    const psel = el('select', 'parts-input parts-ptype__sel');
    (D.partTypes || []).forEach((t) => { const o = el('option', null, t.label); o.value = t.id; if (t.id === ptype) o.selected = true; psel.appendChild(o); });
    psel.addEventListener('change', () => { setPtype(psel.value); renderBody(); });
    ptWrap.appendChild(psel);
    const search = el('input', 'parts-input parts-search'); search.type = 'search';
    search.setAttribute('aria-label', 'Laptop model or part number');
    search.placeholder = ptype === 'screen' ? 'Laptop model or panel part number — e.g. Dell Latitude 5520, or N156HGA-EA3'
      : ptype === 'battery' ? 'Laptop model or battery part number — e.g. HP 250 G8, or AP18C8K'
        : ptype === 'other' ? 'Model + the part you need — e.g. Dell Latitude 5520 CMOS battery'
          : 'Laptop model — e.g. Dell Latitude 5520 (searches ' + ptDef().short.toLowerCase() + ')';
    search.value = lq;
    search.addEventListener('input', () => { lq = search.value; redraw(); });
    const thisBtn = iel('button', 'btn btn--primary btn--sm parts-thispc', 'laptop', 'Find for THIS PC');
    thisBtn.addEventListener('click', () => findThisPc(thisBtn));
    bar.appendChild(ptWrap); bar.appendChild(search); bar.appendChild(thisBtn);
    wrap.appendChild(bar);
    if (detect) wrap.appendChild(detectBanner());
    wrap.appendChild(supplierChooser(redraw));
    wrap.appendChild(isDb() ? identifyHelp() : partTypeGotcha());
    wrap.appendChild(results);
    els.lresults = results;
    els.body.innerHTML = ''; els.body.appendChild(wrap);
    drawLaptopResults(results);
  }

  function supplierChips(term, cls, ctx) {
    ctx = ctx || {};
    const row = el('div', 'parts-chips' + (cls ? ' ' + cls : ''));
    const sups = enabledSuppliers(lkind);
    if (!sups.length) { row.appendChild(el('span', 'muted', 'No suppliers ticked — open Suppliers to search above.')); return row; }
    sups.forEach((s) => {
      let label = s.name, href = null, off = false;
      if (s.oem) {
        const o = D.oemFor(ctx.brand || ctx.model || term || '');
        label = o ? ('Maker: ' + o.name) : 'Manufacturer ↗';
        const oq = ctx.model || term || '';
        if (o) href = o.url(oq, ctx.serial);
        else if (oq) href = 'https://www.google.com/search?q=' + encodeURIComponent(oq + ' laptop screen manufacturer parts');
        if (!href) off = true;
      } else {
        href = term ? s.url(term) : null;
        off = !term;
      }
      const c = el('button', 'parts-chip' + (off ? ' parts-chip--off' : ''), label); c.title = s.note || '';
      c.addEventListener('click', (e) => { e.preventDefault(); if (href) openUrl(href); });
      row.appendChild(c);
    });
    return row;
  }

  function modelNoteBox(rm, note) {
    const box = el('div', 'parts-modelnote');
    box.appendChild(icoOnly('parts-modelnote__ico', 'pin'));
    const t = el('div', 'parts-modelnote__t');
    t.appendChild(el('strong', null, rm.brand + ' ' + rm.model + ' — ' + ptDef().short));
    t.appendChild(el('p', 'parts-modelnote__p', note));
    box.appendChild(t);
    return box;
  }

  function drawLaptopResults(container) {
    container.innerHTML = '';
    const q = lq.trim();

    // Model-specific part gotcha (e.g. "this T14s has soldered RAM", or the
    // researched charge-port soldered/modular note).
    if (q) {
      const rm = resolveModel(q);
      const curated = rm && D.partNotesByModel && D.partNotesByModel[rm.id];
      const researched = rm && partsDb.models && partsDb.models[rm.id] && partsDb.models[rm.id].notes;
      const note = (curated && curated[ptype]) || (researched && (researched[dbPart(ptype)] || researched[ptype]));
      if (note) container.appendChild(modelNoteBox(rm, note));
    }

    const se = el('div', 'parts-searchrow');
    const seHead = el('div', 'parts-searchrow__head');
    seHead.appendChild(el('div', 'parts-searchrow__lbl', q ? ('Compare “' + q + '” in-app, or open a supplier’s own search:') : 'Type a model or part number, then compare prices in-app:'));
    const cmp = iel('button', 'btn btn--primary btn--sm', 'pound', 'Compare prices in-app');
    if (!q) cmp.disabled = true;
    cmp.addEventListener('click', () => runLiveCompare(q));
    seHead.appendChild(cmp);
    se.appendChild(seHead);
    const seCtx = (detect && detect.query === q) ? { brand: detect.brand, model: detect.query, serial: detect.serial } : { model: q };
    se.appendChild(supplierChips(q, null, seCtx));
    container.appendChild(se);

    if (liveResults && liveResults.query === q) container.appendChild(livePanel());

    // Curated panel/battery cards only exist for screens & batteries. For other
    // part types the gotcha box + live compare + supplier buttons do the job.
    if (!isDb()) return;
    const ql = q.toLowerCase();
    const items = (D.laptops || []).filter((lp) => {
      const part = lp[lkind]; if (!part) return false;
      if (!ql) return true;
      const pns = (part.panels || part.parts || []).join(' ');
      return (lp.brand + ' ' + lp.model + ' ' + (lp.aliases || '') + ' ' + pns).toLowerCase().includes(ql);
    });
    if (!items.length && q) { const rm = resolveModel(q); if (rm && rm[lkind]) items.push(rm); }
    const grid = el('div', 'parts-grid');
    if (!items.length) {
      grid.appendChild(el('p', 'muted', q ? ('No saved match for “' + q + '” — use the supplier buttons above to search it directly.') : 'No models.'));
    } else {
      items.forEach((lp) => grid.appendChild(laptopCard(lp, container)));
    }
    container.appendChild(grid);
  }

  function laptopCard(lp, container) {
    const part = lp[lkind] || {};
    const cost = lkind === 'screen' ? lScreenCost(lp) : lBattCost(lp);
    const key = (lkind === 'screen' ? 's:' : 'b:') + lp.id;
    const custom = store.laptopCost[key] != null;
    const pns = (lkind === 'screen' ? part.panels : part.parts) || [];
    const card = el('div', 'parts-card');
    const head = el('div', 'parts-card__head'); const tags = el('div', 'parts-card__tags');
    tags.appendChild(el('span', 'parts-tag', lp.brand)); head.appendChild(tags); card.appendChild(head);
    card.appendChild(el('h4', 'parts-card__name', lp.model));
    const kv = el('div', 'parts-card__kv');
    const row = (k, v) => { if (v == null || v === '') return; kv.appendChild(el('span', 'parts-card__k', k)); kv.appendChild(el('span', 'parts-card__v', v)); };
    if (lkind === 'screen') { row('Size', part.size); row('Resolution', part.res); row('Refresh', part.hz ? (part.hz + 'Hz') : null); row('Connector', part.conn); row('Touch', part.touch === true ? 'Yes — bonded (match firmware)' : part.touch === 'varies' ? 'Varies by SKU' : 'No'); }
    else { row('Capacity', part.spec); }
    card.appendChild(kv);

    if (pns.length) {
      const box = el('div', 'parts-pns');
      box.appendChild(el('div', 'parts-pns__lbl', (pns.length > 1 ? 'Interchangeable ' + (lkind === 'screen' ? 'panels' : 'batteries') + ' — buy the cheapest (check the sticker):' : (lkind === 'screen' ? 'Common panel (check the sticker):' : 'Common battery (check the sticker):'))));
      pns.forEach((pn) => {
        const r = el('div', 'parts-pn');
        r.appendChild(pnEl(pn));
        const term = partTerm(pn);
        const cp = el('button', 'btn btn--ghost btn--sm', 'Copy'); cp.addEventListener('click', (e) => { e.preventDefault(); copyText(term, 'Part number copied.'); });
        r.appendChild(cp);
        const sups = enabledSuppliers(lkind);
        if (sups.length && !/\s/.test(term)) {
          const pc = el('button', 'btn btn--ghost btn--sm', '£ compare'); pc.title = 'Search this exact number at ' + sups[0].name;
          pc.addEventListener('click', (e) => { e.preventDefault(); sups.forEach((s) => openUrl(s.url(term))); });
          r.appendChild(pc);
        }
        box.appendChild(r);
      });
      if (pns.length > 1) box.appendChild(el('p', 'muted parts-pns__tip', 'These are cross-compatible — prices vary a lot between them, so “£ compare” opens them all and you grab the cheapest. On AJ Parts one number often returns another; that’s fine if the spec matches.'));
      card.appendChild(box);
    }

    if (part.note) card.appendChild(gotchaInline(part.note));
    if (pns.some((pn) => looksAmbiguous(partTerm(pn)))) card.appendChild(gotchaInline('Double-check the characters before ordering — this one has easily-confused B/8, O/0 or similar. Blue = letter, amber = digit.'));

    const foot = el('div', 'parts-card__foot'); const leftc = el('div');
    const tradeLine = el('div', 'parts-card__trade');
    tradeLine.appendChild(el('span', 'muted', 'Trade: '));
    tradeLine.appendChild(el('strong', custom ? 'parts-custom' : null, money(cost)));
    const editP = el('button', 'btn btn--ghost btn--sm', custom ? 'Edit ✓' : 'Edit');
    editP.addEventListener('click', async (e) => {
      e.preventDefault();
      const v = await window.tmPrompt({
        title: 'Trade cost',
        message: 'Trade cost (£) for ' + lp.model + ' ' + (lkind === 'screen' ? 'screen' : 'battery') + '.\nBlank to reset.',
        value: (cost || 0).toFixed(2),
      });
      if (v === null) return;
      if (!v.trim()) delete store.laptopCost[key]; else store.laptopCost[key] = parseFloat(v) || 0;
      { const lbl = ptDef().short + ' replacement'; notePriced(lp.brand + ' ' + lp.model + ' — ' + lbl, lbl + ' (fitting included)', lkind === 'screen' ? lScreenCost(lp) : lBattCost(lp)); }
      persist({ laptopCost: store.laptopCost }); drawLaptopResults(container);
    });
    tradeLine.appendChild(editP);
    leftc.appendChild(tradeLine);
    leftc.appendChild(el('div', 'parts-card__quote', 'Customer: ' + money(quote(cost))));
    { const mb = marginBadge(cost); if (mb) leftc.appendChild(mb); }
    foot.appendChild(leftc);
    card.appendChild(foot);

    const t0 = pns[0] ? partTerm(pns[0]) : '';
    const cardTerm = (t0 && !/\s/.test(t0)) ? t0 : (lp.brand + ' ' + lp.model);
    card.appendChild(supplierChips(cardTerm, 'parts-chips--card', { brand: lp.brand, model: lp.brand + ' ' + lp.model }));

    const act = el('div', 'parts-card__act');
    const tbtn = el('button', 'btn btn--ghost btn--sm parts-ticketbtn', '＋ Add to ticket');
    noRepeatEnter(tbtn).addEventListener('click', (e) => { e.preventDefault(); addPartToTicket({ id: lp.id, name: lp.brand + ' ' + lp.model }, ptDef().short + ' replacement', { supplier: (enabledSuppliers(lkind)[0] || {}).name || '', product: t0 || '' }, cost, tbtn); });
    act.appendChild(tbtn); card.appendChild(act);
    return card;
  }

  // ---- suppliers view ----
  function renderSuppliers() {
    const wrap = el('div', 'parts-view');
    wrap.appendChild(el('h3', 'parts-h3', 'UK trade suppliers'));
    const grid = el('div', 'parts-grid');
    (D.suppliersDir || []).forEach((s) => {
      const card = el('div', 'parts-card');
      card.appendChild(el('h4', 'parts-card__name', s.name));
      const kv = el('div', 'parts-card__kv');
      const row = (k, v) => { kv.appendChild(el('span', 'parts-card__k', k)); kv.appendChild(el('span', 'parts-card__v', v)); };
      row('Specialty', s.specialty); row('Warranty', s.warranty); row('Cut-off', s.cutoff);
      card.appendChild(kv);
      const foot = el('div', 'parts-card__foot');
      foot.appendChild(el('span', 'muted', new URL(s.url).hostname.replace('www.', '')));
      const open = el('button', 'btn btn--primary btn--sm', 'Open site');
      open.addEventListener('click', () => openUrl(s.url));
      foot.appendChild(open);
      card.appendChild(foot);
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
    els.body.innerHTML = ''; els.body.appendChild(wrap);
  }

  // ---- parts search history / stock intelligence ----
  let histWindow = 'all';
  function last12Count(rec) {
    const now = new Date(); let n = 0;
    for (let i = 0; i < 12; i++) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); const ym = d.toISOString().slice(0, 7); n += (rec.months && rec.months[ym]) || 0; }
    return n;
  }
  function histCount(rec) { return histWindow === '12' ? last12Count(rec) : rec.count; }
  function fmtDate(iso) { try { return new Date(iso).toLocaleDateString('en-GB'); } catch (e) { return ''; } }

  async function renderHistory() {
    const wrap = el('div', 'parts-view');
    const top = el('div', 'parts-toolbar');
    top.appendChild(el('h3', 'parts-h3', 'Parts you look up'));
    const seg = el('div', 'parts-seg');
    [['all', 'All time'], ['12', 'Last 12 months']].forEach(([v, t]) => {
      const bt = el('button', 'btn btn--sm' + (histWindow === v ? ' btn--primary' : ' btn--ghost'), t);
      bt.setAttribute('aria-pressed', String(histWindow === v));
      bt.addEventListener('click', () => { histWindow = v; renderBody(); });
      seg.appendChild(bt);
    });
    top.appendChild(seg);
    wrap.appendChild(top);
    const body = el('div'); wrap.appendChild(body);
    els.body.innerHTML = ''; els.body.appendChild(wrap);
    body.appendChild(el('p', 'muted', 'Loading…'));

    let recs = [];
    try { recs = (await window.parts.historyGet()) || []; } catch (e) { /* ignore */ }
    body.innerHTML = '';
    if (!recs.length) {
      body.appendChild(el('p', 'muted', 'No searches logged yet. Each time you compare prices for a panel or battery, it’s counted here — over time you’ll see which parts you source most, so you know what’s worth keeping in stock.'));
      return;
    }
    recs = recs.filter((r) => histCount(r) > 0).sort((a, b) => histCount(b) - histCount(a));
    const totalSearches = recs.reduce((s, r) => s + histCount(r), 0);
    const stockPicks = recs.filter((r) => histCount(r) >= 3);
    const summary = el('div', 'parts-hist-sum');
    summary.appendChild(el('span', null, recs.length + ' distinct parts · ' + totalSearches + ' lookups' + (histWindow === '12' ? ' in the last 12 months' : ' all time')));
    if (stockPicks.length) summary.appendChild(iel('span', 'parts-hist-sum__stock', 'package', stockPicks.length + ' worth keeping in stock'));
    const clr = el('button', 'btn btn--ghost btn--sm', 'Clear history');
    clr.addEventListener('click', async () => { if (!await window.tmConfirm('Clear all parts search history? This can’t be undone.')) return; const r = await window.parts.historyClear(); if (r && r.ok === false) toast(r.error || 'The search history could not be cleared. Try again.'); renderBody(); });
    summary.appendChild(clr);
    body.appendChild(summary);

    const grid = el('div', 'parts-grid');
    recs.forEach((r) => grid.appendChild(historyCard(r)));
    body.appendChild(grid);
  }

  function historyCard(r) {
    const c = last12Count(r); const count = histCount(r);
    const card = el('div', 'parts-card');
    const head = el('div', 'parts-card__head');
    const left = el('div', 'parts-hist-pn'); left.appendChild(pnEl(r.pn));
    if (r.makers && r.makers.length) left.appendChild(el('span', 'parts-grp__mk', r.makers.join(' / ')));
    head.appendChild(left);
    const badge = el('span', 'parts-hist-badge' + (count >= 3 ? ' parts-hist-badge--hot' : ''), '×' + count);
    head.appendChild(badge);
    card.appendChild(head);

    if (count >= 3) card.appendChild(iel('div', 'parts-hist-stock', 'package', 'Searched ' + count + ' times — consider keeping one in stock.'));

    const kv = el('div', 'parts-card__kv');
    const row = (k, v) => { if (!v) return; kv.appendChild(el('span', 'parts-card__k', k)); kv.appendChild(el('span', 'parts-card__v', v)); };
    const ptd = (D.partTypes || []).find((t) => t.id === r.kind);
    row('Type', ptd ? ptd.short : (r.kind === 'battery' ? 'Battery' : 'Screen panel'));
    row('All time', String(r.count));
    row('Last 12 mo', String(c));
    row('Last looked', fmtDate(r.last));
    card.appendChild(kv);

    if (r.models && r.models.length) { const m = el('div', 'parts-hist-models'); m.appendChild(el('span', 'muted', 'Fits: ')); m.appendChild(el('span', null, r.models.join(', '))); card.appendChild(m); }

    if (r.compat && r.compat.length) {
      const box = el('div', 'parts-hist-compat');
      box.appendChild(el('div', 'muted parts-hist-compat__lbl', 'Cross-compatible with:'));
      const chips = el('div', 'parts-chips');
      r.compat.forEach((pn) => {
        const chip = el('button', 'parts-chip', pn);
        chip.title = 'Look this one up';
        chip.addEventListener('click', () => { sub = 'laptops'; setPtype(r.kind || 'screen'); lq = pn; renderBody(); runLiveCompare(pn); syncSubtabs(); });
        chips.appendChild(chip);
      });
      box.appendChild(chips); card.appendChild(box);
    }

    const act = el('div', 'parts-card__act');
    const again = iel('button', 'btn btn--primary btn--sm parts-ticketbtn', 'search', 'Look up again');
    again.addEventListener('click', () => { sub = 'laptops'; setPtype(r.kind || 'screen'); const q = (r.kind === 'screen' || r.kind === 'battery') ? r.pn : (r.pn.split(' · ')[0] || r.pn); lq = q; renderBody(); runLiveCompare(q); syncSubtabs(); });
    act.appendChild(again); card.appendChild(act);
    return card;
  }

  // ---- Labour and services price list ----
  // Rows of { id, name, price (ex VAT), taxable }. Saved with the other Parts
  // settings; main checks the list again before it is written to the stick.
  const SVC_MAX = 40, SVC_NAME_MAX = 80, SVC_PRICE_MAX = 5000;
  let svcEdit = null;  // id being edited, or 'new'
  let svcMsg = '';     // problem with the row being edited
  function svcId() { return 'svc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function saveServices() { persist({ services: store.services.map((s) => ({ id: s.id, name: s.name, price: s.price, taxable: s.taxable })) }); }
  function svcFocus(sel) { setTimeout(() => { const n = els.body && els.body.querySelector(sel); if (n) { try { n.focus(); } catch (e) { /* ignore */ } } }, 0); }

  function serviceEditor(row) {
    const isNew = !row;
    const f = el('form', 'parts-svc__edit');
    f.noValidate = true;
    const fid = isNew ? 'new' : row.id;
    const nameIn = el('input', 'parts-input parts-svc__name'); nameIn.type = 'text'; nameIn.maxLength = SVC_NAME_MAX; nameIn.id = 'svcName-' + fid; nameIn.value = row ? row.name : ''; nameIn.autocomplete = 'off';
    const priceIn = el('input', 'parts-input parts-svc__price'); priceIn.type = 'number'; priceIn.min = '0'; priceIn.max = String(SVC_PRICE_MAX); priceIn.step = '0.01'; priceIn.id = 'svcPrice-' + fid; priceIn.value = row ? row.price.toFixed(2) : '';
    const tax = el('input'); tax.type = 'checkbox'; tax.checked = row ? row.taxable !== false : true; tax.id = 'svcTax-' + fid;
    const lab = (forId, text, cls) => { const l = el('label', 'parts-field' + (cls ? ' ' + cls : '')); l.htmlFor = forId; l.appendChild(el('span', null, text)); return l; };
    const ln = lab(nameIn.id, 'Name'); ln.appendChild(nameIn);
    const lp = lab(priceIn.id, 'Price ex VAT (£)'); lp.appendChild(priceIn);
    const lt = el('label', 'parts-field parts-field--check'); lt.appendChild(tax); lt.appendChild(el('span', null, 'Charge VAT'));
    const err = el('p', 'parts-svc__err', svcMsg); err.setAttribute('role', 'alert'); err.id = 'svcErr-' + fid;
    nameIn.setAttribute('aria-describedby', err.id); priceIn.setAttribute('aria-describedby', err.id);
    const save = el('button', 'btn btn--primary btn--sm', isNew ? 'Add' : 'Save'); save.type = 'submit';
    const cancel = el('button', 'btn btn--ghost btn--sm', 'Cancel'); cancel.type = 'button';
    const acts = el('div', 'parts-svc__acts'); acts.append(cancel, save);
    f.append(ln, lp, lt, acts, err);
    cancel.addEventListener('click', () => { svcEdit = null; svcMsg = ''; renderBody(); svcFocus(isNew ? '.parts-svc__add' : '[data-svc-edit="' + fid + '"]'); });
    f.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); } });
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = nameIn.value.replace(/\s+/g, ' ').trim();
      const raw = priceIn.value.trim();
      const price = raw === '' ? NaN : Number(raw);
      let problem = '';
      if (!name) problem = 'Type a name for this service.';
      else if (name.length > SVC_NAME_MAX) problem = 'The name is too long. Use ' + SVC_NAME_MAX + ' characters or fewer.';
      else if (!Number.isFinite(price) || price < 0 || price > SVC_PRICE_MAX) problem = 'Type a price from £0 to £5,000, without the £ sign.';
      if (problem) { svcMsg = problem; err.textContent = problem; (name ? priceIn : nameIn).focus(); return; }
      const clean = { name, price: Math.round(price * 100) / 100, taxable: tax.checked };
      let focusId;
      if (isNew) { if (store.services.length >= SVC_MAX) return; const id = svcId(); store.services.push(Object.assign({ id }, clean)); focusId = id; }
      else { const r = store.services.find((x) => x.id === row.id); if (r) Object.assign(r, clean); focusId = row.id; }
      svcEdit = null; svcMsg = '';
      saveServices(); renderBody();
      toast(isNew ? 'Added to your price list.' : 'Price list updated.');
      svcFocus('[data-svc-edit="' + focusId + '"]');
    });
    if (!svcMsg) svcFocus('#' + nameIn.id);
    return f;
  }

  function renderServices() {
    const wrap = el('div', 'parts-view');
    const top = el('div', 'parts-toolbar');
    top.appendChild(el('h3', 'parts-h3', 'Labour and services'));
    const add = el('button', 'btn btn--primary btn--sm parts-svc__add', 'Add a service'); add.type = 'button';
    const full = store.services.length >= SVC_MAX;
    add.disabled = full || svcEdit === 'new';
    add.addEventListener('click', () => { svcEdit = 'new'; svcMsg = ''; renderBody(); });
    top.appendChild(add);
    wrap.appendChild(top);
    wrap.appendChild(el('p', 'muted parts-svc__intro', 'Your prices for labour. Prices are ex VAT: VAT is added in quotes when “Add 20% VAT” is ticked above. Tick these in “Diagnosis and quote” to put them on a ticket or an estimate. Up to ' + SVC_MAX + ' items.' + (full ? ' The list is full, so remove one to add another.' : '')));
    const list = el('div', 'info-card parts-svc');
    if (svcEdit === 'new') list.appendChild(serviceEditor(null));
    if (!store.services.length && svcEdit !== 'new') list.appendChild(el('p', 'muted parts-note', 'No services yet. Use “Add a service” to start your price list.'));
    store.services.forEach((s) => {
      if (svcEdit === s.id) { list.appendChild(serviceEditor(s)); return; }
      const r = el('div', 'parts-svc__row');
      r.appendChild(el('span', 'parts-svc__rname', s.name));
      r.appendChild(el('span', 'parts-svc__rprice', money(s.price)));
      r.appendChild(el('span', 'parts-svc__rvat muted', s.taxable ? 'VAT added' : 'No VAT'));
      const ed = el('button', 'btn btn--ghost btn--sm', 'Edit'); ed.type = 'button'; ed.dataset.svcEdit = s.id; ed.setAttribute('aria-label', 'Edit ' + s.name);
      ed.addEventListener('click', () => { svcEdit = s.id; svcMsg = ''; renderBody(); });
      const rm = el('button', 'btn btn--ghost btn--sm', 'Remove'); rm.type = 'button'; rm.setAttribute('aria-label', 'Remove ' + s.name);
      rm.addEventListener('click', async () => {
        if (!(await window.tmConfirm({ title: 'Remove this service?', message: 'Remove “' + s.name + '” from your price list?', okLabel: 'Remove' }))) return;
        const i = store.services.findIndex((x) => x.id === s.id);
        if (i >= 0) store.services.splice(i, 1);
        saveServices(); renderBody(); toast('Removed from your price list.');
        svcFocus('.parts-svc__add');
      });
      const acts = el('div', 'parts-svc__acts'); acts.append(ed, rm);
      r.appendChild(acts);
      list.appendChild(r);
    });
    wrap.appendChild(list);
    els.body.innerHTML = ''; els.body.appendChild(wrap);
  }

  // For "Diagnosis and quote" (diagnosis-ui.js): the same price rules this tab
  // uses, the price list and the part last priced. Copies only: changing what
  // comes back changes nothing here. The trade cost is passed on only so the
  // Syncro line carries it, as "Add to ticket" does; it is never shown.
  window.TMPartsPricing = {
    ready: () => fetchStore(),
    includeVat: () => !!store.settings.includeVat,
    addVat: (ex) => addVat(ex),
    services: () => (Array.isArray(store.services) ? store.services : []).map((s) => ({ id: s.id, name: s.name, price: s.price, taxable: s.taxable !== false })),
    lastPart: () => (lastPriced ? { name: lastPriced.name, description: lastPriced.description, price: Math.round(basePrice(lastPriced.trade) * 100) / 100, cost: Math.round(lastPriced.trade * 100) / 100 } : null),
  };

  function syncSubtabs() { if (els.sub) els.sub.querySelectorAll('[data-sub]').forEach((x) => { const on = x.dataset.sub === sub; x.classList.toggle('subtab--active', on); x.setAttribute('aria-pressed', String(on)); }); }

  function renderBody() {
    renderPricing();
    if (sub === 'laptops') renderLaptops();
    else if (sub === 'services') renderServices();
    else if (sub === 'history') renderHistory();
    else if (sub === 'suppliers') renderSuppliers();
    else renderMobile();
  }

  // Read the saved settings once. The Parts tab and "Diagnosis and quote" share it.
  let fetching = null;
  function fetchStore() {
    if (!fetching) {
      fetching = (async () => {
        try {
          const p = await window.parts.get();
          if (p && typeof p === 'object' && p.ok !== false) store = Object.assign(store, p);
        } catch (e) { /* defaults */ }
        if (!Array.isArray(store.services)) store.services = [];
      })();
    }
    return fetching;
  }
  async function load() {
    if (loaded) { renderBody(); return; }
    await fetchStore();
    loadPartsDb();
    loaded = true;
    renderBody();
  }

  // Other tabs (the Battery tab's replacement finder) hand a battery over here
  // for a full quote: open Parts → Laptops on the battery part type and search.
  window.tmParts = {
    async openBattery(q) {
      const tab = document.querySelector('.tab[data-tab="parts"]');
      if (tab) tab.click();
      await load();
      sub = 'laptops'; setPtype('battery'); lq = String(q || '').trim();
      syncSubtabs(); renderBody();
      if (lq) runLiveCompare(lq);
    },
  };

  window.addEventListener('DOMContentLoaded', () => {
    els.pricing = $('#partsPricing'); els.body = $('#partsBody'); els.sub = $('#partsSub');
    if (!els.body) return;
    if (els.sub) els.sub.querySelectorAll('[data-sub]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.classList.contains('subtab--active')));
      b.addEventListener('click', () => {
        sub = b.dataset.sub;
        els.sub.querySelectorAll('[data-sub]').forEach((x) => { const on = x === b; x.classList.toggle('subtab--active', on); x.setAttribute('aria-pressed', String(on)); });
        renderBody();
      });
    });
    const tab = document.querySelector('.tab[data-tab="parts"]');
    if (tab) tab.addEventListener('click', load);
  });
})();
