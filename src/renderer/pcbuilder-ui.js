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
  const MARKUP_RANGE = { cpu: '4–10%', gpu: '4–10%', mb: '8–18%', mem: '10–20%', ssd: '8–18%', psu: '15–30%', case: '20–35%', cool: '20–35%', os: '5–15%' };
  const LSKEY = 'tmPcbBuild';
  const PAGE = 40;

  const st = {
    settings: null, cat: {}, loading: {}, errors: {}, ts: 0, stale: false,
    sel: {}, cur: 'cpu', showAll: false, inStock: true, q: '', limit: PAGE,
    tgt: { tier: 'mid', games: [], uses: ['office'], res: '1080', set: 'medium', fps: 60, upg: true },
    view: 'tech', msg: '', busy: false, opened: false, showSettings: false, ready: false, pending: {},
    locks: {}, showBuilds: false, purposeOpen: true, proCards: false, filt: {}, sig: '', lastTotal: null, delta: 0,
  };
  const els = {};

  // ---------- small helpers ----------
  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function ico(name, cls) { return window.TMIcon ? window.TMIcon(name, cls) : el('span'); }
  function btn(cls, text, icon, onClick) { const b = el('button', cls); b.type = 'button'; if (icon && window.TMIcon) b.appendChild(window.TMIcon.label(icon, text, 'tm-ico--sm')); else b.textContent = text; if (onClick) b.addEventListener('click', onClick); return b; }
  function toast(m) { const t = $('#toast'); if (!t) return; t.textContent = m; t.className = 'toast toast--show'; clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 3200); }
  function gbp(n) { return '£' + (Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function gbp0(n) { return '£' + Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-GB'); }
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const RES = { '1080': '1080p', '1440': '1440p', '2160': '4K' }; const SETN = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };
  const sell = (k, p) => (p && !p.virtual ? E().sellPrice(p, st.settings, k) : 0);
  const nm = (k, p) => E().shortName(k, p);
  // Spoken name: the short name plus the brand/model line, so two air coolers don't sound the same.
  const say = (k, p) => { const n = nm(k, p); return n.name + (n.brand && !p.virtual ? ', ' + n.brand : ''); };
  const isSel = (k, p) => !!(st.sel[k] && p && st.sel[k].code === p.code);
  const listJoin = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : (a[0] || ''));

  function save() {
    if (!st.ready) return;   // never overwrite the remembered build before the catalogue has loaded
    try {
      const codes = Object.assign({}, st.pending); for (const k of E().SLOTS) if (st.sel[k]) codes[k] = st.sel[k].code;
      const locks = Object.keys(st.locks).filter((k) => st.locks[k] && st.sel[k]);
      localStorage.setItem(LSKEY, JSON.stringify({ tgt: st.tgt, codes, view: st.view, locks, purposeOpen: st.purposeOpen }));
    } catch (e) { /* ignore */ }
  }
  // A remembered or saved build can name a game, a use or a tier that a later
  // version of the data no longer has. Drop those (and fall back to the middle
  // tier) so the tab still draws instead of failing on every start.
  function normaliseTgt(t) {
    if (!t || typeof t !== 'object') return t;
    const d = D() || {}; const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
    if (!d.GAMES || !d.USES || !d.TIERS) return t; // data not loaded: never wipe a good target on a guess
    t.games = (Array.isArray(t.games) ? t.games : []).filter((k) => has(d.GAMES, k));
    t.uses = (Array.isArray(t.uses) ? t.uses : []).filter((k) => has(d.USES, k));
    if (!has(d.TIERS, t.tier)) t.tier = 'mid';
    if (!has(RES, String(t.res))) t.res = '1080';
    if (!has(SETN, t.set)) t.set = 'medium';
    return t;
  }
  function restore() {
    try {
      const j = JSON.parse(localStorage.getItem(LSKEY) || 'null');
      if (j && j.tgt && typeof j.tgt === 'object') { Object.assign(st.tgt, j.tgt); normaliseTgt(st.tgt); }
      if (j && j.view) st.view = j.view === 'customer' ? 'customer' : 'tech';
      if (j && Array.isArray(j.locks)) { st.locks = {}; j.locks.forEach((k) => { if (SLOT_META[k]) st.locks[k] = true; }); }
      if (j && typeof j.purposeOpen === 'boolean') st.purposeOpen = j.purposeOpen;
      return (j && j.codes) || {};
    } catch (e) { return {}; }
  }
  function findCode(slot, code) {
    if (!code) return null; const v = E().VIRTUAL[slot]; if (v && v.code === code) return v;
    return (st.cat[slot] || []).find((p) => p.code === code) || null;
  }

  // ---------- product photos: fetched in main, shown on light tiles ----------
  const imgCache = new Map(); const imgQueue = []; let imgActive = 0;
  function srcOf(p, large) { return large ? (p.imageLarge || p.image || p.thumb) : (p.image || p.thumb || p.imageLarge); }
  function pumpImages() {
    while (imgActive < 4 && imgQueue.length) {
      const job = imgQueue.shift(); imgActive++;
      window.pcb.image({ url: srcOf(job.p, job.large) }).then((r) => {
        const src = r && r.ok ? r.data : null;
        imgCache.set(job.key, src || 'fail');
        document.querySelectorAll('img[data-pcb-img="' + CSS.escape(job.key) + '"]').forEach((im) => { if (src) showImg(im, src); else markFail(im); });
      }).catch(() => imgCache.set(job.key, 'fail')).finally(() => { imgActive--; pumpImages(); });
    }
  }
  function loadImg(p, large) {
    const key = (large ? 'L:' : '') + p.code; const c = imgCache.get(key);
    if (!c) { imgCache.set(key, 'pending'); imgQueue.push({ p, large, key }); pumpImages(); }
    return key;
  }
  // Show a loaded photo and drop the placeholder icon that stood in for it.
  function showImg(im, src) {
    im.onload = () => { im.hidden = false; const ph = im.parentElement && im.parentElement.querySelector('.pcb-ph-ico'); if (ph) ph.remove(); };
    im.src = src;
  }
  function markFail(im) { if (im.parentElement) im.parentElement.classList.add('pcb-tile--empty'); im.remove(); }
  // A photo tile: white background so every product reads the same on any theme.
  // zoomList (optional) makes the tile open the photo viewer.
  function photo(p, cls, slot, zoomList, zoomIdx, ctx) {
    const wrap = el('span', 'pcb-tile ' + cls);
    if (!p || p.virtual || !srcOf(p)) { wrap.classList.add('pcb-tile--empty'); wrap.appendChild(ico(SLOT_META[slot].icon, 'pcb-ph-ico')); return wrap; }
    const key = loadImg(p, false); const c = imgCache.get(key);
    const im = el('img'); im.alt = p.title ? 'Photo: ' + String(p.title).slice(0, 80) : ''; im.setAttribute('data-pcb-img', key); im.decoding = 'async';
    if (c && c !== 'fail' && c !== 'pending') im.src = c; else { im.hidden = true; wrap.appendChild(ico(SLOT_META[slot].icon, 'pcb-ph-ico')); }
    if (c === 'fail') { wrap.classList.add('pcb-tile--empty'); if (!wrap.querySelector('.pcb-ph-ico')) wrap.appendChild(ico(SLOT_META[slot].icon, 'pcb-ph-ico')); } else wrap.appendChild(im);
    if (zoomList) {
      const z = el('button', 'pcb-zoom'); z.type = 'button'; z.setAttribute('aria-label', 'Zoom photo: ' + say(slot, p));
      z.setAttribute('data-fk', 'zoom-' + (ctx || 'x') + '-' + slot + '-' + p.code); z.appendChild(ico('zoomIn', 'tm-ico--sm'));
      z.addEventListener('click', (e) => { e.stopPropagation(); openZoom(zoomList, zoomIdx, z); });
      wrap.appendChild(z);
    }
    return wrap;
  }

  // ---------- key specs, shown in rows, the photo viewer and the case/board views ----------
  function specs(k, p) {
    const s = (p && p.s) || {}; const out = []; const add = (a, b) => { if (b != null && b !== '') out.push([a, String(b)]); };
    if (!p || p.virtual) return out;
    if (k === 'cpu') { add('Cores', s.cores); add('Built-in graphics', s.igpu ? (s.igpuName || 'Yes') : 'None'); add('Socket', s.socket); add('Cooler in the box', s.cooler === true ? 'Yes' : s.cooler === false ? 'No' : ''); }
    else if (k === 'gpu') { add('Chip', s.chip); add('Video memory', s.vram ? s.vram + ' GB' : ''); add('Power', s.power ? 'about ' + s.power + ' W' : ''); if (s.lowProfile) add('Size', 'Low profile'); }
    else if (k === 'mb') {
      add('Chipset', E().chipsetOf(p)); add('Size', s.ff); add('Memory', [s.ddr, s.ramSlots ? s.ramSlots + ' slots' : ''].filter(Boolean).join(' · '));
      add('M.2 SSD slots', s.m2 != null ? String(s.m2) : ''); add('Wi-Fi', s.wifi ? (s.wifiGen ? 'Wi-Fi ' + s.wifiGen : 'Yes') : 'No'); add('Network', s.lan || '');
      add('USB-C', s.usbC ? (s.usb4 ? 'USB4' : 'Yes') : 'No'); add('Video out', [s.hdmi ? 'HDMI' : '', s.dp ? 'DisplayPort' : '', s.vga ? 'VGA' : ''].filter(Boolean).join(', ') || 'Not listed');
      if (s.pcie5) add('Graphics slot', 'PCIe 5.0');
    } else if (k === 'mem') { add('Size', s.gb ? s.gb + ' GB' : ''); add('Type', s.ddr); add('Speed', s.mhz ? s.mhz + ' MHz' : ''); add('Sticks', s.sticks); }
    else if (k === 'ssd') { add('Capacity', s.tb ? (s.tb >= 1 ? s.tb + ' TB' : Math.round(s.tb * 1000) + ' GB') : ''); add('Type', s.kind === 'nvme' ? 'NVMe (M.2)' : s.kind === 'm2sata' ? 'M.2 SATA' : s.kind === 'hdd' ? 'Hard drive' : s.kind === 'sata' ? '2.5" SATA' : ''); }
    else if (k === 'psu') { add('Power', s.watts ? s.watts + ' W' : ''); add('Efficiency', s.eff ? '80+ ' + s.eff : s.cert ? '80 Plus certified' : 'Not listed'); add('Cables', s.modular === true ? 'Modular' : s.modular === false ? 'Fixed' : 'Not listed'); add('Size', s.ff); }
    else if (k === 'case') {
      add('Size', s.size || (s.takes ? s.takes[0] + ' case' : '')); add('Fans fitted', s.fans != null ? s.fans : 'Not stated'); add('Front USB-C', s.usbC ? 'Yes' : 'No');
      add('Side panel', s.glass === 'Panoramic glass' ? 'Wrap-around glass' : s.glass === 'Mesh' ? 'Mesh' : s.glass ? 'Glass side' : 'Solid');
      add('Boards', s.takes ? s.takes.join(', ') : (s.guessed ? 'Probably ' + s.guessed.join(', ') : 'Not stated'));
      if (s.gpuMax) add('Graphics card up to', s.gpuMax + ' mm'); if (s.radiator) add('Radiator up to', s.radiator + ' mm');
      if (s.rgb) add('Lighting', s.argb ? 'ARGB' : 'RGB');
    } else if (k === 'cool') { add('Type', s.liquid ? 'Liquid' : 'Air'); add('Sockets', s.sockets ? s.sockets.join(', ') : (s.universal ? 'Universal' : '')); }
    else if (k === 'os') add('Edition', s.edition ? 'Windows 11 ' + s.edition : '');
    return out;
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
  function setPart(k, p, manual) {
    // A board that takes a different DDR type makes the chosen memory unusable: clear it and say so.
    if (k === 'mb' && st.sel.mem && p && p.s && p.s.ddr && st.sel.mem.s.ddr && st.sel.mem.s.ddr !== p.s.ddr) { delete st.sel.mem; delete st.locks.mem; toast('Memory removed: this board takes ' + p.s.ddr + '. Choose ' + p.s.ddr + ' memory.'); }
    st.sel[k] = p; st.msg = ''; if (manual) { st.manual = st.manual || {}; st.manual[k] = true; }
  }

  // ---------- rendering ----------
  function drawStatus() {
    if (!els.status) return;
    const slots = E().SLOTS; const done = slots.filter((s) => st.cat[s] && !st.loading[s]).length;
    const loading = slots.some((s) => st.loading[s]);
    // Customer view never names the supplier.
    els.status.hidden = !loading; els.status.textContent = loading ? (st.view === 'customer' ? 'Loading parts… ' : 'Loading Target stock… ') + done + ' of ' + slots.length + ' part types' : '';
  }

  function render() {
    if (!els.root) return;
    // Keep keyboard focus on the same control across the redraw.
    const ae = document.activeElement;
    const fk = ae && els.root.contains(ae) ? (ae.id ? '#' + ae.id : ae.getAttribute('data-fk') ? '[data-fk="' + CSS.escape(ae.getAttribute('data-fk')) + '"]' : null) : null;
    // Photos queued for rows that are about to disappear go back to "not loaded".
    imgQueue.splice(0).forEach((j) => { if (imgCache.get(j.key) === 'pending') imgCache.delete(j.key); });
    trackTotal();
    els.root.textContent = '';
    try { renderBody(); } finally {
      if (fk) { const t = els.root.querySelector(fk); if (t && document.activeElement !== t) t.focus({ preventScroll: true }); }
    }
    if (zoomState) refreshZoom();
  }
  // Change since the last edit: compared whenever the set of parts changes.
  function trackTotal() {
    if (!st.settings || !E()) return;
    const sig = E().SLOTS.map((k) => (st.sel[k] ? st.sel[k].code : '-')).join('|');
    const total = E().price(st.sel, st.settings).total;
    if (sig !== st.sig) {
      const changed = st.sig ? sig.split('|').filter((c, i) => c !== st.sig.split('|')[i]).length : 99;
      st.delta = st.lastTotal == null || !st.sel.cpu || changed > 2 ? 0 : Math.round((total - st.lastTotal) * 100) / 100; st.sig = sig;
      if (st.ready && changed <= 2 && st.sel.cpu && window.TMPcbBuilds) window.TMPcbBuilds.changed();
    }
    st.lastTotal = total;
  }
  function renderBody() {
    els.panel.setAttribute('data-view', st.view);
    if (st.view === 'customer') dropBuildMsg();   // never show "Opened <saved build name>" to a customer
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
      const names = errs.map(([k]) => SLOT_META[k].name).join(', ');
      // Customer view: say what happened without the supplier's name or the Settings hint.
      if (st.view === 'customer') box.appendChild(el('span', null, allFailed ? 'The parts could not be loaded. Press Try again.' : 'Some parts could not be loaded (' + names + '). Press Try again.'));
      else box.appendChild(el('span', null, allFailed ? (errs[0][1] + (/maintenance/i.test(errs[0][1]) ? '' : ' Check your Target keys in Settings → Supplier accounts, or try again.')) : ('Some part types didn’t load (' + errs.map(([k]) => SLOT_META[k].name).join(', ') + '). ' + errs[0][1])));
      box.appendChild(btn('btn btn--sm', 'Try again', 'refresh', () => loadCatalog(true)));
      els.root.appendChild(box);
      if (allFailed) return;
    }
    if (st.showSettings && st.view === 'tech') els.root.appendChild(settingsPanel());
    if (st.showBuilds && st.view === 'tech' && window.TMPcbBuilds) els.root.appendChild(window.TMPcbBuilds.panel());
    els.root.appendChild(targetPanel());
    if (st.sel.cpu) els.root.appendChild(summaryBar());
    if (st.view === 'customer' && st.sel.cpu) els.root.appendChild(customerPanel());
    const grid = el('div', 'pcb-grid');
    const left = el('div', 'pcb-left'); left.appendChild(slotsPanel()); const wc = worthPanel(); if (wc) left.appendChild(wc);
    grid.appendChild(left); grid.appendChild(pickerPanel()); grid.appendChild(sidePanel());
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

  // What's it for? Folds to one line once a build is picked.
  function targetPanel() {
    const D_ = D(); const T = st.tgt;
    const sec = el('section', 'pcb-card pcb-target'); sec.setAttribute('aria-label', "What it's for");
    if (!st.purposeOpen && st.sel.cpu) {
      sec.classList.add('pcb-target--folded');
      const line = el('div', 'pcb-purpose');
      line.appendChild(el('b', null, D_.TIERS[T.tier].name));
      const bits = [T.games.length ? listJoin(T.games.map((k) => D_.GAMES[k].name)) : 'No games', T.uses.length ? T.uses.map((u) => D_.USES[u] && D_.USES[u].name).filter(Boolean).join(', ') : '', RES[T.res] + ' ' + SETN[T.set], T.games.length ? 'aim ' + T.fps + ' fps' : '', T.upg ? 'Room to upgrade' : ''].filter(Boolean);
      bits.forEach((b) => line.appendChild(el('span', 'pcb-purpose__bit', b)));
      const ch = btn('btn btn--ghost btn--sm', 'Change', null, () => { st.purposeOpen = true; render(); const t = els.root.querySelector('[data-fk="tier-' + T.tier + '"]'); if (t) t.focus(); });
      ch.setAttribute('data-fk', 'purpose-open'); ch.setAttribute('aria-label', 'Change what it’s for'); line.appendChild(ch);
      sec.appendChild(line);
      if (st.msg) { const m = el('div', 'pcb-msg', st.msg + (st.msgOk ? ' Every part can still be changed.' : '')); m.setAttribute('role', 'status'); sec.appendChild(m); }
      return sec;
    }
    const head = el('div', 'pcb-row pcb-target__head'); head.appendChild(el('h3', 'pcb-sub', "What’s it for?"));
    if (st.sel.cpu) { const f = btn('btn btn--ghost btn--sm', 'Fold away', null, () => { st.purposeOpen = false; render(); const c = els.root.querySelector('[data-fk="purpose-open"]'); if (c) c.focus(); }); f.setAttribute('data-fk', 'purpose-fold'); head.appendChild(f); }
    sec.appendChild(head);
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
    const nLocked = Object.keys(st.locks).filter((k) => st.locks[k] && st.sel[k]).length;
    if (nLocked) wrap.appendChild(el('small', 'pcb-hint tradeonly', nLocked + ' locked part' + (nLocked > 1 ? 's' : '') + ' will be kept'));
    g.appendChild(wrap); sec.appendChild(g);
    const m = el('div', 'pcb-msg', st.msg ? st.msg + (st.msgOk ? ' Every part can still be changed.' : '') : ''); m.setAttribute('role', 'status'); m.hidden = !st.msg; sec.appendChild(m);
    sec.appendChild(el('p', 'pcb-note', 'Frame rates are estimates from published benchmarks, shown as "about". Real results vary with the game version, drivers and background apps.'));
    return sec;
  }

  async function pickBuild() {
    const manual = Object.keys(st.manual || {}).filter((k) => st.sel[k] && st.manual[k] && !st.locks[k]);
    if (manual.length && window.tmConfirm) {
      const names = manual.map((k) => SLOT_META[k].name.toLowerCase());
      const ok = await window.tmConfirm('Picking again replaces the parts you chose by hand (' + names.join(', ') + '). Lock a part with its padlock to keep it. Pick a new build anyway?');
      if (!ok) return;
    }
    st.manual = {};
    st.busy = true; render();
    setTimeout(() => {
      const T = st.tgt; const D_ = D();
      // Keep locked parts and whatever Windows choice the tech made (Home, Pro or none).
      const keep = {}; for (const k of E().SLOTS) if (st.locks[k] && st.sel[k]) keep[k] = st.sel[k];
      if (st.sel.os) keep.os = st.sel.os;
      const r = E().autoBuild(st.cat, T, D_, keep);
      st.busy = false;
      if (!r.ok) { st.msg = r.msg; st.msgOk = false; render(); return; }
      st.msgOk = true;
      if (window.TMPcbBuilds) { window.TMPcbBuilds._state.openedId = null; window.TMPcbBuilds._state.openedName = ''; }
      for (const k of E().SLOTS) if (r.sel[k] !== undefined) st.sel[k] = r.sel[k];
      if (!st.sel.os) defaultWindows();
      const names = T.games.map((k) => D_.GAMES[k].name); const list = listJoin(names);
      const settings = RES[T.res] + ' ' + SETN[T.set]; const tier = D_.TIERS[T.tier];
      if (!r.hits && r.w && r.w.fps >= T.fps) st.msg = 'This reaches ' + T.fps + ' fps in ' + D_.GAMES[r.w.game].name + ' at ' + settings + ', but not with the headroom a ' + tier.name.toLowerCase() + ' build aims for.';
      else if (!r.hits && r.w) st.msg = 'Nothing in stock reaches ' + T.fps + ' fps in ' + D_.GAMES[r.w.game].name + ' at ' + settings + ', so this is the fastest compatible build. Try lower settings or resolution.';
      else if (r.sel.gpu && r.sel.gpu.virtual && names.length) st.msg = 'Built-in graphics are enough for ' + list + ' at ' + settings + ', so no graphics card is needed.';
      else st.msg = tier.name + ' build picked' + (names.length ? ' for ' + list + ' at ' + settings : '') + (T.upg ? ', with room to upgrade (upgradability ' + r.up + ' of 5)' : '') + '.';
      st.purposeOpen = false;
      st.cur = 'gpu'; st.limit = PAGE; render();
      if (window.TMPcbBuilds && window.TMPcbBuilds.record) window.TMPcbBuilds.record('picked');
    }, 10);
  }

  // Summary bar: stays at the top while browsing parts.
  function summaryBar() {
    const D_ = D(); const T = st.tgt; const pr = E().price(st.sel, st.settings);
    const bar = el('div', 'pcb-sbar'); bar.setAttribute('aria-label', 'Build summary'); bar.setAttribute('role', 'region');
    const tot = el('div', 'pcb-sbar__tot'); tot.appendChild(el('b', null, gbp(pr.total)));
    const sub = el('small', null, pr.incVat ? 'inc VAT' : 'ex VAT');
    if (st.delta) { sub.appendChild(document.createTextNode(' · ')); sub.appendChild(el('span', st.delta < 0 ? 'pcb-good' : 'pcb-warnT', (st.delta < 0 ? '−' : '+') + gbp(Math.abs(st.delta)))); sub.appendChild(document.createTextNode(' since the last change')); }
    tot.appendChild(sub); bar.appendChild(tot);
    if (T.games.length) {
      const w = E().worst(st.sel.cpu, st.sel.gpu, T, D_);
      if (w && w.fps) { const c = w.fps >= T.fps ? 'ok' : w.fps >= T.fps * 0.75 ? 'check' : 'no'; const f = el('div', 'pcb-sbar__fps'); f.appendChild(el('b', 'pcb-fit--' + c, w.fps + ' fps')); f.appendChild(el('span', 'muted', ' ' + D_.GAMES[w.game].name + (T.games.length > 1 ? ', the slowest game' : '') + ' (aim ' + T.fps + ')')); bar.appendChild(f); }
    }
    const ch = E().checks(st.sel); const no = ch.filter(([, f]) => f[0] === 'no').length; const chk = ch.length - no;
    const cs = el('div', 'pcb-sbar__chk pcb-fit--' + (no ? 'no' : chk ? 'check' : 'ok'));
    cs.appendChild(ico(no ? 'xCircle' : chk ? 'alert' : 'checkCircle', 'tm-ico--sm'));
    cs.appendChild(el('span', null, no ? no + " won't fit" : chk ? chk + ' to check' : 'Everything fits'));
    bar.appendChild(cs);
    bar.appendChild(el('span', 'pcb-sbar__sp'));
    const cp = btn('btn btn--sm', 'Copy summary', 'copy', copySummary); cp.setAttribute('data-fk', 'copy-summary'); bar.appendChild(cp);
    if (window.TMPcbBuilds && window.TMPcbBuilds.barButtons) window.TMPcbBuilds.barButtons(bar);
    return bar;
  }

  // Build list: short names, prices, lock buttons.
  function slotsPanel() {
    const sec = el('section', 'pcb-card'); sec.setAttribute('aria-label', 'Build');
    sec.appendChild(el('h3', 'pcb-sub', 'Build'));
    const list = el('div', 'pcb-slots');
    const zl = E().SLOTS.filter((k) => st.sel[k] && !st.sel[k].virtual).map((k) => ({ k, p: st.sel[k] }));
    for (const k of E().SLOTS) {
      const p = st.sel[k]; const f = p ? E().fit(k, p, st.sel) : null;
      const row = el('div', 'pcb-slot'); row.setAttribute('aria-current', String(st.cur === k));
      const zi = zl.findIndex((x) => x.k === k);
      row.appendChild(photo(p, 'pcb-tile--slot', k, zi >= 0 ? zl : null, zi, 'slot'));
      const b = el('button', 'pcb-slot__main'); b.type = 'button'; b.setAttribute('data-fk', 'slot-' + k); b.setAttribute('aria-current', String(st.cur === k)); b.setAttribute('aria-describedby', 'pcbSlotSt-' + k);
      const mid = el('span', 'pcb-slot__mid');
      const head = el('span', 'pcb-slot__name', SLOT_META[k].name); if (E().REQUIRED[k] && !p) head.appendChild(el('span', 'pcb-req', 'required'));
      mid.appendChild(head);
      if (p) {
        const n = nm(k, p); mid.appendChild(el('span', 'pcb-slot__pick', n.name));
        const sub = el('span', 'pcb-slot__sub'); sub.appendChild(el('span', 'pcb-slot__brand', n.brand || (p.virtual ? '' : ' ')));
        if (!p.virtual) sub.appendChild(el('span', 'pcb-slot__price', gbp(sell(k, p)))); mid.appendChild(sub);
      }
      else mid.appendChild(el('span', 'pcb-slot__pick pcb-slot__pick--empty', st.loading[k] ? 'Loading…' : 'Not chosen'));
      b.appendChild(mid);
      b.addEventListener('click', () => { st.cur = k; st.q = ''; st.limit = PAGE; render(); });
      row.appendChild(b);
      const right = el('span', 'pcb-slot__r');
      const s = el('span', 'pcb-slot__st pcb-fit--' + (f ? f[0] : 'none')); s.id = 'pcbSlotSt-' + k; if (f) { s.appendChild(ico(FIT_ICON[f[0]], 'tm-ico--sm')); s.title = FIT_WORD[f[0]] + (f[1] ? ': ' + f[1] : ''); s.appendChild(el('span', 'tm-sr-only', FIT_WORD[f[0]] + (f[1] ? ': ' + f[1] : ''))); }
      right.appendChild(s);
      if (p) {
        const on = !!st.locks[k];
        const lk = el('button', 'pcb-lock tradeonly' + (on ? ' pcb-lock--on' : '')); lk.type = 'button'; lk.setAttribute('aria-pressed', String(on)); lk.setAttribute('data-fk', 'lock-' + k);
        lk.setAttribute('aria-label', 'Keep this ' + SLOT_META[k].name.toLowerCase() + ' when picking again'); lk.title = on ? 'Kept when you pick again. Click to unlock.' : 'Keep this part when you pick again';
        lk.appendChild(ico(on ? 'lock' : 'unlock', 'tm-ico--sm'));
        lk.addEventListener('click', () => { st.locks[k] = !on; render(); });
        right.appendChild(lk);
      }
      row.appendChild(right);
      list.appendChild(row);
    }
    sec.appendChild(list);
    return sec;
  }

  // "Worth considering": small upgrades that make a real difference.
  function worthPanel() {
    if (!st.sel.cpu || !E().suggest) return null;
    let sug = []; try { sug = E().suggest(st.sel, st.cat, st.tgt, D(), st.settings) || []; } catch (e) { sug = []; }
    if (!sug.length) return null;
    const sec = el('section', 'pcb-card pcb-worth'); sec.setAttribute('aria-label', 'Worth considering');
    sec.appendChild(el('h3', 'pcb-sub', 'Worth considering'));
    for (const x of sug) {
      const r = el('div', 'pcb-worth__row' + (x.warn ? ' pcb-worth__row--warn' : ''));
      const t = el('div', 'pcb-worth__t'); t.appendChild(el('b', null, x.title.charAt(0).toUpperCase() + x.title.slice(1))); t.appendChild(el('span', 'muted', x.why)); r.appendChild(t);
      if (x.part) {
        const a = el('div', 'pcb-worth__a'); a.appendChild(el('b', null, '+' + gbp0(x.delta)));
        const add = btn('btn btn--sm', 'Add', null, () => { setPart(x.slot, x.part, true); toast(SLOT_META[x.slot].name + ' changed: ' + nm(x.slot, x.part).name + '.'); render(); });
        add.setAttribute('aria-label', 'Add: ' + x.title + ', ' + gbp0(x.delta) + ' more'); add.setAttribute('data-fk', 'worth-' + x.slot);
        a.appendChild(add); r.appendChild(a);
      }
      sec.appendChild(r);
    }
    return sec;
  }

  // Part picker for the chosen slot
  function pickerPanel() {
    const k = st.cur; const sec = el('section', 'pcb-card pcb-picker'); sec.setAttribute('aria-label', 'Choose a part');
    altCache = null;
    const head = el('div', 'pcb-pkhead'); head.appendChild(el('h2', null, SLOT_META[k].name));
    const q = el('input', 'pcb-search'); q.type = 'search'; q.id = 'pcbSearch'; q.placeholder = st.view === 'customer' ? 'Search parts' : 'Search Target stock'; q.value = st.q; q.setAttribute('aria-label', 'Search ' + SLOT_META[k].name);
    let tmr; q.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { st.q = q.value; st.limit = PAGE; const pos = q.selectionStart; render(); const nq = $('#pcbSearch'); if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) { /* ignore */ } } }, 200); });
    head.appendChild(q);
    const stock = el('label', 'pcb-chk'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = st.inStock; cb.addEventListener('change', () => { st.inStock = cb.checked; render(); }); stock.append(cb, document.createTextNode(' In stock only'));
    head.appendChild(stock); sec.appendChild(head);

    const virtual = E().VIRTUAL[k];
    let items = (st.cat[k] || []).slice();
    if (st.inStock) items = items.filter((p) => p.stock > 0 || isSel(k, p));
    if (k === 'gpu' && !st.proCards) items = items.filter((p) => !p.s.workstation || isSel(k, p));
    const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) items = items.filter((p) => { const t = (p.title + ' ' + p.code + ' ' + (p.mpn || '')).toLowerCase(); return words.every((w) => t.includes(w)); });
    let scored = items.map((p) => ({ p, f: E().fit(k, p, st.sel) }));
    const hiddenNo = scored.filter((x) => x.f[0] === 'no' && !isSel(k, x.p)).length;
    let shown = st.showAll ? scored : scored.filter((x) => x.f[0] !== 'no' || isSel(k, x.p));
    // Feature filters (cases and boards)
    const FILTERS = k === 'case' ? [['rgb', 'RGB lighting only', (p) => p.s.rgb], ['usbc', 'USB-C on the front', (p) => p.s.usbC], ['glass', 'Glass side', (p) => /glass/i.test(p.s.glass || '')], ['white', 'White', (p) => p.s.white]]
      : k === 'mb' ? [['wifi', 'Wi-Fi built in', (p) => p.s.wifi], ['slots4', '4 memory slots', (p) => (p.s.ramSlots || 0) >= 4], ['mbusbc', 'Rear USB-C', (p) => p.s.usbC], ['lan25', '2.5 Gb network or faster', (p) => /^(2\.5|5|10) Gb/.test(p.s.lan || '')]] : [];
    if (FILTERS.length) {
      const fr = el('div', 'pcb-tog'); fr.setAttribute('role', 'group'); fr.setAttribute('aria-label', 'Filter ' + SLOT_META[k].name.toLowerCase() + 's');
      for (const [id, label, fn] of FILTERS) {
        const n = shown.filter((x) => fn(x.p)).length; const lab = el('label', 'pcb-tog__f'); const c = el('input'); c.type = 'checkbox'; c.id = 'pcbF-' + id; c.checked = !!st.filt[id];
        c.addEventListener('change', () => { st.filt[id] = c.checked; st.limit = PAGE; render(); });
        lab.appendChild(c); if (id === 'rgb') lab.appendChild(el('span', 'pcb-rgb pcb-rgb--sm', 'RGB')); lab.appendChild(document.createTextNode(' ' + label + ' ')); lab.appendChild(el('span', 'muted', '(' + n + ')'));
        fr.appendChild(lab);
      }
      sec.appendChild(fr);
      for (const [id, , fn] of FILTERS) if (st.filt[id]) shown = shown.filter((x) => fn(x.p) || isSel(k, x.p));
    }
    const rank = { ok: 0, check: 1, no: 2 };
    shown.sort((a, b) => (isSel(k, b.p) - isSel(k, a.p)) || (rank[a.f[0]] - rank[b.f[0]]) || ((a.p.price || 0) - (b.p.price || 0)));
    const fl = el('div', 'pcb-filters');
    if (hiddenNo || st.showAll) {
      fl.appendChild(el('span', null, st.showAll ? 'Showing every part.' : 'Showing parts that fit what’s chosen (' + hiddenNo + ' hidden).'));
      const lab = el('label', 'pcb-chk'); const c2 = el('input'); c2.type = 'checkbox'; c2.checked = st.showAll; c2.addEventListener('change', () => { st.showAll = c2.checked; render(); }); lab.append(c2, document.createTextNode(" Show parts that won't fit")); fl.appendChild(lab);
    }
    if (k === 'gpu') { const lab = el('label', 'pcb-chk'); const c3 = el('input'); c3.type = 'checkbox'; c3.id = 'pcbProCards'; c3.checked = st.proCards; c3.addEventListener('change', () => { st.proCards = c3.checked; render(); }); lab.append(c3, document.createTextNode(' Professional cards')); fl.appendChild(lab); }
    if (fl.childNodes.length) sec.appendChild(fl);

    const list = el('div', k === 'case' ? 'pcb-gal' : 'pcb-list');
    // The part in the build always comes first; the "none / built-in / boxed" option next.
    let rows = shown.map((x) => ({ p: x.p, f: x.f }));
    if (virtual && !words.length) {
      const vf = E().fit(k, virtual, st.sel); const vChosen = isSel(k, virtual);
      if (vf[0] !== 'no' || st.showAll || vChosen) rows.splice(vChosen ? 0 : (rows[0] && isSel(k, rows[0].p) ? 1 : 0), 0, { p: virtual, f: vf });
    }
    if (st.loading[k] && !shown.length) list.appendChild(el('div', 'muted pcb-pad', st.view === 'customer' ? 'Loading parts…' : 'Loading Target stock…'));
    else if (!rows.length) list.appendChild(el('div', 'muted pcb-pad', words.length || Object.values(st.filt).some(Boolean) ? 'Nothing matches. Try fewer filters or another search.' : 'Nothing in stock for this part type right now.'));
    const groups = groupRows(k, rows);
    const zlist = rows.filter((x) => !x.p.virtual).map((x) => ({ k, p: x.p }));
    let count = 0;
    for (const g of groups) {
      if (g.label && g.rows.length) list.appendChild(el('div', 'pcb-grp', g.label));
      for (const x of g.rows) {
        if (count >= st.limit && !isSel(k, x.p)) continue;
        count++;
        const zi = zlist.findIndex((z) => z.p.code === x.p.code);
        list.appendChild(k === 'case' ? caseCard(x.p, x.f, zlist, zi) : prodRow(k, x.p, x.f, zlist, zi, x.note));
      }
    }
    sec.appendChild(list);
    if (rows.length > count) sec.appendChild(btn('btn btn--ghost pcb-more', 'Show ' + Math.min(PAGE, rows.length - count) + ' more of ' + (rows.length - count), null, () => { st.limit += PAGE; render(); }));
    return sec;
  }
  // Groups: graphics cards by better/cheaper than the chosen one; boards by
  // whether they take the memory already chosen.
  function groupRows(k, rows) {
    const chosen = rows.filter((x) => isSel(k, x.p)); const rest = rows.filter((x) => !isSel(k, x.p));
    const cur = st.sel[k];
    if (k === 'gpu' && cur && st.sel.cpu && rest.length > 6) {
      const T = st.tgt; const D_ = D();
      const fpsOf = (p) => { if (!T.games.length) return (p.virtual ? st.sel.cpu.s.igpuIndex : p.s.index) || 0; const w = E().worst(st.sel.cpu, p, T, D_); return w ? w.fps : 0; };
      const base = fpsOf(cur); const curPrice = sell('gpu', cur);
      const fits = rest.filter((x) => x.f[0] !== 'no' && !x.p.virtual);
      const better = fits.filter((x) => fpsOf(x.p) > base * 1.08).sort((a, b) => sell('gpu', a.p) - sell('gpu', b.p)).slice(0, 2);
      const cheaper = fits.filter((x) => sell('gpu', x.p) < curPrice && !better.includes(x)).sort((a, b) => fpsOf(b.p) - fpsOf(a.p)).slice(0, 2);
      const used = new Set([...better, ...cheaper]);
      const others = rest.filter((x) => !used.has(x));
      return [{ label: chosen.length ? 'In this build' : '', rows: chosen }, { label: 'Faster', rows: better }, { label: 'Cheaper', rows: cheaper }, { label: others.length ? 'All cards that fit · ' + others.length : '', rows: others }];
    }
    if (k === 'mb' && st.sel.mem && st.sel.mem.s && st.sel.mem.s.ddr) {
      const ddr = st.sel.mem.s.ddr;
      const same = rest.filter((x) => !x.p.s.ddr || x.p.s.ddr === ddr); const other = rest.filter((x) => x.p.s.ddr && x.p.s.ddr !== ddr);
      other.forEach((x) => { x.note = 'Takes ' + x.p.s.ddr + ': the memory would change too'; });
      return [{ label: chosen.length ? 'In this build' : '', rows: chosen }, { label: 'Works with your ' + ddr + ' memory', rows: same }, { label: other.length ? 'Needs different memory' : '', rows: other }];
    }
    return [{ label: '', rows: chosen.concat(rest) }];
  }
  function chooseBtn(k, p, f, chosen) {
    const noFit = f[0] === 'no' && !chosen;
    const b = el('button', 'btn btn--sm pcb-choose' + (chosen ? ' pcb-chosen-btn' : noFit ? '' : ' btn--primary'), chosen ? '✓ In this build' : noFit ? "Won't fit" : 'Choose'); b.type = 'button';
    b.setAttribute('data-fk', 'choose-' + k + '-' + p.code);
    b.setAttribute('aria-label', (chosen ? 'Chosen: ' : noFit ? "Won't fit: " : 'Choose ') + say(k, p) + (p.virtual ? '' : ', ' + gbp(sell(k, p))));
    if (chosen || noFit) b.setAttribute('aria-disabled', 'true');
    if (noFit) b.title = f[1] || "Won't fit with the parts already chosen";
    b.addEventListener('click', () => { if (chosen || noFit) return; setPart(k, p, true); render(); });
    return b;
  }
  function deltaChip(k, p) {
    const cur = st.sel[k]; if (!cur || isSel(k, p)) return null;
    if ((!p.virtual && !(p.price > 0)) || (!cur.virtual && !(cur.price > 0))) return null; // no price listed: no difference to show
    const d = sell(k, p) - sell(k, cur); if (Math.abs(d) < 0.5) return el('span', 'pcb-chip', 'same price');
    return el('span', 'pcb-chip', (d > 0 ? '+' : '−') + gbp0(d));
  }
  // ---------- what the price difference buys ----------
  // Under each part that isn't in the build: the change in customer price, what
  // the listing says you gain or lose, and what that means for this build.
  // The wording comes from the engine (compare); nothing here shows trade prices.
  let altCache = null;
  function altsFor(k) {
    if (altCache && altCache.k === k) return altCache.list;
    const list = (st.cat[k] || []).filter((p) => p.stock > 0 && p.price > 0 && (k !== 'gpu' || st.proCards || !p.s.workstation) && E().fit(k, p, st.sel)[0] !== 'no');
    altCache = { k, list }; return list;
  }
  function fpsPair(x) {
    const s = el('span', null, x.game + ': ' + x.from + ' ');
    const arrow = el('span', null, '→'); arrow.setAttribute('aria-hidden', 'true'); s.appendChild(arrow);
    s.appendChild(el('span', 'tm-sr-only', ' to ')); s.appendChild(document.createTextNode(' '));
    s.appendChild(el('b', x.tone === 'up' ? 'pcb-cmp__up' : x.tone === 'down' ? 'pcb-cmp__down' : null, x.to + ' fps'));
    return s;
  }
  function cmpBlock(k, p, f, compact) {
    if (!st.sel[k] || isSel(k, p) || f[0] === 'no') return null;
    let c = null;
    try { c = E().compare(k, p, st.sel, st.tgt, D(), st.settings, { alts: altsFor(k) }); } catch (e) { c = null; }
    if (!c) return null;
    const box = el('div', 'pcb-cmp' + (compact ? ' pcb-cmp--sm' : ''));
    const head = el('div', 'pcb-cmp__head');
    head.appendChild(el('span', 'pcb-cmp__delta', Math.abs(c.delta) < 0.5 ? 'Same price' : (c.delta > 0 ? '+' : '−') + gbp0(c.delta)));
    head.appendChild(el('span', 'pcb-cmp__vs', c.vs));
    head.appendChild(el('span', 'pcb-pill pcb-pill--' + c.verdict.tone, c.verdict.text));
    box.appendChild(head);
    const dl = el('dl', 'pcb-cmp__dl');
    dl.appendChild(el('dt', null, c.specLabel));
    const dd = el('dd');
    c.spec.forEach((x, i) => {
      if (i) dd.appendChild(document.createTextNode(' · '));
      const it = el('span', 'pcb-cmp__item');
      if (x.tone) it.appendChild(el('span', 'tm-sr-only', x.tone === 'up' ? 'Better: ' : 'Worse: '));
      it.appendChild(el('span', x.tone === 'up' ? 'pcb-cmp__up' : x.tone === 'down' ? 'pcb-cmp__down' : null, x.text));
      if (x.note) it.appendChild(document.createTextNode(' ' + x.note));
      dd.appendChild(it);
    });
    dl.appendChild(dd);
    if (c.fps.length || c.lines.length) {
      dl.appendChild(el('dt', null, 'In use'));
      const use = el('dd');
      if (c.fps.length) {
        const row = el('div', 'pcb-cmp__fps'); c.fps.forEach((x) => row.appendChild(fpsPair(x)));
        if (c.more) row.appendChild(el('span', 'pcb-cmp__dim', '+' + c.more + ' more game' + (c.more === 1 ? '' : 's')));
        use.appendChild(row);
      }
      for (const l of c.lines) { const d = el('div', l.dim ? 'pcb-cmp__dim' : null); if (l.lead) { d.appendChild(el('b', null, l.lead)); d.appendChild(document.createTextNode(' ')); } d.appendChild(document.createTextNode(l.text)); use.appendChild(d); }
      dl.appendChild(use);
    }
    box.appendChild(dl);
    return box;
  }
  // The graphics in the build: its frame rates at the chosen settings.
  function nowLine() {
    const n = E().nowFps(st.sel, st.tgt, D()); if (!n) return null;
    return el('div', 'pcb-cmp__now', n.lead + ': ' + n.items.map((x) => x.game + ': ' + x.fps + ' fps').join(' · ') + (n.more ? ' · +' + n.more + ' more' : ''));
  }
  function prodRow(k, p, f, zlist, zi, note) {
    const chosen = isSel(k, p);
    const r = el('div', 'pcb-prod' + (f[0] === 'no' && !chosen ? ' pcb-prod--off' : '') + (chosen ? ' pcb-prod--on' : '') + (k === 'mb' ? ' pcb-prod--mb' : ''));
    r.appendChild(photo(p, 'pcb-tile--row', k, p.virtual ? null : zlist, zi, 'pick'));
    const t = el('div', 'pcb-prod__t'); if (chosen) t.appendChild(el('div', 'pcb-chosen-lbl', 'In this build'));
    const n = nm(k, p);
    t.appendChild(el('div', 'pcb-prod__title', n.name));
    if (n.brand && !p.virtual) t.appendChild(el('div', 'pcb-prod__brand', n.brand));
    if (!p.virtual) { const code = el('div', 'pcb-prod__code tradeonly', p.code + ' · ' + (p.stock > 0 ? p.stock + ' in stock' : 'out of stock')); code.title = p.title; t.appendChild(code); }
    if (note) t.appendChild(el('div', 'pcb-warnT pcb-prod__note', note));
    r.appendChild(t);
    if (k === 'mb' && !p.virtual) {
      const dl = el('dl', 'pcb-mbs');
      for (const [a, b] of specs(k, p).filter(([a]) => a !== 'Chipset' && a !== 'Graphics slot')) { const d = el('div'); d.append(el('dt', null, a), el('dd', /^(No|Not listed)$/.test(b) ? 'muted' : null, b)); dl.appendChild(d); }
      r.appendChild(dl);
    }
    const pr = el('div', 'pcb-prod__price');
    if (p.virtual) pr.appendChild(el('b', null, '—'));
    else { pr.appendChild(el('b', null, gbp(sell(k, p)))); pr.appendChild(el('span', 'tradeonly pcb-trade', 'trade ' + gbp(p.price))); }
    r.appendChild(pr);
    r.appendChild(chooseBtn(k, p, f, chosen));
    const why = el('div', 'pcb-why2 pcb-fit--' + f[0]); why.appendChild(ico(FIT_ICON[f[0]], 'tm-ico--sm')); why.appendChild(document.createTextNode(' ' + FIT_WORD[f[0]] + (f[1] ? ' · ' + f[1] : '')));
    const cmp = cmpBlock(k, p, f); const now = !cmp && chosen && k === 'gpu' ? nowLine() : null;
    if (k === 'gpu' && !cmp && !now && st.tgt.games.length && st.sel.cpu && f[0] !== 'no') { const w = E().worst(st.sel.cpu, p, st.tgt, D()); if (w) { const g = D().GAMES[w.game].name; const s = el('span', 'pcb-fpschip pcb-fit--' + (!w.fps ? 'none' : w.fps >= st.tgt.fps ? 'ok' : w.fps >= st.tgt.fps * 0.75 ? 'check' : 'no'), !w.fps ? ' · no frame-rate estimate for this card' : ' · about ' + w.fps + ' fps in ' + g + (w.fps < st.tgt.fps * 0.75 ? ' (well short of ' + st.tgt.fps + ')' : '')); why.appendChild(s); } }
    if (k !== 'mb' && k !== 'gpu' && !p.virtual) { const fitTxt = (f[1] || '').toLowerCase(); const sp = specs(k, p).slice(0, 3).map(([a, b]) => (k === 'cpu' && a === 'Cores' ? b + ' cores' : b)).filter((b) => !/^(None|No)$/.test(b) && !fitTxt.includes(String(b).toLowerCase())); if (sp.length) why.appendChild(el('span', 'pcb-spec', ' · ' + sp.join(' · '))); }
    const dc = cmp ? null : deltaChip(k, p); if (dc) why.appendChild(dc);
    r.appendChild(why);
    if (now) r.appendChild(now);
    if (cmp) r.appendChild(cmp);
    return r;
  }
  function caseCard(p, f, zlist, zi) {
    const k = 'case'; const chosen = isSel(k, p);
    const c = el('div', 'pcb-prod pcb-gcard' + (chosen ? ' pcb-prod--on' : '') + (f[0] === 'no' && !chosen ? ' pcb-prod--off' : ''));
    if (chosen) c.appendChild(el('div', 'pcb-chosen-lbl pcb-gcard__in', 'In this build'));
    const ph = el('div', 'pcb-gcard__ph'); ph.appendChild(photo(p, 'pcb-tile--gal', k, p.virtual ? null : zlist, zi, 'pick'));
    if (p.s && p.s.rgb) { const b = el('span', 'pcb-rgb', p.s.argb ? 'ARGB' : 'RGB'); b.title = (p.s.argb ? 'ARGB' : 'RGB') + ' lighting'; ph.appendChild(b); }
    c.appendChild(ph);
    const body = el('div', 'pcb-gcard__body'); const n = nm(k, p); body.appendChild(el('b', 'pcb-prod__title', n.brand || n.name));
    const dl = el('dl', 'pcb-cs');
    for (const [a, b] of specs(k, p).filter(([a]) => ['Size', 'Fans fitted', 'Front USB-C', 'Side panel', 'Graphics card up to'].includes(a))) { dl.append(el('dt', null, a), el('dd', b === 'Yes' ? 'pcb-good' : (b === 'No' || b === 'Not stated') ? 'muted' : null, b === 'Yes' ? '✓ Yes' : b)); }
    body.appendChild(dl);
    const why = el('div', 'pcb-why2 pcb-fit--' + f[0]); why.appendChild(ico(FIT_ICON[f[0]], 'tm-ico--sm')); why.appendChild(document.createTextNode(' ' + FIT_WORD[f[0]] + (f[1] ? ' · ' + f[1] : ''))); body.appendChild(why);
    const cmp = cmpBlock(k, p, f, true); if (cmp) body.appendChild(cmp);
    if (!p.virtual) { const code = el('div', 'pcb-prod__code tradeonly', p.code + ' · ' + (p.stock > 0 ? p.stock + ' in stock' : 'out of stock')); code.title = p.title; body.appendChild(code); }
    c.appendChild(body);
    const foot = el('div', 'pcb-gcard__foot'); const pr = el('div', 'pcb-prod__price'); pr.appendChild(el('b', null, gbp(sell(k, p)))); pr.appendChild(el('span', 'tradeonly pcb-trade', 'trade ' + gbp(p.price))); const dc = cmp ? null : deltaChip(k, p); if (dc) pr.appendChild(dc);
    foot.appendChild(pr); foot.appendChild(chooseBtn(k, p, f, chosen)); c.appendChild(foot);
    return c;
  }

  // Customer view: what the customer sees at the counter.
  function customerPanel() {
    const D_ = D(); const T = st.tgt; const pr = E().price(st.sel, st.settings);
    const sec = el('section', 'pcb-card pcb-cv'); sec.setAttribute('aria-label', 'Your PC');
    const left = el('div'); left.appendChild(el('h2', 'pcb-cv__t', T.games.length ? 'Your gaming PC' : 'Your new PC'));
    const grid = el('div', 'pcb-cvgrid');
    const zl = E().SLOTS.filter((k) => st.sel[k] && !st.sel[k].virtual && k !== 'os').map((k) => ({ k, p: st.sel[k] }));
    zl.forEach((x, i) => { const c = el('div', 'pcb-cvi'); c.appendChild(photo(x.p, 'pcb-tile--cv', x.k, zl, i, 'cv')); c.appendChild(el('div', 'pcb-cvi__k', SLOT_META[x.k].name)); c.appendChild(el('div', 'pcb-cvi__n', nm(x.k, x.p).name)); grid.appendChild(c); });
    left.appendChild(grid); sec.appendChild(left);
    const right = el('div', 'pcb-cv__side');
    right.appendChild(el('div', 'muted', 'Price, built and tested'));
    right.appendChild(el('div', 'pcb-cv__price', gbp(pr.total)));
    right.appendChild(el('div', 'muted pcb-hint', (st.sel.os && !st.sel.os.virtual ? 'Includes ' + nm('os', st.sel.os).name + ', setup' : 'Includes setup') + (pr.incVat ? ' and VAT' : ' (ex VAT)')));
    if (T.games.length) {
      right.appendChild(el('div', 'pcb-cv__h', 'How games will run (' + RES[T.res] + ', ' + SETN[T.set] + ')'));
      const top = Math.max(T.fps * 2.5, ...T.games.map((g) => E().estFps(st.sel.cpu, st.sel.gpu, g, T, D_).fps || 0));
      const fl = el('div', 'pcb-cvfps');
      for (const g of T.games) {
        const e = E().estFps(st.sel.cpu, st.sel.gpu, g, T, D_);
        fl.appendChild(el('span', null, D_.GAMES[g].name)); fl.appendChild(el('b', null, e.fps ? 'about ' + e.fps + ' fps' : 'no estimate'));
        const bar = el('span', 'pcb-cvbar'); const i = el('i', e.fps >= T.fps ? 'pcb-bar--ok' : e.fps >= T.fps * 0.75 ? 'pcb-bar--short' : 'pcb-bar--bad'); i.style.width = Math.min(100, Math.round((e.fps || 0) / top * 100)) + '%'; const m = el('s'); m.style.left = Math.round(T.fps / top * 100) + '%'; bar.append(i, m); fl.appendChild(bar);
      }
      right.appendChild(fl);
      right.appendChild(el('p', 'muted pcb-hint', 'The line marks ' + T.fps + ' fps' + (T.fps === 60 ? ', smooth play' : '') + '. Estimates from published benchmarks.'));
    }
    const u = E().upgradeOf(st.sel, D_); const good = u.notes.filter(([c]) => c === 'ok').map(([, t]) => t);
    if (good.length) { right.appendChild(el('div', 'pcb-cv__h', 'Room to grow')); right.appendChild(el('p', 'muted pcb-hint', good.join('. ') + '.')); }
    sec.appendChild(right);
    return sec;
  }

  // Price, profit, power, upgradability, checks, actions
  function sidePanel() {
    const sec = el('aside', 'pcb-card pcb-side'); sec.setAttribute('aria-label', 'Price and checks');
    const pr = E().price(st.sel, st.settings);
    sec.appendChild(el('h3', 'pcb-sub', 'Price'));
    const rows = el('div', 'pcb-rows');
    const row = (a, b, cls) => { const d = el('div', cls || null); d.append(el('span', 'muted', a), el('span', null, b)); rows.appendChild(d); };
    row('Parts', gbp(pr.parts)); row('trade ' + gbp(pr.trade) + ' + markup per part type', '', 'tradeonly pcb-hint');
    row(st.sel.os && !st.sel.os.virtual ? 'Build, test and Windows setup' : 'Build and test', gbp(pr.fee)); if (pr.incVat) row('Includes VAT of', gbp(pr.vat), 'pcb-hint');
    sec.appendChild(rows);
    const tot = el('div', 'pcb-total'); tot.append(el('small', null, 'Customer price'), el('span', null, gbp(pr.total))); sec.appendChild(tot);
    sec.appendChild(el('div', 'tradeonly pcb-margin', 'Gross margin ' + gbp(pr.margin)));
    sec.appendChild(profitPanel());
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
    const q = btn('btn btn--primary', st.view === 'customer' ? 'Save quote' : tk ? 'Save quote to ticket #' + tk.number : 'Save quote to Syncro ticket', null, (e) => saveQuote(e.currentTarget)); q.disabled = !complete; acts.appendChild(q);
    if (window.TMPcbBuilds && window.TMPcbBuilds.sideButtons) window.TMPcbBuilds.sideButtons(acts, complete);
    const target = st.settings.whoBuilds === 'target';
    const bk = btn('btn tradeonly', 'Put parts in my Target basket', null, (e) => toBasket(e.currentTarget)); bk.disabled = !complete;
    const tb = btn('btn tradeonly' + (target ? ' btn--primary' : ''), 'Ask Target to build it', null, askTarget); tb.disabled = !complete;
    if (target) { acts.appendChild(tb); acts.appendChild(bk); } else { acts.appendChild(bk); acts.appendChild(tb); }
    sec.appendChild(acts);
    if (!complete) sec.appendChild(el('div', 'pcb-hint pcb-why-blocked', missing.length ? 'To save or order, choose: ' + missing.map((k) => SLOT_META[k].name.toLowerCase()).join(', ') + '.' : 'To save or order, fix what won’t fit: ' + blocked.map(([k, f]) => SLOT_META[k].name + ' (' + f[1] + ')').join('; ') + '.'));
    const when = st.ts ? new Date(st.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    if (st.view === 'customer') sec.appendChild(el('div', 'pcb-hint', (when ? 'Stock and prices as of ' + when + (st.stale ? ' (saved copy)' : '') + '. ' : '') + 'Prices and stock are re-checked when the quote is saved.'));
    else sec.appendChild(el('div', 'pcb-hint', (when ? 'Target stock and prices as of ' + when + (st.stale ? ' (saved copy, Target unreachable)' : '') + '. ' : '') + 'Prices and stock are re-checked with Target when the quote is saved.'));
    return sec;
  }
  // Profit check: what the shop keeps after costs. Trade view only.
  function profitPanel() {
    const box = el('div', 'pcb-profit tradeonly');
    box.appendChild(el('h3', 'pcb-sub', 'Who builds it'));
    const seg = el('div', 'seg pcb-tier pcb-who'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Who builds it');
    for (const [k, label] of [['us', 'We build it'], ['target', 'Target builds it']]) {
      const b = el('button', null, label); b.type = 'button'; b.setAttribute('data-fk', 'who-' + k); b.setAttribute('aria-pressed', String((st.settings.whoBuilds || 'us') === k));
      b.addEventListener('click', async () => { if ((st.settings.whoBuilds || 'us') === k) return; st.settings.whoBuilds = k; render(); try { await window.pcb.saveSettings({ whoBuilds: k }); } catch (e) { /* kept for this session */ } });
      seg.appendChild(b);
    }
    box.appendChild(seg);
    if (!st.sel.cpu) return box;
    const p = E().profit(st.sel, st.settings);
    const list = el('div', 'pcb-rows pcb-profit__rows');
    const line = (a, b, cls) => { const d = el('div', cls || null); d.append(el('span', 'muted', a), el('span', null, b)); list.appendChild(d); };
    line('Price ex VAT', gbp(p.net));
    for (const [a, b] of p.lines) line(a, '−' + gbp(b));
    box.appendChild(list);
    const keep = el('div', 'pcb-profit__keep ' + (p.loss ? 'pcb-fit--no' : p.thin ? 'pcb-fit--check' : 'pcb-fit--ok'));
    keep.appendChild(ico(p.loss ? 'xCircle' : p.thin ? 'alert' : 'checkCircle', 'tm-ico--sm'));
    keep.appendChild(el('span', null, (p.loss ? 'This quote loses ' + gbp(-p.profit) : 'You keep ' + gbp(p.profit) + ' (' + p.pct + '%)') + (p.thin && !p.loss ? ': thin' : '')));
    box.appendChild(keep);
    if (p.loss) box.appendChild(el('div', 'pcb-hint', 'Raise the markup or build fee in PC Builder settings before quoting.'));
    return box;
  }

  // Settings (tech view only)
  function settingsPanel() {
    const s = st.settings; const sec = el('section', 'pcb-card pcb-settings'); sec.setAttribute('aria-label', 'PC Builder settings');
    sec.appendChild(el('h3', 'pcb-sub', 'Target account'));
    const kr = el('div', 'pcb-row pcb-keyrow');
    kr.appendChild(el('span', s.hasKeys ? 'pcb-keyok' : 'muted', s.hasKeys ? 'Target keys saved.' : 'No Target keys yet.'));
    kr.appendChild(btn('btn btn--ghost btn--sm', s.hasKeys ? 'Change keys in Settings' : 'Add keys in Settings', null, () => { if (window.tmOpenSupplierAccounts) window.tmOpenSupplierAccounts('#acctTgtAccount'); }));
    sec.appendChild(kr);
    sec.appendChild(el('h3', 'pcb-sub', 'Markup on Target’s trade price'));
    sec.appendChild(el('p', 'muted pcb-hint', 'Defaults from UK trade research: thin on processors and graphics, which customers price-check; more on cases, coolers and power supplies. A warning shows under 4%.'));
    const tw = el('div', 'pcb-mkwrap'); const tbl = el('table', 'pcb-mktab'); const thead = el('thead'); const hr = el('tr'); ['Part', 'Markup', 'Typical UK range'].forEach((h) => hr.appendChild(el('th', null, h))); thead.appendChild(hr); tbl.appendChild(thead);
    const tb = el('tbody'); const mk = {};
    for (const k of E().SLOTS) {
      const tr = el('tr'); tr.appendChild(el('td', null, SLOT_META[k].name));
      const td = el('td'); const i = el('input'); i.type = 'number'; i.min = 0; i.max = 200; i.step = 0.5; i.id = 'pcbMk-' + k; i.value = E().markupFor(k, s); i.setAttribute('aria-label', SLOT_META[k].name + ' markup %');
      const warn = el('span', 'pcb-warnT pcb-mkwarn', ''); const chk = () => { warn.textContent = (+i.value) < 4 ? ' under 4%' : ''; }; i.addEventListener('input', chk); chk();
      td.append(i, document.createTextNode(' %'), warn); tr.appendChild(td); tr.appendChild(el('td', 'muted', MARKUP_RANGE[k])); tb.appendChild(tr); mk[k] = i;
    }
    tbl.appendChild(tb); tw.appendChild(tbl); sec.appendChild(tw);
    const g = el('div', 'pcb-setgrid');
    const field = (id, label, value, type, attrs) => { const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = id; const i = el('input'); i.id = id; i.type = type || 'text'; i.value = value == null ? '' : value; Object.assign(i, attrs || {}); f.append(l, i); g.appendChild(f); return i; };
    const fee = field('pcbFee', 'Build fee (£, ex VAT)', s.buildFee, 'number', { min: 0, max: 2000, step: 0.01 });
    const vf = el('label', 'pcb-chk'); const vat = el('input'); vat.type = 'checkbox'; vat.checked = s.includeVat !== false; vf.append(vat, document.createTextNode(' Show prices with 20% VAT')); g.appendChild(vf);
    sec.appendChild(g);
    sec.appendChild(el('h3', 'pcb-sub', 'Profit check'));
    const g3 = el('div', 'pcb-setgrid'); const pf = {};
    const pd = Object.assign({}, E().PROFIT_DEFAULTS, s);
    for (const [k, label, max, step] of [['cardFeePct', 'Card fees (%)', 10, 0.1], ['warrantyPct', 'Warranty allowance (% of parts)', 20, 0.1], ['targetBuildFee', 'Target build charge (£ per PC)', 500, 1], ['targetCarriage', 'Target delivery (£)', 100, 0.5], ['carriageFreeOver', 'Free Target delivery over (£ trade)', 5000, 10]]) {
      const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = 'pcbP-' + k; const i = el('input'); i.id = 'pcbP-' + k; i.type = 'number'; i.min = 0; i.max = max; i.step = step; i.value = pd[k]; f.append(l, i); g3.appendChild(f); pf[k] = i;
    }
    sec.appendChild(g3);
    sec.appendChild(el('h3', 'pcb-sub', 'Delivery address for Target baskets'));
    sec.appendChild(el('p', 'muted pcb-hint', 'Target needs an address to create a basket. It goes only to your own Target account.'));
    const g2 = el('div', 'pcb-setgrid'); const d = s.delivery || {}; const inputs = {};
    for (const [k, label] of [['contact', 'Contact name'], ['company', 'Company'], ['line1', 'Address line 1'], ['line2', 'Address line 2'], ['town', 'Town'], ['postcode', 'Postcode'], ['phone', 'Phone'], ['email', 'Email']]) {
      const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = 'pcbD' + k; const i = el('input'); i.id = 'pcbD' + k; i.value = d[k] || ''; i.maxLength = 60; f.append(l, i); g2.appendChild(f); inputs[k] = i;
    }
    sec.appendChild(g2);
    if (window.TMPcbBuilds && window.TMPcbBuilds.settingsFields) window.TMPcbBuilds.settingsFields(sec);
    const row = el('div', 'pcb-row');
    row.appendChild(btn('btn btn--primary btn--sm', 'Save settings', null, async () => {
      const delivery = {}; for (const k in inputs) delivery[k] = inputs[k].value.trim();
      const markups = {}; for (const k in mk) markups[k] = mk[k].value;
      const prof = {}; for (const k in pf) prof[k] = pf[k].value;
      const extra = window.TMPcbBuilds && window.TMPcbBuilds.settingsValues ? window.TMPcbBuilds.settingsValues() : {};
      try { const r = await window.pcb.saveSettings(Object.assign({ markups, buildFee: fee.value, includeVat: vat.checked, delivery }, prof, extra)); if (r && r.ok) { Object.assign(st.settings, r.data); st.showSettings = false; toast('PC Builder settings saved.'); render(); } else toast((r && r.error) || 'Could not save.'); } catch (e) { toast('Could not save.'); }
    }));
    row.appendChild(btn('btn btn--ghost btn--sm', 'Close', null, () => { st.showSettings = false; render(); }));
    sec.appendChild(row);
    return sec;
  }

  // ---------- photo viewer ----------
  let zoomState = null;
  function openZoom(list, idx, opener) {
    if (!list || !list.length) return;
    closeZoom(true);
    const ov = el('div', 'pcb-lb'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Photo viewer');
    ov.addEventListener('click', (e) => { if (e.target === ov) closeZoom(); });
    const onKey = (e) => {
      if (!zoomState) return;
      if (e.key === 'Escape') { e.preventDefault(); closeZoom(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return; e.preventDefault(); stepZoom(e.key === 'ArrowRight' ? 1 : -1); }
      else if (e.key === 'Tab') { const f = [...ov.querySelectorAll('button:not([disabled])')]; if (!f.length) return; const i = f.indexOf(document.activeElement); if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); } }
    };
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(ov);
    zoomState = { list, idx: Math.max(0, idx || 0), ov, opener, onKey };
    drawZoom(true);
  }
  function stepZoom(d) { if (!zoomState) return; const n = zoomState.list.length; zoomState.idx = (zoomState.idx + d + n) % n; drawZoom(false, true); }
  function closeZoom(silent) {
    if (!zoomState) return; const z = zoomState; zoomState = null; z.ov.remove(); document.removeEventListener('keydown', z.onKey, true);
    if (!silent) { const fk = z.opener && z.opener.getAttribute('data-fk'); const t = fk ? els.root.querySelector('[data-fk="' + CSS.escape(fk) + '"]') : null; if (t) t.focus(); else if (z.opener && document.contains(z.opener)) z.opener.focus(); }
  }
  // After the builder redraws (e.g. Choose from the viewer), keep the viewer in step.
  function refreshZoom() { if (zoomState && document.contains(zoomState.ov)) drawZoom(false, true); }
  function drawZoom(first, keepFocus) {
    const z = zoomState; const { k, p } = z.list[z.idx]; const ov = z.ov;
    const focusedKey = document.activeElement && ov.contains(document.activeElement) ? document.activeElement.getAttribute('data-zk') : null;
    ov.textContent = '';
    const box = el('div', 'pcb-lb__box');
    const close = btn('btn btn--sm pcb-lb__x', 'Close', null, () => closeZoom()); close.setAttribute('data-zk', 'close'); box.appendChild(close);
    const left = el('div', 'pcb-lb__left');
    const big = el('span', 'pcb-tile pcb-tile--lb'); const key = loadImg(p, true); const c = imgCache.get(key); const small = imgCache.get(p.code);
    const im = el('img'); im.alt = 'Photo: ' + String(p.title || '').slice(0, 80); im.setAttribute('data-pcb-img', key);
    const have = c && c !== 'pending' && c !== 'fail' ? c : (small && small !== 'pending' && small !== 'fail' ? small : null);
    if (have) im.src = have; else { im.hidden = true; big.appendChild(ico(SLOT_META[k].icon, 'pcb-ph-ico')); }
    if (c === 'fail' && !have) { big.appendChild(el('span', 'muted', 'No larger photo')); } else big.appendChild(im);
    left.appendChild(big);
    if (z.list.length > 1) {
      const th = el('div', 'pcb-lb__thumbs');
      z.list.forEach((x, i) => { const b = el('button', 'pcb-lb__th' + (i === z.idx ? ' pcb-lb__th--on' : '')); b.type = 'button'; b.setAttribute('aria-label', 'Show ' + say(x.k, x.p)); b.setAttribute('data-zk', 'th-' + i); if (i === z.idx) b.setAttribute('aria-current', 'true'); b.appendChild(photo(x.p, 'pcb-tile--th', x.k)); b.addEventListener('click', () => { z.idx = i; drawZoom(false); const t = ov.querySelector('[data-zk="th-' + i + '"]'); if (t) t.focus(); }); th.appendChild(b); });
      left.appendChild(th);
    }
    box.appendChild(left);
    const right = el('div', 'pcb-lb__right');
    right.appendChild(el('div', 'muted', SLOT_META[k].name + (z.list.length > 1 ? ' · ' + (z.idx + 1) + ' of ' + z.list.length : '')));
    const n = nm(k, p); const h = el('h3', 'pcb-lb__t', n.name); h.id = 'pcbLbTitle'; right.appendChild(h); ov.setAttribute('aria-labelledby', 'pcbLbTitle');
    if (n.brand) right.appendChild(el('div', 'muted', n.brand));
    const dl = el('dl', 'pcb-cs pcb-lb__spec'); for (const [a, b] of specs(k, p)) dl.append(el('dt', null, a), el('dd', null, b)); right.appendChild(dl);
    right.appendChild(el('p', 'muted pcb-hint', p.title));
    const foot = el('div', 'pcb-row'); foot.appendChild(el('b', 'pcb-lb__price', gbp(sell(k, p))));
    const f = E().fit(k, p, st.sel); const chosen = isSel(k, p);
    const cb = chooseBtn(k, p, f, chosen); cb.setAttribute('data-zk', 'choose'); foot.appendChild(cb);
    right.appendChild(foot);
    if (z.list.length > 1) right.appendChild(el('p', 'muted pcb-hint', '← → to step through. Esc to close.'));
    // Announce the new part when stepping, since focus stays on the same control.
    const live = el('div', 'tm-sr-only'); live.setAttribute('aria-live', 'polite'); right.appendChild(live);
    if (!first) setTimeout(() => { live.textContent = say(k, p) + ', ' + (z.idx + 1) + ' of ' + z.list.length + ', ' + gbp(sell(k, p)); }, 60);
    box.appendChild(right);
    ov.appendChild(box);
    // Keep focus inside the viewer across redraws (arrow keys, thumbnails, Choose).
    const t = !first && focusedKey ? ov.querySelector('[data-zk="' + focusedKey + '"]') : null;
    (t || close).focus();
    void keepFocus;
  }

  // ---------- summary text (copy) ----------
  function summaryText(withCodes) {
    const D_ = D(); const T = st.tgt; const pr = E().price(st.sel, st.settings);
    const lines = ['PC build: ' + D_.TIERS[T.tier].name + (T.games.length ? ' for ' + listJoin(T.games.map((k) => D_.GAMES[k].name)) + ' (' + RES[T.res] + ' ' + SETN[T.set] + ', aim ' + T.fps + ' fps)' : (T.uses.length ? ' for ' + T.uses.map((u) => D_.USES[u] && D_.USES[u].name).filter(Boolean).join(', ') : '')), ''];
    for (const k of E().SLOTS) { const p = st.sel[k]; if (!p) continue; const n = nm(k, p); lines.push(SLOT_META[k].name + ': ' + n.name + (n.brand && !p.virtual ? ' (' + n.brand + ')' : '') + (withCodes && !p.virtual ? ' [' + p.code + ']' : '')); }
    lines.push('');
    if (T.games.length && st.sel.cpu) lines.push('Estimated fps at ' + RES[T.res] + ' ' + SETN[T.set] + ': ' + T.games.map((k) => D_.GAMES[k].name + ' about ' + E().estFps(st.sel.cpu, st.sel.gpu, k, T, D_).fps).join(', '));
    const psu = st.sel.psu; lines.push('Power: about ' + E().powerNeed(st.sel) + ' W load' + (psu && psu.s && psu.s.watts ? ' on a ' + psu.s.watts + ' W supply' : ''));
    const u = E().upgradeOf(st.sel, D_); lines.push('Upgradability: ' + u.score + ' of 5 (' + u.notes.map(([, t]) => t).join('; ') + ')');
    const ch = E().checks(st.sel); if (ch.length) lines.push('To check: ' + ch.map(([k, f]) => SLOT_META[k].name + ': ' + f[1]).join('; '));
    lines.push('Price: ' + gbp(pr.total) + (pr.incVat ? ' inc VAT' : ' ex VAT') + ', built and tested' + (st.sel.os && !st.sel.os.virtual ? ', Windows installed' : ''));
    return lines.join('\n');
  }
  async function copySummary() {
    const ok = window.tmCopy ? await window.tmCopy(summaryText(false)) : false;
    toast(ok ? 'Build summary copied. Paste it into an AI chat, an email or a message.' : 'Couldn’t copy the summary.');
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
      if (x.price != null && Math.abs(x.price - p.price) >= 0.01) {
        // Customer view never shows a trade price, including in this dialog.
        const was = p.price; p.price = x.price;
        changes.push(SLOT_META[k].name + (st.view === 'customer' ? ': price is now ' + gbp(sell(k, p)) : ': trade price ' + gbp(was) + ' → ' + gbp(x.price)));
      }
      if (x.stock !== p.stock) { if (x.stock <= 0 && p.stock > 0) changes.push(SLOT_META[k].name + ': now out of stock'); p.stock = x.stock; }
    }
    return { ok: true, changes };
  }
  function quoteHtml() {
    const pr = E().price(st.sel, st.settings); const D_ = D(); const T = st.tgt;
    let h = '<p><strong>PC build quote</strong> (' + esc(D_.TIERS[T.tier].name) + ')</p><table style="border-collapse:collapse;font-size:13px"><tr><th align="left">Part</th><th align="left">Target code</th><th align="right">Price</th></tr>';
    for (const k of E().SLOTS) { const p = st.sel[k]; if (!p) continue; h += '<tr><td style="padding:2px 10px 2px 0">' + esc(SLOT_META[k].name) + ': ' + esc(p.title) + '</td><td style="padding:2px 10px 2px 0">' + esc(p.virtual ? '' : p.code) + '</td><td align="right">' + (p.virtual ? '' : esc(gbp(sell(k, p)))) + '</td></tr>'; }
    h += '<tr><td>Build, test and Windows setup</td><td></td><td align="right">' + esc(gbp(pr.fee)) + '</td></tr></table>';
    h += '<p><strong>Customer price: ' + esc(gbp(pr.total)) + '</strong>' + (st.settings.includeVat === false ? ' ex VAT' : ' inc VAT') + '</p>';
    if (T.games.length && st.sel.cpu) h += '<p>Estimated frame rates at ' + esc(RES[T.res] + ' ' + SETN[T.set]) + ': ' + T.games.map((k) => esc(D_.GAMES[k].name) + ' about ' + E().estFps(st.sel.cpu, st.sel.gpu, k, T, D_).fps + ' fps').join(', ') + '.</p>';
    const u = E().upgradeOf(st.sel, D_); h += '<p>Upgradability: ' + u.score + ' of 5. ' + u.notes.map(([, t]) => esc(t)).join('; ') + '.</p>';
    const ch = E().checks(st.sel); if (ch.length) h += '<p>To check before ordering: ' + ch.map(([k, f]) => esc(SLOT_META[k].name + ': ' + f[1])).join('; ') + '.</p>';
    const pf = E().profit(st.sel, st.settings);
    h += '<p style="color:#666">Trade cost ' + esc(gbp(pr.trade)) + ', margin ' + esc(gbp(pr.margin)) + '; after card fees, warranty and Target charges we keep ' + esc(gbp(pf.profit)) + (st.settings.whoBuilds === 'target' ? ' (Target builds it)' : '') + ' (private note).</p>';
    return h;
  }
  async function saveQuote(b) {
    if (!window.tmSyncroPost) { toast('Syncro isn’t available.'); return; }
    // Check for a ticket before asking Target anything.
    const tk = window.activeTicket && window.activeTicket.get && window.activeTicket.get();
    if (!tk) { toast('Load a ticket in the top bar first.'); return; }
    // The quote goes to the ticket the button named. If the top bar changed
    // while Target was checked (or a question was open), nothing is posted.
    const sameTicket = () => {
      const now = window.activeTicket && window.activeTicket.get && window.activeTicket.get();
      if (now && String(now.id) === String(tk.id)) return true;
      toast('The ticket changed while prices were checked, so nothing was posted. Press Save quote again.');
      return false;
    };
    const cust = st.view === 'customer'; // the customer can see the screen: no supplier name, no trade prices
    const label = b.textContent; b.disabled = true; b.textContent = cust ? 'Checking prices…' : 'Checking with Target…';
    let chk; try { chk = await recheck(); } catch (e) { chk = { ok: false, error: 'Could not re-check with Target.' }; }
    b.disabled = false; b.textContent = label;
    if (chk.ok && chk.changes.length) { render(); const go = window.tmConfirm ? await window.tmConfirm({ title: cust ? 'Prices or stock changed' : 'Target prices or stock changed', message: chk.changes.join('\n') + '\n\nThe quote has been updated. Post it to the ticket?' }) : true; if (!go) return; }
    else if (!chk.ok) { const go = window.tmConfirm ? await window.tmConfirm({ title: cust ? 'Couldn’t re-check prices' : 'Couldn’t re-check with Target', message: (cust ? 'The latest prices could not be checked.' : chk.error) + ' Post the quote with the prices shown?' }) : true; if (!go) return; }
    if (!sameTicket()) return;
    window.tmSyncroPost(b, 'TM Toolset — PC build quote', quoteHtml());
    if (window.TMPcbBuilds && window.TMPcbBuilds.record) window.TMPcbBuilds.record('quoted');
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
  // True while the message on screen is the one written when a saved build was opened.
  const isBuildMsg = () => !!st.msg && st.msg === st.buildMsg;
  function dropBuildMsg() { if (isBuildMsg()) st.msg = ''; st.buildMsg = ''; }
  function syncViewButtons() {
    if (els.vTech) els.vTech.setAttribute('aria-pressed', String(st.view === 'tech'));
    if (els.vCust) els.vCust.setAttribute('aria-pressed', String(st.view === 'customer'));
    if (els.settingsBtn) els.settingsBtn.hidden = st.view !== 'tech';
    const bb = document.querySelector('#pcbBuildsBtn'); if (bb) bb.hidden = st.view !== 'tech';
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
    els.vTech && els.vTech.addEventListener('click', () => { st.view = 'tech'; render(); drawStatus(); });
    // Customer view never shows other customers' saved builds or the settings,
    // and drops the "Opened <saved build name>" message: saved builds are named
    // after customers, and the message also names the supplier.
    els.vCust && els.vCust.addEventListener('click', () => {
      st.view = 'customer'; st.showSettings = false; st.showBuilds = false; dropBuildMsg();
      // A pop-up message from a moment ago (such as "Saved as <name>") goes too.
      const t = $('#toast'); if (t) { clearTimeout(toast._t); t.textContent = ''; t.className = 'toast'; }
      render(); drawStatus();
    });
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
  // Shared with the saved-builds module (pcbuilder-builds.js).
  window.TMPcbUi = { _state: st, render, normaliseTgt, SLOT_META, summaryText, specs, nm, say, sell, findCode, setPart, photo, RES, SETN, listJoin, toast, gbp, loadSettings };
})();
