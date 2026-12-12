'use strict';

// Battery tab extras built from the battery read: the live power line, the
// capacity history chart, the charger check, the swelling check and the
// wording for the customer. Everything is built with textContent / SVG DOM;
// nothing from the device is ever inserted as HTML.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function svg(tag, attrs) { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, String(attrs[k])); return n; }
  function T() { return window.TMBattery; }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function monthYear(d, long) { return (long ? MONTHS_LONG : MONTHS)[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); }

  // ---- names ----
  const MAKERS = { SMP: 'Simplo', SWD: 'Sunwoda', LGC: 'LG Chem', LGES: 'LG Energy Solution', SDI: 'Samsung SDI', SANYO: 'Sanyo', SNY: 'Sony', SONY: 'Sony', MURATA: 'Murata', PANASONIC: 'Panasonic', ATL: 'Amperex (ATL)', BYD: 'BYD', CELXPERT: 'Celxpert', CPT: 'Celxpert', DESAY: 'Desay', DYNAPACK: 'Dynapack', COSMX: 'Cosmx', SCUD: 'Scud', LISHEN: 'Lishen', SUNWODA: 'Sunwoda', SIMPLO: 'Simplo', DP: 'Dynapack', SAMSUNG: 'Samsung SDI' };
  function makerName(m) {
    const raw = String(m || '').trim(); if (!raw) return '';
    const k = raw.toUpperCase().replace(/[^A-Z]/g, '');
    const hit = MAKERS[k] || (k.startsWith('SAMSUNG') ? 'Samsung SDI' : '');
    return hit && hit.toUpperCase().replace(/[^A-Z]/g, '') !== k ? hit + ' (' + raw + ')' : raw;
  }
  function chemName(c) {
    const k = String(c || '').trim().toUpperCase();
    if (!k) return '';
    if (k === 'LION' || k === 'LI-I' || k === 'LIION') return 'Lithium-ion';
    if (k === 'LIP' || k === 'LIPO') return 'Lithium-polymer';
    if (k === 'PBAC') return 'Lead-acid';
    if (k === 'NIMH') return 'Nickel-metal hydride';
    return String(c).trim();
  }

  // Laptop name from the report: "ASUSTeK COMPUTER INC." + "ASUS TUF Gaming F15
  // FX507ZC4_FX577ZC4" becomes "ASUS TUF Gaming F15 FX507ZC4 / FX577ZC4".
  const BRANDS = [[/^asustek.*|^asus.*/i, 'ASUS'], [/^hewlett[- ]?packard.*|^hp\b.*/i, 'HP'], [/^lenovo.*/i, 'Lenovo'], [/^dell.*/i, 'Dell'], [/^acer.*/i, 'Acer'], [/^micro-?star.*|^msi\b.*/i, 'MSI'], [/^microsoft.*/i, 'Microsoft'], [/^samsung.*/i, 'Samsung'], [/^huawei.*/i, 'Huawei'], [/^gigabyte.*/i, 'Gigabyte'], [/^razer.*/i, 'Razer'], [/^apple.*/i, 'Apple'], [/^toshiba.*|^dynabook.*/i, 'Dynabook'], [/^fujitsu.*/i, 'Fujitsu'], [/^medion.*/i, 'Medion'], [/^lg electronics.*/i, 'LG']];
  function laptopName(data) {
    const sys = data && data.report && data.report.system; if (!sys) return '';
    const raw = String(sys.manufacturer || '').trim();
    const hit = BRANDS.find(([re]) => re.test(raw));
    const brand = hit ? hit[1] : raw.replace(/\b(inc|ltd|co|corp|corporation|computer|technology|international)\b\.?/gi, '').replace(/[,.\s]+$/, '').trim();
    const product = String(sys.product || '').trim().replace(/_/g, ' / ').replace(/\s+/g, ' ');
    if (!product || /^(to be filled|default string|system product name)/i.test(product)) return brand;
    return product.toLowerCase().startsWith(brand.toLowerCase()) ? product : (brand ? brand + ' ' + product : product);
  }

  // ---- time ----
  function dur(sec) {
    if (!(sec > 0)) return '';
    const m = Math.round(sec / 60); const h = Math.floor(m / 60); const r = m % 60;
    return h ? h + ' h' + (r ? ' ' + r + ' m' : '') : r + ' m';
  }
  // Spoken form for the customer: nearest quarter hour.
  function durSpoken(sec) {
    if (!(sec > 0)) return '';
    const q = Math.max(1, Math.round(sec / 900)); const h = Math.floor(q / 4); const f = q % 4;
    if (!h) return (f * 15) + ' minutes';
    const frac = ['', '¼', '½', '¾'][f];
    return h + frac + (h === 1 && !frac ? ' hour' : ' hours');
  }
  function runtime(data) {
    const r = data && data.report && data.report.runtime;
    return r && r.fullSec ? { now: r.fullSec, fresh: r.designSec || null } : null;
  }

  // ---- live power ----
  const BAD_RATE = (v) => typeof v !== 'number' || !isFinite(v) || v <= 0 || v >= 2147483647;
  function live(data) {
    const list = Array.isArray(data && data.live) ? data.live : [];
    const pct = data && typeof data.currentChargePct === 'number' ? data.currentChargePct : null;
    const online = list.length ? list.some((x) => x.powerOnline) : (data && data.onACPower === true ? true : data && data.onACPower === false ? false : null);
    const charging = list.some((x) => x.charging);
    const inW = list.reduce((a, x) => a + (BAD_RATE(x.chargeRate) ? 0 : x.chargeRate), 0) / 1000;
    const outW = list.reduce((a, x) => a + (BAD_RATE(x.dischargeRate) ? 0 : x.dischargeRate), 0) / 1000;
    // Plugged in yet discharging: the adapter can't keep up (wrong wattage, weak USB-C charger).
    const draining = list.some((x) => x.discharging);
    let state = 'unknown';
    if (online === true) state = (charging || inW >= 1) ? 'charging' : draining ? 'draining' : (pct != null && pct >= 95) ? 'full' : 'idle';
    else if (online === false) state = 'battery';
    const w = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' W';
    const head = state === 'charging' ? 'Plugged in · charging' + (inW >= 1 ? ' at ' + w(inW) : '')
      : state === 'draining' ? 'Plugged in · battery still draining' + (outW >= 1 ? ' at ' + w(outW) : '')
      : state === 'full' ? 'Plugged in · fully charged'
        : state === 'idle' ? 'Plugged in · not charging'
          : state === 'battery' ? 'On battery' + (outW >= 1 ? ' · using ' + w(outW) : '')
            : 'Power state not reported';
    return { state, pct, inW, outW, head };
  }

  // Where each maker hides its charge limit, which is the usual reason for
  // "plugged in, not charging" at 55-80%.
  const LIMITS = [
    [/lenovo/i, 'Lenovo Vantage (Conservation mode, or Battery Charge Threshold on ThinkPads) or the BIOS'],
    [/asus/i, 'MyASUS (Battery Health Charging)'],
    [/dell|alienware/i, 'Dell Power Manager / Optimizer (Primarily AC use, or Custom) or the BIOS battery page'],
    [/hp|hewlett/i, 'the BIOS (Battery Care Function / Adaptive Battery Optimizer) or HP Smart Battery'],
    [/acer/i, 'Acer Care Center or Quick Access (Battery charge limit)'],
    [/msi/i, 'MSI Center (Battery Master)'],
    [/samsung/i, 'Samsung Settings (Protect battery)'],
    [/microsoft|surface/i, 'the Surface app or UEFI (Battery limit / Smart Charging)'],
    [/huawei|honor/i, 'PC Manager (Smart charging)'],
    [/apple/i, 'macOS Battery settings (Optimised charging)'],
  ];
  function maker(data) { const s = data && data.report && data.report.system; return s ? (s.manufacturer || '') : ''; }
  function limitPlace(data) { const m = maker(data); const hit = LIMITS.find(([re]) => re.test(m)); return hit ? hit[1] : 'the maker’s battery app or the BIOS'; }

  function chargerCard(data) {
    const L = live(data);
    const card = el('section', 'bat-side');
    card.appendChild(el('h3', 'bat-side__title', 'Charger check'));
    let status, cls, text;
    if (L.state === 'charging') { cls = 'good'; status = 'Charging normally'; text = L.inW >= 1 ? 'The adapter is putting ' + Math.round(L.inW) + ' W into the battery.' + (L.inW < 15 && L.pct != null && L.pct < 80 ? ' That’s slow for a laptop: check the adapter’s wattage and the cable, or try another charger.' : '') : 'Windows says the battery is charging.'; }
    else if (L.state === 'draining') { cls = 'warn'; status = 'Plugged in but draining'; text = 'The adapter isn’t supplying enough power for this laptop, so the battery is making up the difference' + (L.outW >= 1 ? ' (' + Math.round(L.outW) + ' W)' : '') + '. Check the adapter’s wattage against the original, then the cable and the DC jack or USB-C port.'; }
    else if (L.state === 'full') { cls = 'good'; status = 'Plugged in and full'; text = 'The battery is full, so it isn’t taking charge. Normal.'; }
    else if (L.state === 'idle') { cls = 'warn'; status = 'Plugged in, not charging'; text = (L.pct != null ? 'It’s holding at ' + L.pct + '%. ' : '') + 'Before blaming the charger, check for a charge limit, which stops charging at about 55-80% to protect the battery. On this laptop that’s in ' + limitPlace(data) + '. If no limit is set, try another adapter, then the DC jack or USB-C port.'; }
    else if (L.state === 'battery') { cls = 'warn'; status = 'Running on battery'; text = 'Plug the charger in and press Refresh: it should say “charging”. If it doesn’t, test another adapter, then the DC jack or USB-C port.'; }
    else { cls = ''; status = 'Not reported'; text = 'This laptop doesn’t report its charging state to Windows.'; }
    card.appendChild(el('div', 'bat-status' + (cls ? ' bat-status--' + cls : ''), status));
    card.appendChild(el('p', 'bat-side__text', text));
    return card;
  }

  // ---- swelling check (kept for this session, per battery) ----
  const swell = new Map();
  function swellKey(data) { const p = T().primary(data); return p ? [p.id, p.serial, p.designCapacity].join('|') : 'none'; }
  function swellState(data) { return swell.get(swellKey(data)) || ''; }
  function swellCard(data, onChange) {
    const card = el('section', 'bat-side');
    card.appendChild(el('h3', 'bat-side__title', 'Physical check'));
    card.appendChild(el('p', 'bat-side__text', 'Windows can’t detect swelling. Look along the base and the trackpad: a lifting panel, a raised trackpad or a gap at the seams are the signs.'));
    const row = el('div', 'bat-chips'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Swelling');
    const cur = swellState(data);
    const msg = el('p', 'bat-side__text bat-side__alert'); msg.setAttribute('role', 'status');
    const set = (v) => { swell.set(swellKey(data), v); update(); if (onChange) onChange(v); };
    const opts = [['none', 'No swelling'], ['swollen', 'Swollen or lifting']];
    const btns = opts.map(([v, label]) => { const b = el('button', 'bat-chip' + (v === 'swollen' ? ' bat-chip--bad' : ''), label); b.type = 'button'; b.addEventListener('click', () => set(swellState(data) === v ? '' : v)); row.appendChild(b); return [v, b]; });
    function update() {
      const s = swellState(data);
      btns.forEach(([v, b]) => b.setAttribute('aria-pressed', String(s === v)));
      msg.textContent = s === 'swollen' ? 'Swollen pack recorded. Replace it whatever the health reading says, and don’t leave it charging unattended.' : '';
      msg.hidden = s !== 'swollen';
    }
    card.append(row, msg); update(); void cur;
    return card;
  }

  // ---- what to tell the customer ----
  function customerText(data) {
    const G = T(); const b = G.primary(data);
    if (!b) return '';
    const g = G.band(G.wearOf(b)); const rt = runtime(data);
    const swollen = swellState(data) === 'swollen';
    const parts = [];
    if (swollen) parts.push('The battery has swollen, which is a safety risk, so it needs replacing now. Please don’t leave the laptop charging unattended until it’s done.');
    const now = rt && durSpoken(rt.now), fresh = rt && rt.fresh && durSpoken(rt.fresh);
    if (g.key === 'unknown') parts.push('Windows can’t measure how worn the battery is on this laptop, so we can’t give a health figure.' + (now ? ' On a full charge it’s estimated to last about ' + now + '.' : ''));
    else if (g.key === 'good' || g.key === 'fair') parts.push('Your battery is in good health: it still holds about ' + g.health + '% of the charge it held when new' + (now ? ', which is around ' + now + ' of use on a full charge' : '') + '.' + (swollen ? '' : ' There’s no need to replace it.'));
    else if (g.key === 'worn') parts.push('Your battery now holds about ' + g.health + '% of the charge it did when new' + (now && fresh ? ', so it lasts around ' + now + ' instead of ' + fresh : now ? ', so it lasts around ' + now + ' on a full charge' : '') + '.' + (swollen ? '' : ' It still works, but a replacement will bring back the full runtime.'));
    else parts.push('Your battery is heavily worn: it holds only about ' + g.health + '% of its original charge' + (now && fresh ? ', so it runs out after around ' + now + ' instead of ' + fresh : '') + '.' + (swollen ? '' : ' We recommend replacing it.'));
    return parts.join(' ');
  }
  function customerCard(data) {
    const card = el('section', 'bat-side');
    card.appendChild(el('h3', 'bat-side__title', 'What to tell the customer'));
    const say = el('p', 'bat-say', customerText(data));
    card.appendChild(say);
    const copy = el('button', 'btn btn--ghost btn--sm', 'Copy'); copy.type = 'button';
    copy.addEventListener('click', () => { if (window.tmCopy) window.tmCopy(say.textContent).then((ok) => { if (ok) { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); } }); });
    card.appendChild(copy);
    return { card, refresh: () => { say.textContent = customerText(data); } };
  }

  // ---- capacity history ----
  function history(data) {
    const h = data && data.report && data.report.history;
    const rows = h && Array.isArray(h.rows) ? h.rows.filter((r) => r && r.start && r.full > 0 && r.design > 0) : [];
    if (!rows.length) return null;
    // Only this pack: start after the last "battery changed" row.
    const changed = (h.changedAt || []).map((s) => Date.parse(s)).filter(isFinite).sort((a, b) => a - b);
    const lastChange = changed.length ? changed[changed.length - 1] : null;
    const mine = lastChange ? rows.filter((r) => Date.parse(r.start) > lastChange) : rows;
    // One point per month (the last row of each month).
    const byMonth = new Map();
    for (const r of mine) { const d = new Date(r.start); byMonth.set(d.getUTCFullYear() * 12 + d.getUTCMonth(), { t: Date.parse(r.start), full: r.full, design: r.design }); }
    const pts = Array.from(byMonth.values()).sort((a, b) => a.t - b.t);
    // Enough history means 60 days of real rows (not the gap between month-end points).
    const rowT = (r) => Date.parse(r.start);
    const spanMs = mine.length ? rowT(mine[mine.length - 1]) - rowT(mine[0]) : 0;
    if (pts.length < 3 || spanMs < 60 * 86400e3) return { pts: [], lastChange, since: mine.length ? rowT(mine[0]) : null };
    // Trend over the last 12 months.
    const recent = pts.filter((p) => p.t >= pts[pts.length - 1].t - 365 * 86400e3);
    const n = recent.length; const mx = recent.reduce((a, p) => a + p.t, 0) / n; const my = recent.reduce((a, p) => a + p.full, 0) / n;
    let sxy = 0, sxx = 0; recent.forEach((p) => { sxy += (p.t - mx) * (p.full - my); sxx += (p.t - mx) * (p.t - mx); });
    const slopePerMs = sxx ? sxy / sxx : 0;
    const design = pts[pts.length - 1].design;
    const last = pts[pts.length - 1];
    const target = design * 0.6;
    let reachAt = null;
    if (slopePerMs < 0 && last.full > target) { const ms = (target - last.full) / slopePerMs; if (ms > 0 && ms < 6 * 365 * 86400e3) reachAt = last.t + ms; }
    // An unsettled gauge swings: consecutive recent rows more than 8% apart.
    const tail = mine.slice(-12); let swing = false;
    for (let i = 1; i < tail.length; i++) if (Math.abs(tail[i].full - tail[i - 1].full) / tail[i].design > 0.08) swing = true;
    const lastRowT = rowT(mine[mine.length - 1]);
    const firstRecentRow = mine.find((r) => rowT(r) >= lastRowT - 365 * 86400e3) || mine[0];
    return { pts, design, slopeWhPerMonth: slopePerMs * 30.44 * 86400e3 / 1000, months: Math.max(1, Math.round((lastRowT - rowT(firstRecentRow)) / (30.44 * 86400e3))), reachAt, target, lastChange, swing, since: pts[0].t };
  }

  function historyCard(data) {
    const H = history(data);
    if (!H || (!H.pts.length && !H.lastChange && !H.since)) return null;
    const card = el('section', 'bat-hist');
    const title = H.pts.length ? 'Capacity since ' + monthYear(new Date(H.pts[0].t), true) : 'Capacity history';
    card.appendChild(el('h3', 'bat-side__title', title));
    if (H.pts.length) {
      const fig = el('div', 'bat-fig');
      const s = svg('svg', { role: 'img', 'aria-label': chartLabel(H) });
      fig.appendChild(s); card.appendChild(fig);
      const draw = () => drawChart(s, fig, H);
      try { new ResizeObserver(draw).observe(fig); } catch { /* old engines */ }
      setTimeout(draw, 0);
    }
    const notes = [];
    const span = H.months === 1 ? 'month' : H.months + ' months';
    if (H.pts.length && H.slopeWhPerMonth < -0.05) notes.push('Lost about ' + Math.abs(H.slopeWhPerMonth).toFixed(1) + ' Wh a month over the last ' + span + '.' + (H.reachAt ? ' At this rate it reaches 60% health (' + Math.round(H.target / 1000) + ' Wh) around ' + monthYear(new Date(H.reachAt), true) + '.' : ''));
    else if (H.pts.length) notes.push('Capacity has held steady over the last ' + span + '.');
    if (H.lastChange) notes.push('A new pack was fitted around ' + monthYear(new Date(H.lastChange), true) + (H.pts.length ? '; the chart starts from then.' : '. There isn’t enough history since then for a trend yet.'));
    else if (H.since && !H.pts.length) notes.push('Windows has only a short history for this pack, so there’s no trend yet.');
    if (H.swing) notes.push('The readings jump around, so the battery’s gauge may need calibrating: charge to 100%, run it down to about 5%, then charge to 100% without interruption, and check again.');
    notes.forEach((t) => card.appendChild(el('p', 'bat-side__text', t)));
    return card;
  }
  function chartLabel(H) {
    const a = H.pts[0], z = H.pts[H.pts.length - 1];
    return 'Full charge capacity went from ' + Math.round(a.full / 1000) + ' Wh in ' + monthYear(new Date(a.t)) + ' to ' + Math.round(z.full / 1000) + ' Wh in ' + monthYear(new Date(z.t)) + (H.reachAt ? '; at this rate it reaches 60% health around ' + monthYear(new Date(H.reachAt)) : '') + '.';
  }
  function drawChart(s, fig, H) {
    const W = fig.clientWidth, Hh = fig.clientHeight; if (!W || !Hh) return;
    while (s.firstChild) s.removeChild(s.firstChild);
    s.setAttribute('viewBox', '0 0 ' + W + ' ' + Hh);
    const cs = getComputedStyle(fig);
    const col = (v, f) => (cs.getPropertyValue(v).trim() || f);
    const ink = col('--text', '#f3f3f4'), dim = col('--text-dim', '#c5cbd3'), grid = col('--border', '#2a4a7d');
    const g = (() => { const p = document.createElement('span'); p.className = 'bat-ink-warn'; fig.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; })();
    const bad = (() => { const p = document.createElement('span'); p.className = 'bat-ink-bad'; fig.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; })();
    const L = 44, R = 14, T0 = 12, B = 24;
    const t0 = H.pts[0].t; const tEnd = Math.max(H.pts[H.pts.length - 1].t, H.reachAt || 0);
    const vals = H.pts.map((p) => p.full).concat([H.target]);
    const lo = Math.min.apply(null, vals) * 0.94, hi = Math.max.apply(null, vals) * 1.04;
    const x = (t) => L + (W - L - R) * (tEnd === t0 ? 0 : (t - t0) / (tEnd - t0));
    const y = (v) => T0 + (Hh - T0 - B) * (1 - (v - lo) / (hi - lo));
    const step = niceStep((hi - lo) / 1000 / 5);
    for (let wv = Math.ceil(lo / 1000 / step) * step; wv * 1000 <= hi; wv += step) {
      s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(wv * 1000), y2: y(wv * 1000), stroke: grid, 'stroke-width': 1 }));
      const t = svg('text', { x: L - 6, y: y(wv * 1000) + 4, 'text-anchor': 'end', 'font-size': 11, fill: dim }); t.textContent = wv + ' Wh'; s.appendChild(t);
    }
    const lab = (t, anchor) => { const n = svg('text', { x: x(t), y: Hh - 6, 'text-anchor': anchor, 'font-size': 11, fill: dim }); n.textContent = monthYear(new Date(t)); s.appendChild(n); };
    lab(t0, 'start'); lab(tEnd, 'end');
    s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(H.target), y2: y(H.target), stroke: bad, 'stroke-dasharray': '3 4', 'stroke-width': 1.2 }));
    const tl = svg('text', { x: L + 6, y: y(H.target) - 5, 'font-size': 11, fill: bad }); tl.textContent = '60% health'; s.appendChild(tl);
    s.appendChild(svg('polyline', { points: H.pts.map((p) => x(p.t) + ',' + y(p.full)).join(' '), fill: 'none', stroke: g, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const z = H.pts[H.pts.length - 1];
    if (H.reachAt) s.appendChild(svg('line', { x1: x(z.t), y1: y(z.full), x2: x(H.reachAt), y2: y(H.target), stroke: g, 'stroke-width': 2, 'stroke-dasharray': '2 5' }));
    s.appendChild(svg('circle', { cx: x(z.t), cy: y(z.full), r: 4, fill: g }));
    const nl = svg('text', { x: Math.min(x(z.t) + 6, W - R - 70), y: y(z.full) - 8, 'font-size': 11.5, 'font-weight': 700, fill: ink, 'paint-order': 'stroke', stroke: col('--bg-elev', '#15294a'), 'stroke-width': 4 }); nl.textContent = (z.full / 1000).toFixed(0) + ' Wh now'; s.appendChild(nl);
  }
  function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 0.1)))); const m = raw / p; return (m <= 1.5 ? 1 : m <= 3 ? 2 : m <= 7 ? 5 : 10) * p; }

  window.TMBatteryDetail = { laptopName, makerName, chemName, dur, durSpoken, runtime, live, chargerCard, swellCard, swellState, customerText, customerCard, historyCard, history, limitPlace };
})();
