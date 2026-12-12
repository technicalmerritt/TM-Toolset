'use strict';

// PC Builder tab: build a PC from live Target stock with the customer at the
// counter. Data: window.pcb (main process, Target XML). Logic: TMPcbEngine.
// All UI is built with DOM calls and textContent (Target titles are external data).
(function () {
  const D = () => window.TMPcbData; const E = () => window.TMPcbEngine;
  const SLOT_META = {
    cpu: { name: 'Processor', icon: 'chip' }, mb: { name: 'Motherboard', icon: 'board' }, mem: { name: 'Memory', icon: 'memory' },
    ssd: { name: 'Storage', icon: 'drive' }, gpu: { name: 'Graphics', icon: 'gpu' }, psu: { name: 'Power supply', icon: 'zap' },
    case: { name: 'Case', icon: 'tower' }, cool: { name: 'CPU cooler', icon: 'fan' }, os: { name: 'Windows', icon: 'monitor' },
  };
  const FIT_ICON = { ok: 'checkCircle', check: 'alert', no: 'xCircle' };
  const FIT_WORD = { ok: 'Fits', check: 'Check', no: "Won't fit" };
  const LSKEY = 'tmPcbBuild';
  const PAGE = 40;

  const st = {
    settings: null, cat: {}, loading: {}, errors: {}, ts: 0, stale: false,
    sel: {}, cur: 'cpu', showAll: false, inStock: true, q: '', limit: PAGE,
    tgt: { tier: 'mid', games: [], uses: ['office'], res: '1080', set: 'medium', fps: 60, upg: true },
    view: 'tech', msg: '', busy: false, opened: false, showSettings: false, ready: false, pending: {},
  };
  const els = {};

  // ---------- small helpers ----------
  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function ico(name, cls) { return window.TMIcon ? window.TMIcon(name, cls) : el('span'); }
  function btn(cls, text, icon, onClick) { const b = el('button', cls); b.type = 'button'; if (icon && window.TMIcon) b.appendChild(window.TMIcon.label(icon, text, 'tm-ico--sm')); else b.textContent = text; if (onClick) b.addEventListener('click', onClick); return b; }
  function toast(m) { const t = $('#toast'); if (!t) return; t.textContent = m; t.className = 'toast toast--show'; clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 3200); }
  function gbp(n) { return '£' + (Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const RES = { '1080': '1080p', '1440': '1440p', '2160': '4K' }; const SETN = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };

  function save() {
    if (!st.ready) return;   // never overwrite the remembered build before the catalogue has loaded
    try { const codes = Object.assign({}, st.pending); for (const k of E().SLOTS) if (st.sel[k]) codes[k] = st.sel[k].code; localStorage.setItem(LSKEY, JSON.stringify({ tgt: st.tgt, codes, view: st.view })); } catch (e) { /* ignore */ }
  }
  function restore() {
    try { const j = JSON.parse(localStorage.getItem(LSKEY) || 'null'); if (j && j.tgt) Object.assign(st.tgt, j.tgt); if (j && j.view) st.view = j.view === 'customer' ? 'customer' : 'tech'; return (j && j.codes) || {}; } catch (e) { return {}; }
  }
  function findCode(slot, code) {
    if (!code) return null; const v = E().VIRTUAL[slot]; if (v && v.code === code) return v;
    return (st.cat[slot] || []).find((p) => p.code === code) || null;
  }

  // ---------- product photos: fetched in main, white background removed here ----------
  const imgCache = new Map(); const imgQueue = []; let imgActive = 0;
  function cutBackground(dataUrl) {
    return new Promise((resolve) => {
      const im = new Image();
      im.onload = () => {
        try {
          const w = im.naturalWidth, h = im.naturalHeight; if (!w || !h || w * h > 1200 * 1200) { resolve(dataUrl); return; }
          const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
          const d = x.getImageData(0, 0, w, h); const px = d.data; const n = w * h;
          const near = new Uint8Array(n); const minc = new Uint8Array(n);
          for (let i = 0; i < n; i++) { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2]; const mn = Math.min(r, g, b), mx = Math.max(r, g, b); minc[i] = mn; near[i] = (mn >= 232 && mx - mn <= 20) ? 1 : 0; }
          // Flood the near-white background in from the edges; white inside the product stays.
          const bg = new Uint8Array(n); const stack = [];
          const push = (i) => { if (near[i] && !bg[i]) { bg[i] = 1; stack.push(i); } };
          for (let i = 0; i < w; i++) { push(i); push((h - 1) * w + i); } for (let j = 0; j < h; j++) { push(j * w); push(j * w + w - 1); }
          while (stack.length) { const i = stack.pop(); const xx = i % w, yy = (i / w) | 0; if (xx > 0) push(i - 1); if (xx < w - 1) push(i + 1); if (yy > 0) push(i - w); if (yy < h - 1) push(i + w); }
          let removed = 0;
          for (let i = 0; i < n; i++) {
            if (bg[i]) { px[i * 4 + 3] = 0; removed++; continue; }
            const xx = i % w, yy = (i / w) | 0;
            let edge = false; for (let dy = -2; dy <= 2 && !edge; dy++) for (let dx = -2; dx <= 2; dx++) { const X = xx + dx, Y = yy + dy; if (X >= 0 && Y >= 0 && X < w && Y < h && bg[Y * w + X]) { edge = true; break; } }
            if (edge) { const a = Math.max(0.15, Math.min(1, (250 - minc[i]) / 45)); if (a < 1) { for (let k = 0; k < 3; k++) px[i * 4 + k] = Math.max(0, Math.min(255, (px[i * 4 + k] - 255 * (1 - a)) / a)); px[i * 4 + 3] = Math.round(a * 255); } }
          }
          if (removed < n * 0.04) { resolve(dataUrl); return; }   // not on a white backdrop: leave it alone
          x.putImageData(d, 0, 0); resolve(c.toDataURL('image/png'));
        } catch (e) { resolve(dataUrl); }
      };
      im.onerror = () => resolve(null);
      im.src = dataUrl;
    });
  }
  function pumpImages() {
    while (imgActive < 4 && imgQueue.length) {
      const p = imgQueue.shift(); imgActive++;
      window.pcb.image({ url: p.image || p.thumb || p.imageLarge }).then(async (r) => {
        const src = r && r.ok ? await cutBackground(r.data) : null;
        imgCache.set(p.code, src || 'fail');
        document.querySelectorAll('img[data-pcb-img="' + CSS.escape(p.code) + '"]').forEach((im) => { if (src) showImg(im, src); });
      }).catch(() => imgCache.set(p.code, 'fail')).finally(() => { imgActive--; pumpImages(); });
    }
  }
  // Show a loaded photo and drop the placeholder icon that stood in for it.
  function showImg(im, src) {
    im.onload = () => { im.hidden = false; const ph = im.parentElement && im.parentElement.querySelector('.pcb-ph-ico'); if (ph) ph.remove(); };
    im.src = src;
  }
  function photo(p, cls, slot) {
    if (!p || p.virtual || !(p.image || p.thumb || p.imageLarge)) { const ph = el('span', cls + ' pcb-ph'); ph.appendChild(ico(SLOT_META[slot].icon)); return ph; }
    const im = el('img', cls); im.alt = ''; im.setAttribute('data-pcb-img', p.code); im.decoding = 'async';
    const c = imgCache.get(p.code);
    if (c && c !== 'fail' && c !== 'pending') im.src = c; else { im.hidden = true; if (!c) { imgCache.set(p.code, 'pending'); imgQueue.push(p); pumpImages(); } }
    const wrap = el('span', cls + '-wrap'); wrap.appendChild(im); if (im.hidden) { const ph = ico(SLOT_META[slot].icon, 'pcb-ph-ico'); wrap.appendChild(ph); }
    im.alt = p.title ? 'Photo: ' + p.title.slice(0, 80) : '';
    return wrap;
  }

  // ---------- data ----------
  async function loadSettings() {
    try { const r = await window.pcb.getSettings(); if (r && r.ok) st.settings = r.data; } catch (e) { /* ignore */ }
    if (!st.settings) st.settings = { markupPct: 15, buildFee: 83.33, includeVat: true, delivery: {}, hasKeys: false };
  }
  async function loadCatalog(force) {
    const slots = E().SLOTS; st.errors = {};
    const codes = restore();
    await Promise.all(slots.map(async (slot) => {
      st.loading[slot] = true; drawStatus();
      try {
        const r = await window.pcb.catalog({ slot, force: !!force });
        if (r && r.ok) { st.cat[slot] = E().enrich(slot, r.data.items, D()); st.ts = Math.max(st.ts, r.data.ts || 0); st.stale = st.stale || !!r.data.stale; }
        else { st.errors[slot] = (r && r.error) || 'Could not load.'; st.cat[slot] = st.cat[slot] || []; }
      } catch (e) { st.errors[slot] = 'Could not load.'; st.cat[slot] = st.cat[slot] || []; }
      st.loading[slot] = false; drawStatus();
    }));
    // Re-attach the saved build to fresh catalogue items. A part type that failed
    // to load keeps its saved part code (st.pending) so a retry can restore it.
    for (const k of slots) {
      const want = codes[k] || (st.sel[k] && st.sel[k].code) || st.pending[k];
      if (st.errors[k]) { if (want) st.pending[k] = want; delete st.sel[k]; continue; }
      delete st.pending[k];
      const p = findCode(k, want); if (p) st.sel[k] = p; else delete st.sel[k];
    }
    if (st.sel.os === undefined && !st.errors.os && !st.pending.os) defaultWindows();
    st.ready = true;
    render();
  }
  function defaultWindows() {
    const wins = (st.cat.os || []).filter((o) => o.s.windows && o.stock > 0 && o.price > 0).sort((a, b) => a.price - b.price);
    st.sel.os = wins.find((o) => o.s.edition === 'Home') || wins[0] || undefined;
  }

  // ---------- rendering ----------
  function drawStatus() {
    if (!els.status) return;
    const slots = E().SLOTS; const done = slots.filter((s) => st.cat[s] && !st.loading[s]).length;
    const loading = slots.some((s) => st.loading[s]);
    els.status.hidden = !loading; els.status.textContent = loading ? 'Loading Target stock… ' + done + ' of ' + slots.length + ' part types' : '';
  }

  function render() {
    if (!els.root) return;
    // Keep keyboard focus on the same control across the redraw.
    const ae = document.activeElement;
    const fk = ae && els.root.contains(ae) ? (ae.id ? '#' + ae.id : ae.getAttribute('data-fk') ? '[data-fk="' + CSS.escape(ae.getAttribute('data-fk')) + '"]' : null) : null;
    // Photos queued for rows that are about to disappear go back to "not loaded".
    imgQueue.splice(0).forEach((p) => { if (imgCache.get(p.code) === 'pending') imgCache.delete(p.code); });
    els.root.textContent = '';
    try { renderBody(); } finally {
      if (fk) { const t = els.root.querySelector(fk); if (t && document.activeElement !== t) t.focus({ preventScroll: true }); }
    }
  }
  function renderBody() {
    els.panel.setAttribute('data-view', st.view);
    syncViewButtons();
    if (st.settings && !st.settings.hasKeys) {
      if (st.showSettings && st.view === 'tech') els.root.appendChild(settingsPanel());
      els.root.appendChild(noKeysCard()); return;
    }
    const errs = Object.entries(st.errors);
    if (errs.length) {
      const allFailed = E().SLOTS.every((s) => st.errors[s]);
      const box = el('div', 'pcb-error');
      box.appendChild(ico('alert'));
      box.appendChild(el('span', null, allFailed ? (errs[0][1] + (/maintenance/i.test(errs[0][1]) ? '' : ' Check your Target keys in Settings → Supplier accounts, or try again.')) : ('Some part types didn’t load (' + errs.map(([k]) => SLOT_META[k].name).join(', ') + '). ' + errs[0][1])));
      box.appendChild(btn('btn btn--sm', 'Try again', 'refresh', () => loadCatalog(true)));
      els.root.appendChild(box);
      if (allFailed) return;
    }
    if (st.showSettings && st.view === 'tech') els.root.appendChild(settingsPanel());
    els.root.appendChild(targetPanel());
    const grid = el('div', 'pcb-grid');
    grid.appendChild(slotsPanel()); grid.appendChild(pickerPanel()); grid.appendChild(sidePanel());
    els.root.appendChild(grid);
    save();
  }

  const keyDraft = { account: '', security: '' };
  function noKeysCard() {
    const c = el('div', 'pcb-card pcb-empty');
    c.appendChild(el('h2', null, 'Add your Target keys to start'));
    c.appendChild(el('p', 'muted', 'The PC Builder uses your Target Components trade account for live stock, trade prices and product photos. Enter your account code and XML security code here. They are saved on this USB stick and you can change them later in Settings → Supplier accounts.'));
    const g = el('div', 'pcb-setgrid pcb-keys');
    const field = (id, label, type, ph) => { const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = id; const i = el('input'); i.id = id; i.type = type; i.placeholder = ph; i.autocomplete = 'off'; i.spellcheck = false; f.append(l, i); g.appendChild(f); return i; };
    const acc = field('pcbKeyAccount', 'Account code', 'text', 'e.g. ABC00123');
    const sec = field('pcbKeySecurity', 'XML security code', 'password', 'From Target’s XML e-mail');
    // Keep what was typed if the screen redraws (Settings button, view switch).
    // Held only until the keys are saved; never written anywhere.
    acc.value = keyDraft.account; sec.value = keyDraft.security;
    acc.addEventListener('input', () => { keyDraft.account = acc.value; });
    sec.addEventListener('input', () => { keyDraft.security = sec.value; });
    c.appendChild(g);
    const msg = el('p', 'pcb-keys__msg', ''); msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite');
    const row = el('div', 'pcb-row');
    const go = btn('btn btn--primary', 'Save and load parts', null, async () => {
      const a = acc.value.trim(), k = sec.value.trim();
      if (!a || !k) { msg.textContent = 'Enter both the account code and the XML security code.'; (a ? sec : acc).focus(); return; }
      if (!window.target || !window.target.save) { msg.textContent = 'Keys can’t be saved in this build.'; return; }
      go.disabled = true; msg.textContent = 'Saving…';
      try {
        const r = await window.target.save({ account: a, security: k });
        if (!(r && r.hasKeys)) { msg.textContent = 'Those keys weren’t saved. Check them and try again.'; go.disabled = false; return; }
        keyDraft.account = ''; keyDraft.security = '';
        try { document.dispatchEvent(new CustomEvent('tm:supplier-keys', { detail: { kind: 'target', from: 'pcbuilder' } })); } catch (e) { /* ignore */ }
        toast('Target keys saved. Loading parts…');
        await loadSettings(); render(); if (st.settings.hasKeys) loadCatalog(true);
      } catch (e) { msg.textContent = 'Could not save the keys.'; go.disabled = false; }
    });
    [acc, sec].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } }));
    row.appendChild(go);
    row.appendChild(btn('btn btn--ghost', 'Open Settings', null, () => { if (window.tmOpenSupplierAccounts) window.tmOpenSupplierAccounts('#acctTgtAccount'); }));
    c.appendChild(row); c.appendChild(msg);
    c.appendChild(el('p', 'muted pcb-hint', 'No XML security code yet? Ask your Target account manager to switch on XML Services for your account.'));
    return c;
  }

  // What's it for?
  function targetPanel() {
    const D_ = D(); const T = st.tgt;
    const sec = el('section', 'pcb-card pcb-target'); sec.setAttribute('aria-label', "What it's for");
    sec.appendChild(el('h3', 'pcb-sub', "What’s it for?"));
    const row1 = el('div', 'pcb-row');
    const seg = el('div', 'seg pcb-tier'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Build level');
    for (const [k, t] of Object.entries(D_.TIERS)) { const b = el('button', null, t.name); b.type = 'button'; b.setAttribute('data-fk', 'tier-' + k); b.setAttribute('aria-pressed', String(T.tier === k)); b.addEventListener('click', () => { T.tier = k; if (!T.upgSet) T.upg = k !== 'budget'; st.msg = ''; render(); }); seg.appendChild(b); }
    row1.appendChild(seg); row1.appendChild(el('span', 'muted pcb-why', D_.TIERS[T.tier].why));
    const upg = el('button', 'pcb-pick' + (T.upg ? ' pcb-pick--on' : ''), 'Room to upgrade later'); upg.type = 'button'; upg.setAttribute('data-fk', 'upg'); upg.setAttribute('aria-pressed', String(T.upg)); upg.addEventListener('click', () => { T.upg = !T.upg; T.upgSet = true; st.msg = ''; render(); });
    row1.appendChild(upg); sec.appendChild(row1);
    const chips = (label, entries, arr, key) => {
      const r = el('div', 'pcb-row'); r.appendChild(el('span', 'pcb-lbl', label)); const w = el('div', 'pcb-picks');
      for (const [k, name] of entries) { const on = arr.includes(k); const b = el('button', 'pcb-pick' + (on ? ' pcb-pick--on' : ''), name); b.type = 'button'; b.setAttribute('data-fk', key + '-' + k); b.setAttribute('aria-pressed', String(on)); b.addEventListener('click', () => { T[key] = on ? T[key].filter((x) => x !== k) : T[key].concat(k); st.msg = ''; render(); }); w.appendChild(b); }
      r.appendChild(w); return r;
    };
    sec.appendChild(chips('Games', D_.GAME_ORDER.map((k) => [k, D_.GAMES[k].name]), T.games, 'games'));
    sec.appendChild(chips('Also used for', Object.entries(D_.USES).map(([k, u]) => [k, u.name]), T.uses, 'uses'));
    const g = el('div', 'pcb-tgrid');
    const sels = el('div', 'pcb-sels');
    const sel = (id, label, opts, val, key, num) => { const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = id; const s = el('select'); s.id = id; for (const [k, v] of opts) { const o = el('option', null, v); o.value = k; if (String(k) === String(val)) o.selected = true; s.appendChild(o); } s.addEventListener('change', () => { T[key] = num ? +s.value : s.value; st.msg = ''; render(); }); f.append(l, s); return f; };
    sels.appendChild(sel('pcbRes', 'Resolution', Object.entries(RES), T.res, 'res'));
    sels.appendChild(sel('pcbSet', 'Graphics', Object.entries(SETN), T.set, 'set'));
    sels.appendChild(sel('pcbFps', 'Aim for', [[30, '30 fps · playable'], [45, '45 fps'], [60, '60 fps · smooth'], [120, '120 fps · competitive'], [144, '144 fps'], [165, '165 fps'], [240, '240 fps']], T.fps, 'fps', true));
    g.appendChild(sels);
    const res = el('div', 'pcb-fpslist');
    if (!T.games.length) res.appendChild(el('div', 'muted', 'No games picked: the build is sized for the uses above.'));
    else for (const k of T.games) {
      const e = (st.sel.cpu) ? E().estFps(st.sel.cpu, st.sel.gpu, k, T, D_) : { fps: 0 };
      const c = !st.sel.cpu ? 'none' : e.fps >= T.fps ? 'ok' : e.fps >= T.fps * 0.75 ? 'short' : 'bad';
      const r = el('div', 'pcb-fps'); r.appendChild(el('span', null, D_.GAMES[k].name));
      const v = el('span', 'pcb-fps__v pcb-fps--' + c, st.sel.cpu ? (e.fps ? String(e.fps) : '—') : '—'); v.appendChild(el('small', null, ' fps'));
      if (st.sel.cpu && e.fps) v.appendChild(el('span', 'tm-sr-only', c === 'ok' ? ', meets the ' + T.fps + ' fps aim' : ', below the ' + T.fps + ' fps aim'));
      const bar = el('span', 'pcb-bar'); const i = el('i', 'pcb-bar--' + c); i.style.width = Math.min(100, Math.round((e.fps || 0) / Math.max(T.fps, 1) * 100)) + '%'; bar.appendChild(i);
      r.append(v, bar); if (e.vramShort) r.title = 'Not enough video memory for these settings'; res.appendChild(r);
    }
    g.appendChild(res);
    const go = btn('btn btn--primary pcb-go', st.busy ? 'Picking…' : 'Pick a build for this', null, pickBuild); go.disabled = st.busy || E().SLOTS.some((s) => st.loading[s]);
    // The build's total sits right beside the button, so it's visible without scrolling.
    const wrap = el('div', 'pcb-gowrap'); wrap.appendChild(go);
    const pr = E().price(st.sel, st.settings);
    if (st.sel.cpu) {
      const tp = el('div', 'pcb-goprice');
      tp.appendChild(el('b', null, gbp(pr.total)));
      tp.appendChild(el('small', null, (st.msg ? 'This build' : 'Current build') + (pr.incVat ? ', inc VAT' : ', ex VAT')));
      tp.appendChild(el('small', 'tradeonly', 'Trade ' + gbp(pr.trade) + ' · margin ' + gbp(pr.margin)));
      wrap.appendChild(tp);
    }
    g.appendChild(wrap); sec.appendChild(g);
    const m = el('div', 'pcb-msg', st.msg ? st.msg + (st.msgOk ? ' Every part can still be changed.' : '') : ''); m.setAttribute('role', 'status'); m.hidden = !st.msg; sec.appendChild(m);
    sec.appendChild(el('p', 'pcb-note', 'Frame rates are estimates from published benchmarks, shown as "about". Real results vary with the game version, drivers and background apps.'));
    return sec;
  }

  async function pickBuild() {
    const manual = Object.keys(st.manual || {}).filter((k) => st.sel[k] && st.manual[k]);
    if (manual.length && window.tmConfirm) {
      const names = manual.map((k) => SLOT_META[k].name.toLowerCase());
      const ok = await window.tmConfirm('Picking again replaces the parts you chose by hand (' + names.join(', ') + '). Pick a new build anyway?');
      if (!ok) return;
    }
    st.manual = {};
    st.busy = true; render();
    setTimeout(() => {
      const T = st.tgt; const D_ = D();
      // Keep whatever Windows choice the tech made (Home, Pro or none).
      const r = E().autoBuild(st.cat, T, D_, st.sel.os ? { os: st.sel.os } : null);
      st.busy = false;
      if (!r.ok) { st.msg = r.msg; st.msgOk = false; render(); return; }
      st.msgOk = true;
      for (const k of E().SLOTS) if (r.sel[k] !== undefined) st.sel[k] = r.sel[k];
      if (!st.sel.os) defaultWindows();
      const names = T.games.map((k) => D_.GAMES[k].name); const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : (names[0] || '');
      const settings = RES[T.res] + ' ' + SETN[T.set]; const tier = D_.TIERS[T.tier];
      if (!r.hits && r.w && r.w.fps >= T.fps) st.msg = 'This reaches ' + T.fps + ' fps in ' + D_.GAMES[r.w.game].name + ' at ' + settings + ', but not with the headroom a ' + tier.name.toLowerCase() + ' build aims for.';
      else if (!r.hits && r.w) st.msg = 'Nothing in stock reaches ' + T.fps + ' fps in ' + D_.GAMES[r.w.game].name + ' at ' + settings + ', so this is the fastest compatible build. Try lower settings or resolution.';
      else if (r.sel.gpu && r.sel.gpu.virtual && names.length) st.msg = 'Built-in graphics are enough for ' + list + ' at ' + settings + ', so no graphics card is needed.';
      else st.msg = tier.name + ' build picked' + (names.length ? ' for ' + list + ' at ' + settings : '') + (T.upg ? ', with room to upgrade (upgradability ' + r.up + ' of 5)' : '') + '.';
      st.cur = 'gpu'; st.limit = PAGE; render();
    }, 10);
  }

  // Build list
  function slotsPanel() {
    const sec = el('section', 'pcb-card'); sec.setAttribute('aria-label', 'Build');
    sec.appendChild(el('h3', 'pcb-sub', 'Build'));
    const list = el('div', 'pcb-slots');
    for (const k of E().SLOTS) {
      const p = st.sel[k]; const f = p ? E().fit(k, p, st.sel) : null;
      const b = el('button', 'pcb-slot'); b.type = 'button'; b.setAttribute('data-fk', 'slot-' + k); b.setAttribute('aria-current', String(st.cur === k));
      b.appendChild(photo(p, 'pcb-slot__img', k));
      const mid = el('span', 'pcb-slot__mid');
      const nm = el('span', 'pcb-slot__name', SLOT_META[k].name); if (E().REQUIRED[k] && !p) nm.appendChild(el('span', 'pcb-req', 'required'));
      mid.appendChild(nm); mid.appendChild(el('span', 'pcb-slot__pick' + (p ? '' : ' pcb-slot__pick--empty'), p ? p.title : (st.loading[k] ? 'Loading…' : 'Not chosen')));
      b.appendChild(mid);
      const s = el('span', 'pcb-slot__st pcb-fit--' + (f ? f[0] : 'none')); if (f) { s.appendChild(ico(FIT_ICON[f[0]])); s.title = FIT_WORD[f[0]] + (f[1] ? ': ' + f[1] : ''); s.appendChild(el('span', 'tm-sr-only', FIT_WORD[f[0]] + (f[1] ? ': ' + f[1] : ''))); }
      b.appendChild(s);
      b.addEventListener('click', () => { st.cur = k; st.q = ''; st.limit = PAGE; render(); });
      list.appendChild(b);
    }
    sec.appendChild(list);
    return sec;
  }

  // Part picker for the chosen slot
  function pickerPanel() {
    const k = st.cur; const sec = el('section', 'pcb-card pcb-picker'); sec.setAttribute('aria-label', 'Choose a part');
    const head = el('div', 'pcb-pkhead'); head.appendChild(el('h2', null, SLOT_META[k].name));
    const q = el('input', 'pcb-search'); q.type = 'search'; q.id = 'pcbSearch'; q.placeholder = st.view === 'customer' ? 'Search parts' : 'Search Target stock'; q.value = st.q; q.setAttribute('aria-label', 'Search ' + SLOT_META[k].name);
    let tmr; q.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { st.q = q.value; st.limit = PAGE; const pos = q.selectionStart; render(); const nq = $('#pcbSearch'); if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) { /* ignore */ } } }, 200); });
    head.appendChild(q);
    const stock = el('label', 'pcb-chk'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = st.inStock; cb.addEventListener('change', () => { st.inStock = cb.checked; render(); }); stock.append(cb, document.createTextNode(' In stock only'));
    head.appendChild(stock); sec.appendChild(head);

    const virtual = E().VIRTUAL[k];
    let items = (st.cat[k] || []).slice();
    if (st.inStock) items = items.filter((p) => p.stock > 0 || (st.sel[k] && st.sel[k].code === p.code));
    const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) items = items.filter((p) => { const t = (p.title + ' ' + p.code + ' ' + (p.mpn || '')).toLowerCase(); return words.every((w) => t.includes(w)); });
    const scored = items.map((p) => ({ p, f: E().fit(k, p, st.sel) }));
    const hiddenNo = scored.filter((x) => x.f[0] === 'no' && !(st.sel[k] && st.sel[k].code === x.p.code)).length;
    let shown = st.showAll ? scored : scored.filter((x) => x.f[0] !== 'no' || (st.sel[k] && st.sel[k].code === x.p.code));
    const rank = { ok: 0, check: 1, no: 2 };
    const isSel = (x) => !!(st.sel[k] && st.sel[k].code === x.p.code);
    shown.sort((a, b) => (isSel(b) - isSel(a)) || (rank[a.f[0]] - rank[b.f[0]]) || ((a.p.price || 0) - (b.p.price || 0)));
    if (hiddenNo || st.showAll) {
      const fl = el('div', 'pcb-filters'); fl.appendChild(el('span', null, st.showAll ? 'Showing every part.' : 'Showing parts that fit what’s chosen (' + hiddenNo + ' hidden).'));
      const lab = el('label', 'pcb-chk'); const c2 = el('input'); c2.type = 'checkbox'; c2.checked = st.showAll; c2.addEventListener('change', () => { st.showAll = c2.checked; render(); }); lab.append(c2, document.createTextNode(" Show parts that won't fit")); fl.appendChild(lab);
      sec.appendChild(fl);
    }
    const list = el('div', 'pcb-list');
    // The part in the build always comes first; the "none / built-in / boxed" option next.
    const rows = shown.slice(0, st.limit).map((x) => ({ p: x.p, f: x.f }));
    if (virtual && !words.length) {
      const vf = E().fit(k, virtual, st.sel); const vChosen = !!(st.sel[k] && st.sel[k].code === virtual.code);
      if (vf[0] !== 'no' || st.showAll || vChosen) rows.splice(vChosen ? 0 : (rows[0] && st.sel[k] && rows[0].p.code === st.sel[k].code ? 1 : 0), 0, { p: virtual, f: vf });
    }
    if (st.loading[k] && !shown.length) list.appendChild(el('div', 'muted pcb-pad', 'Loading Target stock…'));
    else if (!shown.length && !virtual) list.appendChild(el('div', 'muted pcb-pad', words.length ? 'Nothing matches that search.' : 'Nothing in stock for this part type right now.'));
    for (const x of rows) list.appendChild(prodRow(k, x.p, x.f));
    sec.appendChild(list);
    if (shown.length > st.limit) sec.appendChild(btn('btn btn--ghost pcb-more', 'Show ' + Math.min(PAGE, shown.length - st.limit) + ' more of ' + (shown.length - st.limit), null, () => { st.limit += PAGE; render(); }));
    return sec;
  }
  function prodRow(k, p, f) {
    const chosen = st.sel[k] && st.sel[k].code === p.code;
    const r = el('div', 'pcb-prod' + (f[0] === 'no' && !chosen ? ' pcb-prod--off' : '') + (chosen ? ' pcb-prod--on' : ''));

    r.appendChild(photo(p, 'pcb-prod__img', k));
    const t = el('div', 'pcb-prod__t'); if (chosen) t.appendChild(el('div', 'pcb-chosen-lbl', 'In this build')); t.appendChild(el('div', 'pcb-prod__title', p.title));
    if (!p.virtual) t.appendChild(el('div', 'pcb-prod__code', p.code + ' · ' + (p.stock > 0 ? p.stock + ' in stock' : 'out of stock')));
    r.appendChild(t);
    const pr = el('div', 'pcb-prod__price');
    if (p.virtual) pr.appendChild(el('b', null, '—'));
    else { pr.appendChild(el('b', null, gbp(E().sellPrice(p, st.settings)))); pr.appendChild(el('span', 'tradeonly pcb-trade', 'trade ' + gbp(p.price))); }
    r.appendChild(pr);
    const noFit = f[0] === 'no' && !chosen;
    const b = el('button', 'btn btn--sm' + (chosen ? ' pcb-chosen-btn' : noFit ? '' : ' btn--primary'), chosen ? '✓ In this build' : noFit ? "Won't fit" : 'Choose'); b.type = 'button';
    b.setAttribute('data-fk', 'choose-' + k + '-' + p.code);
    const shortName = String(p.title || '').slice(0, 70);
    b.setAttribute('aria-label', (chosen ? 'Chosen: ' : noFit ? "Won't fit: " : 'Choose ') + shortName + (p.virtual ? '' : ', ' + gbp(E().sellPrice(p, st.settings))));
    if (chosen || noFit) b.setAttribute('aria-disabled', 'true');
    if (noFit) b.title = f[1] || "Won't fit with the parts already chosen";
    b.addEventListener('click', () => {
      if (chosen || noFit) return;
      // A board that takes a different DDR type makes the chosen memory unusable: clear it and say so.
      if (k === 'mb' && st.sel.mem && p.s && p.s.ddr && st.sel.mem.s.ddr && st.sel.mem.s.ddr !== p.s.ddr) { delete st.sel.mem; toast('Memory removed: this board takes ' + p.s.ddr + '. Choose ' + p.s.ddr + ' memory.'); }
      st.sel[k] = p; st.msg = ''; st.manual = st.manual || {}; st.manual[k] = true; render();
    });
    r.appendChild(b);
    const why = el('div', 'pcb-why2 pcb-fit--' + f[0]); why.appendChild(ico(FIT_ICON[f[0]], 'tm-ico--sm')); why.appendChild(document.createTextNode(' ' + FIT_WORD[f[0]] + (f[1] ? ' · ' + f[1] : '')));
    if (k === 'gpu' && st.tgt.games.length && st.sel.cpu && f[0] !== 'no') { const w = E().worst(st.sel.cpu, p, st.tgt, D()); if (w) { const g = D().GAMES[w.game].name; const s = el('span', 'pcb-fpschip pcb-fit--' + (!w.fps ? 'none' : w.fps >= st.tgt.fps ? 'ok' : w.fps >= st.tgt.fps * 0.75 ? 'check' : 'no'), !w.fps ? ' · no frame-rate estimate for this card' : ' · about ' + w.fps + ' fps in ' + g + (w.fps < st.tgt.fps * 0.75 ? ' (well short of ' + st.tgt.fps + ')' : '')); why.appendChild(s); } }
    r.appendChild(why);
    return r;
  }

  // Price, power, upgradability, checks, actions
  function sidePanel() {
    const sec = el('aside', 'pcb-card pcb-side'); sec.setAttribute('aria-label', 'Price and checks');
    const pr = E().price(st.sel, st.settings);
    sec.appendChild(el('h3', 'pcb-sub', 'Price'));
    const rows = el('div', 'pcb-rows');
    const row = (a, b, cls) => { const d = el('div', cls || null); d.append(el('span', 'muted', a), el('span', null, b)); rows.appendChild(d); };
    row('Parts', gbp(pr.parts)); row('trade ' + gbp(pr.trade) + ' + ' + (st.settings.markupPct || 0) + '% markup', '', 'tradeonly pcb-hint');
    row(st.sel.os && !st.sel.os.virtual ? 'Build, test and Windows setup' : 'Build and test', gbp(pr.fee)); if (pr.incVat) row('Includes VAT of', gbp(pr.vat), 'pcb-hint');
    sec.appendChild(rows);
    const tot = el('div', 'pcb-total'); tot.append(el('small', null, 'Customer price'), el('span', null, gbp(pr.total))); sec.appendChild(tot);
    sec.appendChild(el('div', 'tradeonly pcb-margin', 'Your margin ' + gbp(pr.margin)));
    // power
    sec.appendChild(el('h3', 'pcb-sub', 'Power'));
    const need = E().powerNeed(st.sel); const psu = st.sel.psu; const pct = psu && psu.s.watts ? Math.min(100, Math.round(need / psu.s.watts * 100)) : 0;
    const m = el('div', 'pcb-meter'); const mi = el('i'); mi.style.width = pct + '%'; if (pct > 72) mi.className = 'pcb-meter--warn'; m.appendChild(mi); sec.appendChild(m);
    sec.appendChild(el('div', 'pcb-hint', 'About ' + need + ' W load' + (psu && psu.s.watts ? ' on a ' + psu.s.watts + ' W supply' : '')));
    // upgradability
    sec.appendChild(el('h3', 'pcb-sub', 'Upgradability'));
    const u = E().upgradeOf(st.sel, D());
    const ub = el('div', 'pcb-upg'); const dots = el('span', 'pcb-dots'); for (let i = 0; i < 5; i++) dots.appendChild(el('i', i < u.score ? 'on' : null)); ub.append(dots, el('span', null, u.score + ' of 5')); sec.appendChild(ub);
    const ul = el('div', 'pcb-checks'); for (const [c, t] of u.notes) { const d = el('div', 'pcb-fit--' + c); d.append(ico(FIT_ICON[c], 'tm-ico--sm'), el('span', null, t)); ul.appendChild(d); } sec.appendChild(ul);
    // checks
    sec.appendChild(el('h3', 'pcb-sub', 'Checks'));
    const ch = E().checks(st.sel); const cl = el('div', 'pcb-checks');
    if (!ch.length) { const d = el('div', 'pcb-fit--ok'); d.append(ico('checkCircle', 'tm-ico--sm'), el('span', null, 'Everything fits')); cl.appendChild(d); }
    for (const [k, f] of ch) { const d = el('div', 'pcb-fit--' + f[0]); d.append(ico(FIT_ICON[f[0]], 'tm-ico--sm'), el('span', null, SLOT_META[k].name + ': ' + f[1])); cl.appendChild(d); }
    sec.appendChild(cl);
    // actions
    const acts = el('div', 'pcb-acts');
    const missing = Object.keys(E().REQUIRED).filter((k) => !st.sel[k]);
    const blocked = ch.filter(([, f]) => f[0] === 'no');
    const complete = !missing.length && !blocked.length;
    const tk = window.activeTicket && window.activeTicket.get && window.activeTicket.get();
    const q = btn('btn btn--primary', tk ? 'Save quote to ticket #' + tk.number : 'Save quote to Syncro ticket', null, (e) => saveQuote(e.currentTarget)); q.disabled = !complete; acts.appendChild(q);
    const bk = btn('btn tradeonly', 'Put parts in my Target basket', null, (e) => toBasket(e.currentTarget)); bk.disabled = !complete; acts.appendChild(bk);
    const tb = btn('btn tradeonly', 'Ask Target to build it', null, askTarget); tb.disabled = !complete; acts.appendChild(tb);
    sec.appendChild(acts);
    if (!complete) sec.appendChild(el('div', 'pcb-hint pcb-why-blocked', missing.length ? 'To save or order, choose: ' + missing.map((k) => SLOT_META[k].name.toLowerCase()).join(', ') + '.' : 'To save or order, fix what won’t fit: ' + blocked.map(([k, f]) => SLOT_META[k].name + ' (' + f[1] + ')').join('; ') + '.'));
    const when = st.ts ? new Date(st.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    sec.appendChild(el('div', 'pcb-hint', (when ? 'Target stock and prices as of ' + when + (st.stale ? ' (saved copy, Target unreachable)' : '') + '. ' : '') + 'Prices and stock are re-checked with Target when the quote is saved.'));
    return sec;
  }

  // Settings (tech view only)
  function settingsPanel() {
    const s = st.settings; const sec = el('section', 'pcb-card pcb-settings'); sec.setAttribute('aria-label', 'PC Builder settings');
    sec.appendChild(el('h3', 'pcb-sub', 'Target account'));
    const kr = el('div', 'pcb-row pcb-keyrow');
    kr.appendChild(el('span', s.hasKeys ? 'pcb-keyok' : 'muted', s.hasKeys ? 'Target keys saved.' : 'No Target keys yet.'));
    kr.appendChild(btn('btn btn--ghost btn--sm', s.hasKeys ? 'Change keys in Settings' : 'Add keys in Settings', null, () => { if (window.tmOpenSupplierAccounts) window.tmOpenSupplierAccounts('#acctTgtAccount'); }));
    sec.appendChild(kr);
    sec.appendChild(el('h3', 'pcb-sub', 'Pricing'));
    const g = el('div', 'pcb-setgrid');
    const field = (id, label, value, type, attrs) => { const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = id; const i = el('input'); i.id = id; i.type = type || 'text'; i.value = value == null ? '' : value; Object.assign(i, attrs || {}); f.append(l, i); g.appendChild(f); return i; };
    const mk = field('pcbMarkup', 'Markup on parts (%)', s.markupPct, 'number', { min: 0, max: 200, step: 1 });
    const fee = field('pcbFee', 'Build fee (£, ex VAT)', s.buildFee, 'number', { min: 0, max: 2000, step: 0.01 });
    const vf = el('label', 'pcb-chk'); const vat = el('input'); vat.type = 'checkbox'; vat.checked = s.includeVat !== false; vf.append(vat, document.createTextNode(' Show prices with 20% VAT')); g.appendChild(vf);
    sec.appendChild(g);
    sec.appendChild(el('h3', 'pcb-sub', 'Delivery address for Target baskets'));
    sec.appendChild(el('p', 'muted pcb-hint', 'Target needs an address to create a basket. It goes only to your own Target account.'));
    const g2 = el('div', 'pcb-setgrid'); const d = s.delivery || {}; const inputs = {};
    for (const [k, label] of [['contact', 'Contact name'], ['company', 'Company'], ['line1', 'Address line 1'], ['line2', 'Address line 2'], ['town', 'Town'], ['postcode', 'Postcode'], ['phone', 'Phone'], ['email', 'Email']]) {
      const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = 'pcbD' + k; const i = el('input'); i.id = 'pcbD' + k; i.value = d[k] || ''; i.maxLength = 60; f.append(l, i); g2.appendChild(f); inputs[k] = i;
    }
    sec.appendChild(g2);
    const row = el('div', 'pcb-row');
    row.appendChild(btn('btn btn--primary btn--sm', 'Save settings', null, async () => {
      const delivery = {}; for (const k in inputs) delivery[k] = inputs[k].value.trim();
      try { const r = await window.pcb.saveSettings({ markupPct: mk.value, buildFee: fee.value, includeVat: vat.checked, delivery }); if (r && r.ok) { Object.assign(st.settings, r.data); st.showSettings = false; toast('PC Builder settings saved.'); render(); } else toast((r && r.error) || 'Could not save.'); } catch (e) { toast('Could not save.'); }
    }));
    row.appendChild(btn('btn btn--ghost btn--sm', 'Close', null, () => { st.showSettings = false; render(); }));
    sec.appendChild(row);
    return sec;
  }

  // ---------- actions ----------
  function realParts() { return E().SLOTS.map((k) => [k, st.sel[k]]).filter(([, p]) => p && !p.virtual); }
  async function recheck() {
    const parts = realParts(); if (!parts.length) return { ok: true, changes: [] };
    const r = await window.pcb.check({ codes: parts.map(([, p]) => p.code) });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'Could not re-check with Target.' };
    const live = new Map(r.data.map((x) => [x.code, x])); const changes = [];
    for (const [k, p] of parts) {
      const x = live.get(p.code); if (!x) { changes.push(SLOT_META[k].name + ': no longer listed'); continue; }
      if (x.price != null && Math.abs(x.price - p.price) >= 0.01) { changes.push(SLOT_META[k].name + ': trade price ' + gbp(p.price) + ' → ' + gbp(x.price)); p.price = x.price; }
      if (x.stock !== p.stock) { if (x.stock <= 0 && p.stock > 0) changes.push(SLOT_META[k].name + ': now out of stock'); p.stock = x.stock; }
    }
    return { ok: true, changes };
  }
  function quoteHtml() {
    const pr = E().price(st.sel, st.settings); const D_ = D(); const T = st.tgt;
    let h = '<p><strong>PC build quote</strong> (' + esc(D_.TIERS[T.tier].name) + ')</p><table style="border-collapse:collapse;font-size:13px"><tr><th align="left">Part</th><th align="left">Target code</th><th align="right">Price</th></tr>';
    for (const k of E().SLOTS) { const p = st.sel[k]; if (!p) continue; h += '<tr><td style="padding:2px 10px 2px 0">' + esc(SLOT_META[k].name) + ': ' + esc(p.title) + '</td><td style="padding:2px 10px 2px 0">' + esc(p.virtual ? '' : p.code) + '</td><td align="right">' + (p.virtual ? '' : esc(gbp(E().sellPrice(p, st.settings)))) + '</td></tr>'; }
    h += '<tr><td>Build, test and Windows setup</td><td></td><td align="right">' + esc(gbp(pr.fee)) + '</td></tr></table>';
    h += '<p><strong>Customer price: ' + esc(gbp(pr.total)) + '</strong>' + (st.settings.includeVat === false ? ' ex VAT' : ' inc VAT') + '</p>';
    if (T.games.length && st.sel.cpu) h += '<p>Estimated frame rates at ' + esc(RES[T.res] + ' ' + SETN[T.set]) + ': ' + T.games.map((k) => esc(D_.GAMES[k].name) + ' about ' + E().estFps(st.sel.cpu, st.sel.gpu, k, T, D_).fps + ' fps').join(', ') + '.</p>';
    const u = E().upgradeOf(st.sel, D_); h += '<p>Upgradability: ' + u.score + ' of 5. ' + u.notes.map(([, t]) => esc(t)).join('; ') + '.</p>';
    const ch = E().checks(st.sel); if (ch.length) h += '<p>To check before ordering: ' + ch.map(([k, f]) => esc(SLOT_META[k].name + ': ' + f[1])).join('; ') + '.</p>';
    h += '<p style="color:#666">Trade cost ' + esc(gbp(pr.trade)) + ', margin ' + esc(gbp(pr.margin)) + ' (private note).</p>';
    return h;
  }
  async function saveQuote(b) {
    if (!window.tmSyncroPost) { toast('Syncro isn’t available.'); return; }
    // Check for a ticket before asking Target anything.
    if (!(window.activeTicket && window.activeTicket.get && window.activeTicket.get())) { toast('Load a ticket in the top bar first.'); return; }
    const label = b.textContent; b.disabled = true; b.textContent = 'Checking with Target…';
    let chk; try { chk = await recheck(); } catch (e) { chk = { ok: false, error: 'Could not re-check with Target.' }; }
    b.disabled = false; b.textContent = label;
    if (chk.ok && chk.changes.length) { render(); const go = window.tmConfirm ? await window.tmConfirm({ title: 'Target prices or stock changed', message: chk.changes.join('\n') + '\n\nThe quote has been updated. Post it to the ticket?' }) : true; if (!go) return; }
    else if (!chk.ok) { const go = window.tmConfirm ? await window.tmConfirm({ title: 'Couldn’t re-check with Target', message: chk.error + ' Post the quote with the prices shown?' }) : true; if (!go) return; }
    window.tmSyncroPost(b, 'TM Toolset — PC build quote', quoteHtml());
  }
  async function toBasket(b) {
    const parts = realParts(); const t = window.activeTicket && window.activeTicket.get();
    const ok = window.tmConfirm ? await window.tmConfirm({ title: 'Put these parts in your Target basket?', message: parts.length + ' parts will be added to a new basket on your Target account. Nothing is ordered until you complete the basket on Target’s website.' }) : true;
    if (!ok) return;
    const label = b.textContent; b.disabled = true; b.textContent = 'Creating basket…';
    try {
      const r = await window.pcb.basket({ lines: parts.map(([, p]) => ({ code: p.code, qty: 1 })), ref: t ? ('Ticket ' + t.number) : 'TM PC build' });
      if (r && r.ok) { toast('Target basket ' + (r.data.ordnum || '') + ' created. Complete it on Target’s website.'); if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.targetcomponents.co.uk/'); }
      else { toast((r && r.error) || 'Target didn’t create the basket.'); if (r && /address/i.test(r.error || '')) { st.showSettings = true; render(); } }
    } catch (e) { toast('Target didn’t create the basket.'); }
    b.disabled = false; b.textContent = label;
  }
  async function askTarget() {
    const parts = realParts(); const t = window.activeTicket && window.activeTicket.get();
    const lines = ['Please build this PC' + (t ? ' (our ref: ticket ' + t.number + ')' : '') + ':', ''].concat(parts.map(([k, p]) => '1 x ' + p.code + '  ' + p.title + '  [' + SLOT_META[k].name + ']'));
    if (st.sel.os && !st.sel.os.virtual) lines.push('', 'Please install Windows.');
    const text = lines.join('\n');
    const copied = window.tmCopy ? await window.tmCopy(text) : false;
    toast(copied ? 'Build list copied. Paste it into an email to Target’s PC build team (ISPCB@targetcomponents.co.uk).' : 'Couldn’t copy the build list.');
  }

  // ---------- view switch + boot ----------
  function syncViewButtons() {
    if (els.vTech) els.vTech.setAttribute('aria-pressed', String(st.view === 'tech'));
    if (els.vCust) els.vCust.setAttribute('aria-pressed', String(st.view === 'customer'));
    if (els.settingsBtn) els.settingsBtn.hidden = st.view !== 'tech';
  }
  async function open() {
    if (st.opened) return; st.opened = true;
    await loadSettings(); restore(); render();
    if (st.settings.hasKeys) loadCatalog(false);
  }
  window.addEventListener('DOMContentLoaded', () => {
    els.panel = $('#panel-pcbuilder'); els.root = $('#pcbRoot'); els.status = $('#pcbStatus');
    els.vTech = $('#pcbViewTech'); els.vCust = $('#pcbViewCust'); els.settingsBtn = $('#pcbSettingsBtn'); els.refresh = $('#pcbRefresh');
    if (!els.panel || !els.root || !window.pcb) return;
    els.vTech && els.vTech.addEventListener('click', () => { st.view = 'tech'; render(); });
    els.vCust && els.vCust.addEventListener('click', () => { st.view = 'customer'; st.showSettings = false; render(); });
    els.settingsBtn && els.settingsBtn.addEventListener('click', () => { st.showSettings = !st.showSettings; render(); });
    els.refresh && els.refresh.addEventListener('click', async () => { if (!st.settings) await loadSettings(); if (st.settings.hasKeys) loadCatalog(true); else { await loadSettings(); render(); if (st.settings.hasKeys) loadCatalog(true); } });
    const tab = $('.tab[data-tab="pcbuilder"]'); if (tab) tab.addEventListener('click', open);
    // Keys added or removed in Settings (or here): pick the change up straight away.
    document.addEventListener('tm:supplier-keys', async (e) => {
      if (!e.detail || e.detail.kind !== 'target' || e.detail.from === 'pcbuilder' || !st.opened) return;
      const had = !!(st.settings && st.settings.hasKeys);
      await loadSettings();
      if (st.settings.hasKeys) loadCatalog(true); else { st.ready = false; render(); }
      if (!had && st.settings.hasKeys) toast('Target keys found. Loading parts…');
    });
    // Opened directly (remembered last tab)?
    if (!els.panel.hidden) open();
  });
  window.TMPcbUi = { _state: st, render };
})();
