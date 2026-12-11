'use strict';

// GPU toolkit tab. Lazy-loads on first open (mirrors inform.js), reads the
// read-only collector via window.gpu.read(), and renders four cards:
//   A Current graphics   B Upgrade advisor   C Driver cleanup (DDU)   D Stress test & checks
// No inline JS anywhere (CSP script-src 'self'); all behaviour via addEventListener.
// Network I/O stays in main: Syncro through window.tmSyncroPost / window.syncro,
// external pages only through window.sys.openUrl.
(function () {
  const els = {};
  let data = null;
  let loading = false;
  let selectedOpt = null; // the advisor option currently chosen for the estimate

  function $(s) { return document.querySelector(s); }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  // PowerShell can wrap a failed collector block as a one-element array holding
  // null (e.g. @($null)), so always drop non-object entries before reading them.
  function objArr(v) { return arr(v).filter((x) => x && typeof x === 'object'); }

  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3200);
  }

  // ---------- pure logic (unit-tested in scratchpad/gpu-logic.test.js) ----------

  const TM = () => window.TM_GPU || { gpuIndex: [], cpuFeed: { entries: [] }, priceBandsUsedGBP: [], priceBandsNewGBP: [] };

  // Lowercase, drop vendor noise, keep hyphens (CPU model numbers need them).
  function normName(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/\(r\)|\(tm\)|\u00ae|\u2122/g, ' ')
      .replace(/\bnvidia\b|\bgeforce\b|\bamd\b|\bradeon\b|\bintel\b|\blaptop gpu\b|\bgraphics\b|\bseries\b/g, ' ')
      .replace(/[^a-z0-9 -]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Best GPU match: longest alias that is a substring of the normalised name.
  function matchGpu(name) {
    const db = TM().gpuIndex || [];
    const n = normName(name);
    if (!n) return null;
    let best = null;
    let bestLen = 0;
    for (const g of db) {
      for (const a of g.aliases || []) {
        const na = normName(a);
        if (na && n.indexOf(na) >= 0 && na.length > bestLen) { best = g; bestLen = na.length; }
      }
    }
    return best;
  }

  function matchCpuFeed(cpuName) {
    const n = normName(cpuName);
    if (!n) return null;
    for (const e of (TM().cpuFeed && TM().cpuFeed.entries) || []) {
      for (const m of e.match || []) {
        if (n.indexOf(String(m).toLowerCase()) >= 0) return e.feedIndex;
      }
    }
    return null;
  }

  function upliftPct(oldG, newG) {
    if (!oldG || !newG || !oldG.index) return null;
    return Math.round((newG.index / oldG.index - 1) * 100);
  }

  function upliftBand(pct) {
    if (pct == null) return '';
    if (pct >= 120) return 'future-proofing';
    if (pct >= 70) return 'a big jump';
    if (pct >= 30) return 'noticeably smoother';
    if (pct >= 10) return 'a modest step up';
    return 'a sidegrade — not worth it';
  }

  // Buyable cards meaningfully faster than the current one, spread across a
  // ladder from a modest step up to a halo upgrade, nearest-to-target and
  // de-duplicated. The fastest available card is always offered so the tech can
  // go as far as the customer's budget allows (not capped at a mid-tier pick).
  function suggestUpgrades(oldG) {
    if (!oldG || !oldG.index) return [];
    const cands = (TM().gpuIndex || []).filter((g) => g.index > oldG.index * 1.1 && g.name !== oldG.name);
    if (!cands.length) return [];
    const targets = [1.4, 1.85, 2.5, 3.5, 5, 7].map((m) => oldG.index * m);
    const picks = [];
    for (const t of targets) {
      let best = null;
      let bestD = Infinity;
      for (const g of cands) {
        if (picks.indexOf(g) >= 0) continue;
        const d = Math.abs(g.index - t);
        if (d < bestD) { bestD = d; best = g; }
      }
      if (best && picks.indexOf(best) < 0) picks.push(best);
    }
    // Always include the single fastest available card as the top halo option.
    const top = cands.reduce((a, b) => (b.index > a.index ? b : a), cands[0]);
    if (picks.indexOf(top) < 0) picks.push(top);
    picks.sort((a, b) => a.index - b.index);
    return picks.slice(0, 8);
  }

  function bandMatch(label, g) {
    const nl = normName(label);
    if ((g.aliases || []).some((a) => normName(a) === nl)) return true;
    return normName(g.name) === nl;
  }

  function priceBand(g) {
    if (!g) return null;
    for (const b of TM().priceBandsNewGBP || []) {
      if (bandMatch(b.card, g)) return b.band + ' new';
    }
    for (const b of TM().priceBandsUsedGBP || []) {
      for (const ex of b.examples || []) {
        if (bandMatch(ex, g)) return b.band + ' used';
      }
    }
    return null;
  }

  // Mid-point of a "£350–£480 used" style band, for the estimate price prefill.
  function bandMidpoint(bandStr) {
    if (!bandStr) return null;
    const nums = String(bandStr).match(/\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) return null;
    const vals = nums.map(Number);
    if (vals.length === 1) return Math.round(vals[0]);
    return Math.round((vals[0] + vals[1]) / 2);
  }

  // Offline CPU-bottleneck heuristic. Higher resolution softens the threshold.
  function bottleneck(cpuName, gpuIndex, horiz) {
    const feed = matchCpuFeed(cpuName);
    if (!feed || !gpuIndex) return { known: false };
    const res1080 = !horiz || horiz <= 1920;
    const thr = res1080 ? 1.15 : 1.3;
    if (gpuIndex > feed * thr) {
      return { known: true, warn: true, strong: gpuIndex > feed * 1.4, feed: feed };
    }
    return { known: true, warn: false, feed: feed };
  }

  function isBasicDisplay(name) {
    return /microsoft basic display|basic render|standard vga/i.test(String(name || ''));
  }

  // Pick the adapter to advise on: first that matches the table, else the first
  // non-basic adapter, else the first adapter.
  function primaryAdapter(adapters) {
    const list = objArr(adapters);
    if (!list.length) return null;
    for (const a of list) { if (matchGpu(a.name)) return a; }
    for (const a of list) { if (!isBasicDisplay(a.name)) return a; }
    return list[0];
  }

  // Build advisor option rows for the current GPU.
  function buildOptions(oldG, cpuName, horiz) {
    if (!oldG) return [];
    return suggestUpgrades(oldG).map((g) => {
      const up = upliftPct(oldG, g);
      const bn = bottleneck(cpuName, g.index, horiz);
      const notes = [g.vram + ' GB'];
      if (bn.known && bn.warn) notes.push('CPU may limit @1080p');
      return { gpu: g, name: g.name, uplift: up, band: priceBand(g), notes: notes.join(' · '), bottleneck: bn };
    });
  }

  // ---------- rendering helpers ----------

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function card(title) {
    const c = el('section', 'info-card');
    c.appendChild(el('h3', 'info-card__title', title));
    return c;
  }
  function kvGrid(pairs) {
    const grid = el('div', 'kv');
    for (const [k, v] of pairs) {
      if (v === null || v === undefined || v === '') continue;
      grid.appendChild(el('div', 'kv__k', k));
      grid.appendChild(el('div', 'kv__v', String(v)));
    }
    return grid;
  }
  function stat(val, label, variant) {
    const s = el('div', 'gpu-stat' + (variant ? ' gpu-stat--' + variant : ''));
    s.appendChild(el('div', 'gpu-stat__val', val));
    s.appendChild(el('div', 'gpu-stat__lbl', label));
    return s;
  }
  function tempVariant(t) {
    if (t == null) return '';
    if (t >= 85) return 'bad';
    if (t >= 70) return 'warn';
    return 'good';
  }

  // ---------- load / error ----------

  async function load() {
    if (loading) return;
    loading = true;
    els.status.hidden = false;
    els.error.hidden = true;
    els.content.hidden = true;
    els.statusText.textContent = 'Reading graphics hardware…';
    try {
      const warm = window.TMPrefetch && window.TMPrefetch.take && window.TMPrefetch.take('gpu');
      const res = await (warm || window.gpu.read());
      if (!res || res.ok !== true) { showError(res ? res.error : 'Unknown error'); return; }
      data = res.data;
      render(data);
    } catch (err) {
      showError((err && err.message) || String(err));
    } finally {
      loading = false;
    }
  }

  function showError(message) {
    els.status.hidden = true;
    els.content.hidden = true;
    els.errorDetail.textContent = message || '(no detail)';
    els.error.hidden = false;
  }

  function render(d) {
    d = d || {};
    els.status.hidden = true;
    els.error.hidden = true;
    els.content.hidden = false;
    els.content.innerHTML = '';
    selectedOpt = null;

    const adapters = objArr(d.adapters);
    const rawCount = arr(d.adapters).length; // may include entries we couldn't read
    const primary = primaryAdapter(adapters);
    const cpuName = (d.cpu && d.cpu.name) || '';
    const nvidiaRows = d.nvidia && d.nvidia.present ? objArr(d.nvidia.rows) : [];

    els.content.appendChild(renderCurrent(adapters, primary, nvidiaRows, rawCount));
    els.content.appendChild(renderAdvisor(primary, cpuName, adapters));
    els.content.appendChild(renderDDU());
    els.content.appendChild(renderStress(primary, nvidiaRows));
  }

  // ---------- Card A: current graphics ----------

  function renderCurrent(adapters, primary, nvidiaRows, rawCount) {
    const c = card('Current graphics');
    if (!adapters.length) {
      c.appendChild(el('p', 'muted', rawCount
        ? 'Graphics hardware was detected, but its details couldn’t be read on this machine. The upgrade, driver-cleanup and stress-test tools below still work.'
        : 'No graphics adapter was detected.'));
      return c;
    }
    adapters.forEach((a, i) => {
      if (!a) return;
      if (i > 0) c.appendChild(el('hr', 'gpu-sep'));
      const vram = a.vramMB ? (a.vramMB >= 1024 ? Math.round(a.vramMB / 1024) + ' GB' : a.vramMB + ' MB') : null;
      const statusTxt = a.errorCode === 43
        ? 'Code 43 — Windows stopped the device'
        : a.errorCode && a.errorCode !== 0
          ? 'Device error (code ' + a.errorCode + ')'
          : (a.deviceStatus || 'Working properly');
      c.appendChild(kvGrid([
        ['Adapter', (a.name || 'Unknown adapter') + (vram ? ' (' + vram + ')' : '')],
        ['Driver', [a.driverVersion, a.driverDate].filter(Boolean).join('  ')],
        ['Resolution', a.resolution ? a.resolution + (a.refreshHz ? '  ' + a.refreshHz + ' Hz' : '') : null],
        ['Device status', statusTxt],
      ]));
    });
    // Live NVIDIA sensors, when the driver's nvidia-smi was present.
    if (nvidiaRows.length) {
      const r = nvidiaRows[0];
      const tiles = el('div', 'gpu-tiles');
      if (r.tempC != null) tiles.appendChild(stat(r.tempC + '°C', 'GPU temp', tempVariant(r.tempC)));
      if (r.utilPct != null) tiles.appendChild(stat(r.utilPct + '%', 'Utilisation'));
      if (r.powerW != null) tiles.appendChild(stat(Math.round(r.powerW) + ' W', 'Board power'));
      if (r.pcieGen && r.pcieWidth) tiles.appendChild(stat('x' + r.pcieWidth + ' ' + r.pcieGen + '.0', 'PCIe link', 'good'));
      if (r.coreClockMHz != null) tiles.appendChild(stat(r.coreClockMHz + ' MHz', 'Core clock'));
      c.appendChild(tiles);
    }
    c.appendChild(el('p', 'muted gpu-foot', 'Live temps/clocks show when an NVIDIA driver (nvidia-smi) is present. AMD/Intel live sensors: a later phase.'));
    return c;
  }

  // ---------- Card B: upgrade advisor ----------

  function renderAdvisor(primary, cpuName, adapters) {
    const c = card('Upgrade advisor');
    const oldG = primary ? matchGpu(primary.name) : null;
    if (primary) primary.displayName = primary.name;

    if (!oldG) {
      c.appendChild(el('p', 'muted', primary
        ? 'Couldn’t match “' + primary.name + '” to the performance table, so upgrade figures are hidden (we never guess uplift).'
        : 'No graphics adapter to advise on.'));
      return c;
    }

    c.appendChild(el('p', 'muted gpu-foot',
      'Current card baseline index ' + oldG.index + ' (RTX 3060 = 100). Uplift is approximate 1080p raster, ±10%.'));

    const opts = buildOptions(oldG, cpuName, primary.horiz);
    if (!opts.length) {
      c.appendChild(el('p', 'muted', 'This is already a high-end card — no clearly faster upgrade in the table worth quoting.'));
      return c;
    }

    // Dropdown to choose the primary option (flows into the estimate).
    const row = el('div', 'gpu-row');
    const lab = el('label', 'muted');
    lab.textContent = 'Suggested upgrade';
    lab.setAttribute('for', 'gpuOptSelect');
    const sel = el('select', 'gpu-select');
    sel.id = 'gpuOptSelect';
    opts.forEach((o, i) => {
      const op = el('option', null, o.name + ' — up to +' + o.uplift + '% (' + upliftBand(o.uplift) + ')');
      op.value = String(i);
      sel.appendChild(op);
    });
    row.appendChild(lab);
    row.appendChild(sel);
    c.appendChild(row);

    // Bottleneck banner (driven by the selected option).
    const banner = el('div', 'gpu-banner gpu-banner--warn');
    banner.hidden = true;
    c.appendChild(banner);

    // Options table.
    const tbl = el('table', 'info-table gpu-table');
    const thead = el('thead');
    const htr = el('tr');
    ['Option', 'Uplift (1080p)', 'UK price band', 'Notes'].forEach((h) => htr.appendChild(el('th', null, h)));
    thead.appendChild(htr);
    tbl.appendChild(thead);
    const tb = el('tbody');
    opts.forEach((o) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, o.name));
      tr.appendChild(el('td', null, 'up to +' + o.uplift + '%'));
      tr.appendChild(el('td', null, o.band || '—'));
      tr.appendChild(el('td', null, o.notes || ''));
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    c.appendChild(tbl);

    // Estimate controls.
    const er = el('div', 'gpu-row gpu-row--estimate');
    const priceLab = el('label', 'muted');
    priceLab.textContent = 'Estimate price (£)';
    priceLab.setAttribute('for', 'gpuEstPrice');
    const price = el('input', 'gpu-input');
    price.type = 'number';
    price.step = '5';
    price.id = 'gpuEstPrice';
    const vatLab = el('label', 'muted gpu-vat');
    const vat = el('input');
    vat.type = 'checkbox';
    vat.checked = true;
    vat.id = 'gpuEstVat';
    vatLab.appendChild(vat);
    vatLab.appendChild(document.createTextNode(' Add 20% VAT'));
    const sendBtn = el('button', 'btn btn--sm', 'Send options to Syncro');
    const estBtn = el('button', 'btn btn--primary btn--sm', 'Create estimate');
    er.appendChild(priceLab);
    er.appendChild(price);
    er.appendChild(vatLab);
    er.appendChild(sendBtn);
    er.appendChild(estBtn);
    c.appendChild(er);

    // Live pricing (Target Components trade + eBay) for the selected card.
    const canLive = !!(window.parts && window.parts.search);
    const liveRow = el('div', 'gpu-row');
    const liveBtn = el('button', 'btn btn--sm', 'Check live price');
    const liveHint = el('span', 'muted gpu-foot', 'Target Components (trade, ex-VAT) + eBay UK, for the selected card.');
    const liveBox = el('div', 'gpu-live');
    liveBox.hidden = true;
    if (canLive) {
      liveRow.appendChild(liveBtn);
      liveRow.appendChild(liveHint);
      c.appendChild(liveRow);
      c.appendChild(liveBox);
    }

    c.appendChild(el('p', 'muted gpu-foot',
      'Baked prices are indicative (late-2025, volatile). “Check live price” pulls your suppliers’ current prices — Target is trade ex-VAT, so add your margin and VAT before quoting.'));

    function choose(i) {
      selectedOpt = opts[i] || null;
      // A previous live lookup was for a different card — clear it.
      liveBox.hidden = true;
      liveBox.innerHTML = '';
      liveBtn.disabled = false;
      liveBtn.textContent = 'Check live price';
      if (!selectedOpt) return;
      const bn = selectedOpt.bottleneck;
      if (bn && bn.known && bn.warn) {
        banner.hidden = false;
        banner.innerHTML = '';
        const strong = el('strong', null, 'Heads-up — the processor may limit this card at 1080p. ');
        banner.appendChild(strong);
        banner.appendChild(document.createTextNode(
          'The current CPU (' + (cpuName || 'unknown') + ') can hold back a ' + selectedOpt.name +
          ' at 1080p, so you may not see the full benefit in some games. At 1440p or higher the gap closes — ' +
          'consider a cheaper card now, or budget a CPU upgrade alongside.'));
      } else {
        banner.hidden = true;
      }
      const mid = bandMidpoint(selectedOpt.band);
      if (mid != null) price.value = String(mid);
    }

    sel.addEventListener('change', () => choose(parseInt(sel.value, 10) || 0));
    choose(0);

    if (canLive) liveBtn.addEventListener('click', () => fetchLivePrice(liveBtn, liveBox, price));

    sendBtn.addEventListener('click', () => {
      const html = syncroOptionsHtml(primary, opts);
      window.tmSyncroPost(sendBtn, 'TM Toolset — GPU upgrade options', html);
    });
    estBtn.addEventListener('click', () => createEstimate(estBtn, price, vat));

    return c;
  }

  function syncroOptionsHtml(primary, opts) {
    const esc = window.tmEsc || ((s) => String(s == null ? '' : s));
    let h = '<h3>GPU upgrade options — current: ' + esc(primary ? primary.name : 'unknown') + '</h3>';
    h += '<table border="1" cellpadding="6" style="border-collapse:collapse">';
    h += '<tr><th>Option</th><th>Uplift (1080p)</th><th>UK price band</th><th>Notes</th></tr>';
    opts.forEach((o) => {
      h += '<tr><td>' + esc(o.name) + '</td><td>up to +' + o.uplift + '%</td><td>' +
        esc(o.band || '—') + '</td><td>' + esc(o.notes || '') + '</td></tr>';
    });
    h += '</table><p><em>Indicative only — performance ±10%, prices move; confirm live before ordering.</em></p>';
    return h;
  }

  // ---- live supplier pricing (Target trade + eBay), via the existing parts bridge ----
  // Network I/O and the tech's saved supplier keys stay in main; we only pass a
  // model name and read back {supplier,title,priceNum,price,url,inStock,stock}.
  async function fetchLivePrice(btn, box, priceInput) {
    if (!selectedOpt) { toast('Choose an upgrade option first.', 'error'); return; }
    if (!(window.parts && window.parts.search)) { toast('Update the app to use this.', 'error'); return; }
    const model = selectedOpt.name;
    const terms = [model];
    const trimmed = model.replace(/\s+\d+\s*gb$/i, '').trim(); // "RTX 3060 12GB" -> also "RTX 3060"
    if (trimmed && trimmed !== model) terms.push(trimmed);
    const suppliers = [
      { id: 'target', name: 'Target Components', live: 'target', base: '' },
      { id: 'ebay', name: 'eBay UK', live: 'ebay', base: '' },
    ];
    btn.disabled = true;
    const was = btn.textContent;
    btn.textContent = 'Checking…';
    box.hidden = false;
    box.innerHTML = '';
    const loading = el('div', 'gpu-row');
    loading.appendChild(el('span', 'spinner', ''));
    loading.appendChild(el('span', 'muted', 'Fetching live prices for ' + model + '…'));
    box.appendChild(loading);
    let r = null;
    try { r = await window.parts.search({ queries: terms, suppliers: suppliers }); } catch (e) { /* handled below */ }
    box.innerHTML = '';
    btn.disabled = false;
    btn.textContent = 'Refresh live price';
    const items = (r && r.items) || [];
    if (!items.length) { renderLiveEmpty(box, model); return; }
    renderLiveResults(box, items, priceInput);
  }

  function renderLiveEmpty(box, model) {
    box.appendChild(el('p', 'muted', 'No live prices came back. Some suppliers (eBay especially) block apps from reading them, and Target needs your XML keys in Settings. Open them on the supplier site instead:'));
    const row = el('div', 'gpu-row');
    const tgt = el('button', 'btn btn--ghost btn--sm', 'Open Target');
    tgt.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.targetcomponents.co.uk/'); });
    const eb = el('button', 'btn btn--ghost btn--sm', 'Open eBay');
    eb.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.ebay.co.uk/sch/i.html?_nkw=' + encodeURIComponent(model)); });
    row.appendChild(tgt);
    row.appendChild(eb);
    box.appendChild(row);
  }

  function renderLiveResults(box, items, priceInput) {
    // items arrive sorted in-stock-then-cheapest; pre-fill the estimate from the best.
    const best = items.find((it) => it.inStock && it.priceNum != null) || items.find((it) => it.priceNum != null);
    if (best && best.priceNum != null) {
      priceInput.value = String(Math.round(best.priceNum * 100) / 100);
      const isTrade = /target/i.test(best.supplier || '');
      box.appendChild(el('p', 'muted gpu-foot',
        'Estimate pre-filled from ' + (best.supplier || 'supplier') + ' ' + (best.price || '') +
        (isTrade ? ' — trade, ex-VAT, so add your margin and VAT.' : '.')));
    }
    const tbl = el('table', 'info-table gpu-table');
    const thead = el('thead');
    const htr = el('tr');
    ['Supplier', 'Item', 'Price', 'Stock', ''].forEach((h) => htr.appendChild(el('th', null, h)));
    thead.appendChild(htr);
    tbl.appendChild(thead);
    const tb = el('tbody');
    items.slice(0, 6).forEach((it) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, it.supplier || ''));
      tr.appendChild(el('td', null, (it.title || '').slice(0, 70)));
      tr.appendChild(el('td', null, it.price || '—'));
      tr.appendChild(el('td', null, it.stock || (it.inStock ? 'In stock' : '')));
      const actTd = el('td', 'gpu-live__act');
      if (it.priceNum != null) {
        const use = el('button', 'btn btn--ghost btn--sm', 'Use £' + (Math.round(it.priceNum * 100) / 100));
        use.addEventListener('click', () => { priceInput.value = String(Math.round(it.priceNum * 100) / 100); toast('Estimate price set to ' + (it.price || '£' + it.priceNum) + '.'); });
        actTd.appendChild(use);
      }
      if (it.url) {
        const open = el('button', 'btn btn--ghost btn--sm', 'Open');
        open.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl(it.url); });
        actTd.appendChild(open);
      }
      tr.appendChild(actTd);
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    box.appendChild(tbl);
  }

  async function createEstimate(btn, priceInput, vatInput) {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.id) { toast('Load a ticket in the top bar first.', 'error'); return; }
    if (!t.customerId) { toast('That ticket has no customer on file.', 'error'); return; }
    if (!(window.syncro && window.syncro.createEstimate)) { toast('Update the app to use this.', 'error'); return; }
    if (!selectedOpt) { toast('Choose an upgrade option first.', 'error'); return; }
    const price = Math.round((parseFloat(priceInput.value) || 0) * 100) / 100;
    if (price <= 0) { toast('Enter an estimate price first.', 'error'); return; }
    const taxable = !!vatInput.checked;
    const label = 'GPU upgrade — ' + selectedOpt.name;
    const lines = [{ item: label, name: label, price: price, cost: price, quantity: 1, taxable: taxable }];
    btn.disabled = true;
    const was = btn.textContent;
    btn.textContent = 'Creating…';
    try {
      const r = await window.syncro.createEstimate({ customerId: t.customerId, ticketId: t.id, name: label + ' quote', lines: lines });
      if (r && r.ok) {
        toast(r.message || 'Estimate created.');
        if (r.url && window.sys && window.sys.openUrl) { try { window.sys.openUrl(r.url); } catch (e) { /* ignore */ } }
      } else {
        toast('Syncro: ' + ((r && r.message) || 'failed'), 'error');
      }
    } catch (e) {
      toast('Syncro error: ' + ((e && e.message) || e), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = was;
    }
  }

  // ---------- Card C: driver cleanup (DDU) ----------

  function renderDDU() {
    const c = card('Driver cleanup (DDU)');
    c.appendChild(el('p', 'muted gpu-foot',
      'Use DDU to fully remove graphics drivers before a GPU swap, or to fix Code 43 / black-screen / vendor-change issues. A normal uninstall leaves remnants behind.'));
    const row = el('div', 'gpu-row');
    const btn = el('button', 'btn btn--primary btn--sm', 'Open official DDU download');
    btn.addEventListener('click', () => {
      if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.wagnardsoft.com/ddu');
    });
    row.appendChild(btn);
    row.appendChild(el('span', 'muted gpu-foot', 'wagnardsoft.com — not bundled (closed licence).'));
    c.appendChild(row);
    const steps = el('ol', 'gpu-steps');
    [
      'Download the new driver and GPU-Z first; avoid beta drivers.',
      'Disable Windows auto-driver-install, or go offline, so Windows can’t reinstall mid-process.',
      'Extract DDU to a simple path like C:\\DDU — not the Desktop or a user folder.',
      'Boot into Safe Mode (especially for NVIDIA).',
      'Device type = GPU → choose the vendor → “Clean and restart”.',
      'Install the downloaded driver, reboot, and confirm in Device Manager (it should no longer read “Microsoft Basic Display Adapter”).',
    ].forEach((s) => steps.appendChild(el('li', null, s)));
    c.appendChild(steps);
    c.appendChild(el('p', 'muted gpu-foot', 'Use DDU only when troubleshooting points to it, not for routine driver updates.'));
    return c;
  }

  // ---------- Card D: stress test & health check ----------

  function renderStress(primary, nvidiaRows) {
    const c = card('Stress test & health check');

    const warn = el('div', 'gpu-banner gpu-banner--warn');
    warn.appendChild(el('strong', null, 'Run with care. '));
    warn.appendChild(document.createTextNode(
      'Stress tests push the card hard. On suspect hardware, stop if temps pass ~80°C and keep climbing (cards throttle near 95°C). Keep runs to 10–20 minutes. FurMark is not bundled — it’s a “power virus” and unsafe on failing hardware.'));
    c.appendChild(warn);

    const row = el('div', 'gpu-row');
    const occt = el('button', 'btn btn--sm', 'Open OCCT (stability + VRAM)');
    occt.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.ocbase.com/'); });
    const supo = el('button', 'btn btn--sm', 'Open Unigine Superposition');
    supo.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://benchmark.unigine.com/superposition'); });
    row.appendChild(occt);
    row.appendChild(supo);
    c.appendChild(row);

    c.appendChild(el('p', 'muted gpu-foot',
      'What to watch during a run: core / hotspot / VRAM temps, clock throttling, board power, fan response, visual artifacts (a classic VRAM fault), and any crash / TDR / driver reset.'));

    // Post-upgrade verification checklist.
    c.appendChild(el('h4', 'gpu-subhead', 'Post-upgrade verification'));
    const rows = buildChecklist(primary, nvidiaRows);
    rows.forEach((r) => c.appendChild(checkRow(r)));

    if (primary && primary.errorCode === 43) {
      const note = el('div', 'gpu-banner gpu-banner--crit');
      note.appendChild(el('strong', null, 'Code 43 present. '));
      note.appendChild(document.createTextNode(
        'If it persists on a clean driver, the card is likely faulty (warranty / RMA). Disable Windows auto-driver-update while troubleshooting.'));
      c.appendChild(note);
    }
    return c;
  }

  function buildChecklist(primary, nvidiaRows) {
    const p = primary || {};
    const haveNv = nvidiaRows.length > 0;
    const haveAdapter = !!p.name; // nothing was read ⇒ don't assert a passing device-error check
    const okName = p.name && !isBasicDisplay(p.name);
    const noErr = !p.errorCode || p.errorCode === 0;
    const vramOk = p.vramMB && p.vramMB > 0;
    const drvOk = !!p.driverVersion;
    const nv = haveNv ? nvidiaRows[0] : null;
    const pcieOk = nv && nv.pcieWidth;
    return [
      { label: 'Card detected & correct model (not “Basic Display Adapter”)', mode: 'auto', verdict: okName ? 'pass' : 'fail' },
      { label: 'No Code 43 / device error', mode: 'auto', verdict: !haveAdapter ? 'check' : (noErr ? 'pass' : 'fail') },
      { label: 'VRAM size reported (not 0 MB)', mode: 'auto', verdict: vramOk ? 'pass' : 'fail' },
      { label: 'Driver installed (compare version to the pre-swap baseline)', mode: 'auto', verdict: drvOk ? 'info' : 'fail', pill: drvOk ? (p.driverVersion) : null },
      { label: 'PCIe link width/speed — check under load', mode: 'auto', verdict: pcieOk ? 'info' : 'check', pill: pcieOk ? ('x' + nv.pcieWidth + ' ' + (nv.pcieGen || '?') + '.0') : null },
      { label: 'Temps / clocks / power under load within spec', mode: haveNv ? 'monitor' : 'guide' },
      { label: 'No display artifacts (flicker / corruption)', mode: 'guide' },
      { label: 'Short stress run completes with no crash / TDR', mode: 'guide' },
      { label: 'All display outputs at the correct resolution / refresh', mode: 'guide' },
    ];
  }

  function checkRow(r) {
    const wrap = el('div', 'gpu-chk');
    const box = el('input');
    box.type = 'checkbox';
    box.setAttribute('aria-label', r.label);
    let pill;
    if (r.mode === 'auto') {
      box.checked = r.verdict === 'pass';
      box.disabled = true;
      const kind = r.verdict === 'pass' ? 'ok' : r.verdict === 'fail' ? 'crit' : 'info';
      const txt = r.pill ? ('Auto · ' + r.pill) : ('Auto · ' + (r.verdict === 'pass' ? 'pass' : r.verdict === 'fail' ? 'fail' : 'check'));
      pill = el('span', 'gpu-pill gpu-pill--' + kind, txt);
    } else if (r.mode === 'monitor') {
      pill = el('span', 'gpu-pill gpu-pill--info', 'Auto monitor');
    } else {
      pill = el('span', 'gpu-pill gpu-pill--warn', 'Guide');
    }
    wrap.appendChild(box);
    wrap.appendChild(el('span', 'gpu-chk__lbl', r.label));
    wrap.appendChild(pill);
    return wrap;
  }

  // ---------- init ----------

  window.addEventListener('DOMContentLoaded', () => {
    els.status = $('#gpuStatus');
    els.statusText = $('#gpuStatusText');
    els.error = $('#gpuError');
    els.errorDetail = $('#gpuErrorDetail');
    els.content = $('#gpuContent');
    els.refresh = $('#gpuRefresh');
    els.retry = $('#gpuRetry');
    if (!els.content) return;

    els.refresh && els.refresh.addEventListener('click', load);
    els.retry && els.retry.addEventListener('click', load);

    if (window.gpu && window.gpu.onProgress) {
      window.gpu.onProgress((msg) => { if (loading) els.statusText.textContent = 'Reading: ' + msg + '…'; });
    }

    // Defer the collector until the GPU tab is first opened (panel hidden at boot).
    const tab = document.querySelector('.tab[data-tab="gpu"]');
    if (tab) {
      let started = false;
      tab.addEventListener('click', () => { if (!started) { started = true; load(); } });
    } else {
      load();
    }
  });
})();
