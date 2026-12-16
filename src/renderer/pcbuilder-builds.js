'use strict';

// PC Builder: saved builds (named, e.g. after the customer), automatic build
// history and the customer handout PDF. Storage and the PDF live in the main
// process (window.pcb.builds / window.pcb.handout); names stay on the USB stick.
// All text from saved builds is shown with textContent.
(function () {
  const U = () => window.TMPcbUi; const E = () => window.TMPcbEngine; const D = () => window.TMPcbData;
  const bs = { list: null, tab: 'saved', q: '', form: null, busy: false, openedId: null, openedName: '', openedSig: '', menu: null, err: '' };
  let timer = null;

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text, icon, onClick) { const b = el('button', cls); b.type = 'button'; if (icon && window.TMIcon) b.appendChild(window.TMIcon.label(icon, text, 'tm-ico--sm')); else b.textContent = text; if (onClick) b.addEventListener('click', onClick); return b; }
  const st = () => U()._state;
  const ticket = () => { const t = window.activeTicket && window.activeTicket.get && window.activeTicket.get(); return t && t.number ? String(t.number) : ''; };
  const when = (ms) => {
    const d = new Date(ms); const now = new Date(); const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); const diff = Math.round((day(now) - day(d)) / 86400000);
    return diff === 0 ? 'Today ' + t : diff === 1 ? 'Yesterday ' + t : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  };

  // ---------- the current build as a storable snapshot ----------
  function describe(s) {
    const D_ = D(); const T = s.tgt; const bits = [D_.TIERS[T.tier] ? D_.TIERS[T.tier].name : ''];
    if (T.games.length) { const g = T.games.map((k) => D_.GAMES[k] && D_.GAMES[k].name).filter(Boolean); bits.push(g.length > 3 ? g.slice(0, 3).join(', ') + ' +' + (g.length - 3) : g.join(', ')); }
    else if (T.uses.length) bits.push(T.uses.map((u) => D_.USES[u] && D_.USES[u].name).filter(Boolean).join(', '));
    const g = s.sel.gpu; bits.push(!g ? '' : g.virtual ? 'built-in graphics' : U().nm('gpu', g).name);
    return bits.filter(Boolean).join(' · ');
  }
  function snapshot() {
    const s = st(); const parts = {};
    for (const k of E().SLOTS) { const p = s.sel[k]; if (!p) continue; parts[k] = { code: p.code, title: p.title, price: p.price || 0, image: p.image || p.thumb || '', imageLarge: p.imageLarge || '', virtual: !!p.virtual }; }
    return { tgt: s.tgt, parts, total: E().price(s.sel, s.settings).total, desc: describe(s) };
  }
  const sigOf = (parts) => E().SLOTS.map((k) => (parts[k] ? parts[k].code : '-')).join('|');

  // ---------- history ----------
  function record() {
    const s = st(); if (!s.ready || !s.sel.cpu || !window.pcb.builds) return Promise.resolve();
    clearTimeout(timer); timer = null;
    return window.pcb.builds.record(snapshot()).then((r) => { if (r && r.ok && bs.list) refresh(); }).catch(() => {});
  }
  // A build changed by hand goes into the history once it has settled for a bit.
  function changed() { clearTimeout(timer); timer = setTimeout(record, 45000); }
  window.addEventListener('beforeunload', () => { if (timer) record(); });

  async function refresh() {
    try { const r = await window.pcb.builds.list(); bs.list = r && r.ok ? r.data : { saved: [], history: [] }; bs.err = r && r.ok ? '' : ((r && r.error) || 'Could not read saved builds.'); }
    catch (e) { bs.list = { saved: [], history: [] }; bs.err = 'Could not read saved builds.'; }
    if (st().showBuilds) U().render();
  }
  function toggle(show) {
    const s = st(); s.showBuilds = show === undefined ? !s.showBuilds : show;
    if (s.showBuilds) { bs.menu = null; if (!bs.list) refresh(); }
    U().render();
    if (s.showBuilds) { const h = document.querySelector('#pcbBuildsTitle'); if (h) h.focus(); } else { const t = document.querySelector('#pcbBuildsBtn'); if (t) t.focus(); }
  }

  // ---------- status of a saved build against today's Target stock ----------
  function status(b) {
    const s = st(); if (!s.ready) return { cls: '', text: '' };
    let gone = 0, out = 0, diff = 0, unloaded = 0;
    for (const k of Object.keys(b.parts)) {
      const sp = b.parts[k]; if (sp.virtual) continue;
      // A part type that failed to load from Target isn't "no longer sold".
      if (s.errors && s.errors[k]) { unloaded++; continue; }
      const p = U().findCode(k, sp.code);
      if (!p) { gone++; continue; }
      if (!(p.stock > 0)) out++;
      if (p.price && sp.price) diff += U().sell(k, p) - U().sell(k, Object.assign({}, p, { price: sp.price }));
    }
    if (gone) return { cls: 'pcb-warnT', text: gone + ' part' + (gone > 1 ? 's' : '') + ' no longer sold: pick ' + (gone > 1 ? 'replacements' : 'a replacement') };
    if (unloaded) return { cls: 'pcb-warnT', text: 'Couldn’t check ' + unloaded + ' part' + (unloaded > 1 ? 's' : '') + ' against Target: use Try again' };
    if (out) return { cls: 'pcb-warnT', text: out + ' part' + (out > 1 ? 's' : '') + ' out of stock at Target today' };
    if (Math.abs(diff) >= 0.5) return { cls: 'pcb-warnT', text: 'Prices changed since it was saved (' + (diff > 0 ? '+' : '−') + U().gbp(Math.abs(diff)) + ')' };
    return { cls: 'pcb-good', text: '✓ All parts in stock at the same price' };
  }

  // ---------- open a saved or past build ----------
  // Returns true when every part opened, otherwise why not: 'loading' (nothing
  // changed), 'missing' (a part is no longer sold) or 'unloaded' (a part type
  // didn't load from Target).
  async function open(b) {
    const s = st();
    if (!s.ready || E().SLOTS.some((k) => s.loading[k])) { U().toast('Wait for Target stock to finish loading, then open the build.'); return 'loading'; }
    if (s.sel.cpu && sigOf(snapshot().parts) !== sigOf(b.parts)) await record();   // the build on screen goes into the history first
    const missing = []; const unloaded = []; let was = 0, now = 0; s.pending = {};
    for (const k of E().SLOTS) {
      const sp = b.parts[k];
      if (!sp) { delete s.sel[k]; continue; }
      // A part type that didn't load from Target keeps its code, so Try again restores it.
      if (s.errors[k]) { delete s.sel[k]; s.pending[k] = sp.code; unloaded.push(U().SLOT_META[k].name.toLowerCase()); continue; }
      const p = U().findCode(k, sp.code);
      if (p) { s.sel[k] = p; if (!p.virtual) { now += U().sell(k, p); was += U().sell(k, Object.assign({}, p, { price: sp.price })); } }
      else { delete s.sel[k]; missing.push(U().SLOT_META[k].name.toLowerCase() + ' (' + (sp.title || sp.code).slice(0, 60) + ')'); }
    }
    Object.assign(s.tgt, b.tgt); if (U().normaliseTgt) U().normaliseTgt(s.tgt); s.locks = {}; s.manual = {};
    bs.openedId = b.kind === 'saved' ? b.id : null; bs.openedName = b.kind === 'saved' ? b.name : '';
    // The parts as saved: once the build on screen differs, it may be for someone else.
    bs.openedSig = sigOf(b.parts);
    const label = b.kind === 'saved' ? '“' + b.name + '”' : 'the build from ' + when(b.updated).toLowerCase();
    let msg = 'Opened ' + label + '. Prices are today’s Target prices.';
    if (missing.length) msg += ' No longer sold: ' + missing.join(', ') + '. Choose a replacement.';
    if (unloaded.length) msg += ' Couldn’t load ' + unloaded.join(', ') + ' from Target: use Try again.';
    else if (Math.abs(now - was) >= 0.5) msg += ' Parts are ' + U().gbp(Math.abs(now - was)) + (now > was ? ' dearer' : ' cheaper') + ' than when it was saved.';
    // The message names the saved build (usually a customer) and the supplier,
    // so the builder drops it when the screen is turned to Customer view.
    s.msg = msg; s.buildMsg = msg; s.msgOk = !missing.length && !unloaded.length; s.purposeOpen = false; s.showBuilds = false;
    s.cur = missing.length ? (E().SLOTS.find((k) => b.parts[k] && !s.sel[k] && !s.pending[k]) || 'cpu') : 'cpu';
    U().render(); focusAfterPanel();
    return missing.length ? 'missing' : unloaded.length ? 'unloaded' : true;
  }
  // The Builds panel has closed: put focus somewhere sensible instead of losing it.
  function focusAfterPanel() { const t = document.querySelector('[data-fk="save-build"]') || document.querySelector('#pcbBuildsBtn'); if (t) t.focus(); }

  async function remove(b) {
    const ok = window.tmConfirm ? await window.tmConfirm({ title: 'Delete this build?', message: (b.kind === 'saved' ? '“' + b.name + '”' : 'The build from ' + when(b.updated)) + ' will be deleted from this USB stick. This can’t be undone.' }) : true;
    if (!ok) return;
    const r = await window.pcb.builds.remove(b.id);
    if (r && r.ok) { if (bs.openedId === b.id) { bs.openedId = null; bs.openedName = ''; } U().toast('Build deleted.'); } else U().toast((r && r.error) || 'Could not delete the build.');
    bs.menu = null; refresh();
  }

  // ---------- save ----------
  function startSave(prefill) {
    const s = st(); s.showBuilds = true; bs.tab = 'saved'; bs.menu = null;
    const cur = bs.list && bs.openedId ? bs.list.saved.find((x) => x.id === bs.openedId) : null;
    bs.form = { name: prefill && prefill.name != null ? prefill.name : (cur ? cur.name : ''), note: cur ? cur.note : '', link: !!ticket(), msg: '' };
    if (!bs.list) refresh();
    U().render();
    const i = document.querySelector('#pcbSaveName'); if (i) { i.focus(); i.select(); }
  }
  async function doSave(asNew) {
    if (bs.busy || !bs.form) return; // a save is already running (or the form has closed)
    const f = bs.form; const s = st();
    const name = (f.name || '').trim();
    if (!name) { f.msg = 'Give the build a name, such as the customer’s name.'; U().render(); const i = document.querySelector('#pcbSaveName'); if (i) i.focus(); return; }
    if (!s.sel.cpu) { f.msg = 'Choose some parts first.'; U().render(); return; }
    const b = Object.assign(snapshot(), { name, note: (f.note || '').trim(), ticket: f.link ? ticket() : '' });
    if (bs.openedId && !asNew) { b.id = bs.openedId; const cur = bs.list && bs.list.saved.find((x) => x.id === bs.openedId); if (cur) b.created = cur.created; }
    bs.busy = true; U().render();
    try {
      const r = await window.pcb.builds.save(b);
      if (r && r.ok) { bs.openedId = r.data.id; bs.openedName = r.data.name; bs.openedSig = sigOf(b.parts); bs.form = null; U().toast(s.view === 'customer' ? 'Build saved.' : 'Saved as “' + r.data.name + '”.'); record(); await refresh(); bs.busy = false; U().render(); const t = document.querySelector('#pcbBuildsTitle'); if (t) t.focus(); return; }
      else { f.msg = (r && r.error) || 'Could not save the build.'; }
    } catch (e) { f.msg = 'Could not save the build.'; }
    bs.busy = false; U().render();
  }

  // ---------- customer handout PDF ----------
  async function handout(b) {
    if (b) {
      const r = await open(b);
      // 'loading' already showed the wait message.
      if (r === 'missing') { U().toast('Replace the missing parts before making a handout.'); return; }
      if (r === 'unloaded') { U().toast('Some parts couldn’t load from Target. Use Try again, then make the handout.'); return; }
      if (r !== true) return;
    }
    const s = st();
    const missing = Object.keys(E().REQUIRED).filter((k) => !s.sel[k]); const blocked = E().checks(s.sel).filter(([, f]) => f[0] === 'no');
    if (missing.length || blocked.length) { U().toast(missing.length ? 'Choose ' + missing.map((k) => U().SLOT_META[k].name.toLowerCase()).join(', ') + ' before making a handout.' : 'Fix the parts that won’t fit before making a handout.'); return; }
    // Saved builds are named after customers. Only offer that name again when
    // the owner alone is looking and the build is still the one that was opened:
    // never in Customer view, and not once the parts have been changed (it may
    // now be for somebody else).
    let name = (s.view === 'customer' || sigOf(snapshot().parts) !== bs.openedSig) ? '' : bs.openedName;
    if (window.tmPrompt) {
      const v = await window.tmPrompt({ title: 'Customer handout', message: 'Customer’s name for the handout (optional). It isn’t sent anywhere.', value: name, placeholder: 'e.g. Mrs Patel' });
      if (v === null || v === undefined) return;
      name = String(v).trim();
    }
    const D_ = D(); const T = s.tgt; const pr = E().price(s.sel, s.settings);
    const parts = E().SLOTS.filter((k) => s.sel[k] && !(k === 'os' && s.sel[k].virtual) && !(k === 'cool' && s.sel[k].virtual) && !(k === 'gpu' && s.sel[k].virtual)).map((k) => { const p = s.sel[k]; const n = U().nm(k, p); return { slot: U().SLOT_META[k].name, name: k === 'os' ? n.name + ', installed and updated' : n.name, brand: p.virtual ? '' : n.brand, imageUrl: p.virtual ? '' : (p.image || p.thumb || '') }; });
    if (s.sel.gpu && s.sel.gpu.virtual) parts.splice(4, 0, { slot: 'Graphics', name: 'Built into the processor' + (s.sel.cpu.s && s.sel.cpu.s.igpuName ? ' (' + s.sel.cpu.s.igpuName + ')' : ''), brand: '', imageUrl: '' });
    if (s.sel.cool && s.sel.cool.virtual) parts.push({ slot: 'CPU cooler', name: 'Cooler supplied with the processor', brand: '', imageUrl: '' });
    const u = E().upgradeOf(s.sel, D_); const grow = u.notes.filter(([c]) => c === 'ok').map(([, t]) => t).join('. ');
    let theme = {}; try { theme = JSON.parse(localStorage.getItem('tmTheme') || '{}') || {}; } catch (e) { theme = {}; }
    const payload = {
      customer: name, ref: ticket() ? 'Ticket ' + ticket() : '', date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
      title: T.games.length ? 'Your new gaming PC' : 'Your new PC', parts,
      price: U().gbp(pr.total), priceNote: (pr.incVat ? 'Includes VAT, ' : 'Excludes VAT. Includes ') + 'assembly, testing' + (s.sel.os && !s.sel.os.virtual ? ' and Windows setup' : ''),
      fpsHead: T.games.length ? 'How games will run · ' + U().RES[T.res] + ' ' + U().SETN[T.set] : '', aim: T.games.length ? T.fps : 0,
      fps: T.games.filter((g) => D_.GAMES[g]).map((g) => ({ game: D_.GAMES[g].name, fps: E().estFps(s.sel.cpu, s.sel.gpu, g, T, D_).fps })),
      grow: grow ? grow + '.' : '', shop: { name: theme.brand || 'Technical Merritt Computer Services' }, accent: theme.accent || '', logo: theme.logo && /^data:image\//.test(theme.logo) ? theme.logo : '',
      // A Branding preset's logo is a bundled file (e.g. logo-oaklands.svg); main reads it.
      logoFile: theme.logo && /^logo-[a-z0-9-]+\.svg$/.test(theme.logo) ? theme.logo : '',
    };
    U().toast('Making the handout…');
    try {
      const r = await window.pcb.handout(payload);
      if (r && r.ok) { U().toast('Handout saved and opened, ready to print or email.'); record(); }
      else if (!(r && r.canceled)) U().toast((r && r.error) || 'Could not make the PDF.');
    } catch (e) { U().toast('Could not make the PDF.'); }
  }

  // ---------- UI pieces hooked into the builder ----------
  function barButtons(bar) {
    const sv = btn('btn btn--sm tradeonly', bs.openedId ? 'Save changes…' : 'Save build…', 'pin', () => startSave()); sv.setAttribute('data-fk', 'save-build'); bar.appendChild(sv);
    const pdf = btn('btn btn--sm btn--primary', 'Customer handout (PDF)', 'file', () => handout()); pdf.setAttribute('data-fk', 'handout'); bar.appendChild(pdf);
  }
  function settingsFields(sec) {
    const s = st().settings; const h = s.handout || {};
    sec.appendChild(el('h3', 'pcb-sub', 'Customer handout'));
    sec.appendChild(el('p', 'muted pcb-hint', 'Shown at the top of the PDF handout. The shop name and logo come from Settings → Branding.'));
    const g = el('div', 'pcb-setgrid');
    for (const [k, label, type] of [['phone', 'Shop phone', 'text'], ['email', 'Shop email', 'email'], ['address', 'Shop address (one line)', 'text'], ['website', 'Website', 'text'], ['validDays', 'Prices held for (days)', 'number']]) {
      const f = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = 'pcbH-' + k; const i = el('input'); i.id = 'pcbH-' + k; i.type = type; i.value = h[k] != null ? h[k] : (k === 'validDays' ? 7 : '');
      if (type === 'number') { i.min = 1; i.max = 60; } else i.maxLength = k === 'address' ? 160 : 80;
      f.append(l, i); g.appendChild(f);
    }
    sec.appendChild(g);
  }
  function settingsValues() {
    const v = (k) => { const i = document.querySelector('#pcbH-' + k); return i ? i.value : undefined; };
    return { handout: { phone: v('phone'), email: v('email'), address: v('address'), website: v('website'), validDays: v('validDays') } };
  }

  function panel() {
    const sec = el('section', 'pcb-card pcb-builds'); sec.setAttribute('aria-label', 'Saved builds and history');
    const head = el('div', 'pcb-builds__head');
    const h = el('h2', null, 'Builds'); h.id = 'pcbBuildsTitle'; h.tabIndex = -1; head.appendChild(h);
    const L = bs.list || { saved: [], history: [] };
    const seg = el('div', 'seg pcb-tier'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Show');
    for (const [k, label] of [['saved', 'Saved (' + L.saved.length + ')'], ['history', 'History (' + L.history.length + ')']]) { const b = el('button', null, label); b.type = 'button'; b.setAttribute('data-fk', 'btab-' + k); b.setAttribute('aria-pressed', String(bs.tab === k)); b.addEventListener('click', () => { bs.tab = k; bs.menu = null; U().render(); }); seg.appendChild(b); }
    head.appendChild(seg);
    const q = el('input', 'pcb-search'); q.type = 'search'; q.id = 'pcbBuildsQ'; q.placeholder = 'Search names, notes and parts'; q.value = bs.q; q.setAttribute('aria-label', 'Search builds');
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { bs.q = q.value; const pos = q.selectionStart; U().render(); const n = document.querySelector('#pcbBuildsQ'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* ignore */ } } }, 200); });
    head.appendChild(q);
    head.appendChild(el('span', 'pcb-sbar__sp'));
    if (st().sel.cpu) { const sv = btn('btn btn--sm btn--primary', bs.openedId ? 'Save changes…' : 'Save this build…', null, () => startSave()); sv.setAttribute('data-fk', 'save-build-2'); head.appendChild(sv); }
    const x = btn('btn btn--sm btn--ghost', 'Close', null, () => toggle(false)); x.setAttribute('data-fk', 'builds-close'); head.appendChild(x);
    sec.appendChild(head);
    if (bs.form) sec.appendChild(saveForm());
    if (!bs.list) { sec.appendChild(el('p', 'muted', 'Loading saved builds…')); return sec; }
    if (bs.err) sec.appendChild(el('p', 'pcb-warnT', bs.err));
    const words = bs.q.toLowerCase().split(/\s+/).filter(Boolean);
    const match = (b) => !words.length || words.every((w) => (b.name + ' ' + b.note + ' ' + b.desc + ' ' + (b.ticket ? 'ticket ' + b.ticket : '') + ' ' + Object.values(b.parts).map((p) => p.title).join(' ')).toLowerCase().includes(w));
    const rows = (bs.tab === 'saved' ? L.saved : L.history).filter(match);
    const list = el('div', 'pcb-builds__list');
    if (!rows.length) list.appendChild(el('p', 'muted pcb-pad', words.length ? 'No builds match that search.' : bs.tab === 'saved' ? 'No saved builds yet. Use “Save build…” to keep a build under the customer’s name.' : 'No history yet. Builds you pick or change are kept here for 60 days.'));
    for (const b of rows.slice(0, 100)) list.appendChild(row(b));
    sec.appendChild(list);
    if (rows.length > 100) sec.appendChild(el('p', 'muted pcb-hint', 'Showing the newest 100. Search to find older ones.'));
    sec.appendChild(el('p', 'muted pcb-hint', bs.tab === 'saved' ? 'Saved builds stay on this USB stick until you delete them. Opening one re-checks every part against today’s Target stock and prices.' : 'History keeps every build you picked or changed for 60 days, newest first.'));
    return sec;
  }
  function saveForm() {
    const f = bs.form; const box = el('div', 'pcb-builds__form'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Save this build');
    box.appendChild(el('b', null, bs.openedId ? 'Save changes to “' + bs.openedName + '”' : 'Save this build'));
    const g = el('div', 'pcb-builds__grid');
    const field = (id, label, val, max, ph, key) => { const w = el('div', 'pcb-field'); const l = el('label', null, label); l.htmlFor = id; const i = el('input'); i.id = id; i.value = val || ''; i.maxLength = max; i.placeholder = ph; i.addEventListener('input', () => { f[key] = i.value; }); i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) doSave(false); } else if (e.key === 'Escape') { e.preventDefault(); cancelForm(); } }); w.append(l, i); g.appendChild(w); return i; };
    field('pcbSaveName', 'Name', f.name, 80, 'e.g. the customer’s name', 'name');
    field('pcbSaveNote', 'Note (optional)', f.note, 300, 'e.g. ring back Friday', 'note');
    box.appendChild(g);
    const tk = ticket();
    if (tk) { const lab = el('label', 'pcb-chk'); const c = el('input'); c.type = 'checkbox'; c.id = 'pcbSaveTicket'; c.checked = f.link; c.addEventListener('change', () => { f.link = c.checked; }); lab.append(c, document.createTextNode(' Link to ticket #' + tk)); box.appendChild(lab); }
    const r = el('div', 'pcb-row');
    const sv = btn('btn btn--primary btn--sm', bs.busy ? 'Saving…' : bs.openedId ? 'Save changes' : 'Save', null, () => doSave(false)); sv.disabled = bs.busy; r.appendChild(sv);
    if (bs.openedId) { const sn = btn('btn btn--sm', 'Save as a new build', null, () => doSave(true)); sn.disabled = bs.busy; r.appendChild(sn); }
    r.appendChild(btn('btn btn--ghost btn--sm', 'Cancel', null, cancelForm));
    box.appendChild(r);
    if (f.msg) { const m = el('p', 'pcb-warnT pcb-builds__msg', f.msg); m.setAttribute('role', 'alert'); box.appendChild(m); }
    return box;
  }
  function cancelForm() { bs.form = null; U().render(); const t = document.querySelector('#pcbBuildsTitle'); if (t) t.focus(); }
  function row(b) {
    const saved = b.kind === 'saved';
    const r = el('div', 'pcb-builds__row' + (saved ? '' : ' pcb-builds__row--h') + (bs.openedId === b.id ? ' pcb-builds__row--on' : ''));
    const t = el('div', 'pcb-builds__t');
    if (saved) t.appendChild(el('b', null, b.name));
    t.appendChild(el('div', saved ? 'muted' : null, [b.desc, b.ticket ? 'Ticket #' + b.ticket : ''].filter(Boolean).join(' · ') || 'Build'));
    if (saved && b.note) t.appendChild(el('div', 'muted pcb-builds__note', b.note));
    const stt = status(b); if (stt.text) t.appendChild(el('div', 'pcb-builds__st ' + stt.cls, stt.text));
    r.appendChild(t);
    r.appendChild(el('div', 'muted pcb-builds__when', when(b.updated)));
    r.appendChild(el('b', 'pcb-builds__price', U().gbp(b.total)));
    const acts = el('div', 'pcb-builds__acts');
    const label = saved ? b.name : 'build from ' + when(b.updated);
    const o = btn('btn btn--sm btn--primary', 'Open', null, () => open(b)); o.setAttribute('aria-label', 'Open ' + label); o.setAttribute('data-fk', 'bopen-' + b.id); acts.appendChild(o);
    const p = btn('btn btn--sm', 'PDF', null, () => handout(b)); p.setAttribute('aria-label', 'Customer handout for ' + label); acts.appendChild(p);
    if (!saved) { const sa = btn('btn btn--sm', 'Save as…', null, async () => { if ((await open(b)) === 'loading') return; startSave({ name: '' }); }); sa.setAttribute('aria-label', 'Save ' + label + ' with a name'); acts.appendChild(sa); }
    const d = btn('btn btn--sm btn--ghost', 'Delete', null, () => remove(b)); d.setAttribute('aria-label', 'Delete ' + label); acts.appendChild(d);
    r.appendChild(acts);
    return r;
  }

  // Top-bar "Builds" button
  window.addEventListener('DOMContentLoaded', () => {
    const b = document.querySelector('#pcbBuildsBtn'); if (b) b.addEventListener('click', () => toggle());
  });
  window.TMPcbBuilds = { record, changed, barButtons, settingsFields, settingsValues, panel, toggle, refresh, _state: bs };
})();
