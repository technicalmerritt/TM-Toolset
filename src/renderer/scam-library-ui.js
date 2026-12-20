'use strict';

// Scam library, family safe phrase cards and the anonymous case record.
//
// Lives inside #scamLibRoot in the Scam recovery panel (scam-ui.js shows and
// hides that box; this file builds everything in it). Everything shown comes
// from the scamLib:* and scamCases:* channels through window.scamLib; only the
// headings are written here. Phone numbers and web addresses come from the
// library's contacts list, filled in by main: none is typed in this file.
//
// Exposes:
//   window.tmScamLibrary = { show(), hide() }
//   window.tmScamCase    = { offer({ typeId, answers, toolName, connectHow }) }
//     offer() shows the technician exactly what will be saved (month, type,
//     answers, loss band; never a name, an amount or a ticket number) and
//     saves it through scamCases:add only if they say yes. Resolves
//     { saved: true } or { saved: false, reason }.
//
// Nothing from the library or the case store is ever inserted as HTML: every
// value goes in through textContent. Printing goes through main
// (scamLib:printCards / scamLib:printTopTen), which makes the PDF and asks
// where to save it.
(function () {
  const GROUPS_OPEN = 2;   // groups shown open before "n more groups" (as the approved sample)
  const PER_GROUP = 4;     // types shown per group before "n more"

  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function btn(label, cls, onClick) {
    const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const str = (v) => (typeof v === 'string' ? v : '');
  const arr = (v) => (Array.isArray(v) ? v : []);
  const strs = (v) => arr(v).filter((x) => typeof x === 'string' && x);
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const api = () => (window.scamLib && typeof window.scamLib === 'object' ? window.scamLib : null);

  function toast(msg, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 3600);
  }

  const NO_API = 'The scam library could not be reached. Restart TM Toolset and try again.';
  async function call(name, ...args) {
    const a = api();
    if (!a || typeof a[name] !== 'function') return { ok: false, error: NO_API };
    try {
      const r = await a[name](...args);
      return isObj(r) ? r : { ok: false, error: 'The scam library gave an answer it did not expect. Try again.' };
    } catch {
      return { ok: false, error: 'The scam library hit a problem. Try again; if it keeps happening, restart TM Toolset.' };
    }
  }

  // "2026-10" -> "Oct 2026" (the case store's own months).
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function monthLabel(m) {
    const x = /^(\d{4})-(\d{2})$/.exec(str(m));
    if (!x) return '';
    const i = Number(x[2]) - 1;
    return i >= 0 && i < 12 ? MONTHS[i] + ' ' + x[1] : '';
  }
  // This PC's month, as the case store saves it (cases.monthOf uses local time too).
  function thisMonthLong() { const d = new Date(); return MONTHS_LONG[d.getMonth()] + ' ' + d.getFullYear(); }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const st = {
    built: false,
    meta: null,          // { typeCount, adviceCount, groups: [{ id, title, ask, types: [{ id, title, summary }] }] }
    stats: null,         // { total, types: { id: { count, firstMonth, tools, lossBand } } }
    tags: null,          // case_tags
    contacts: null,      // [{ id, label, value, kind }]
    cards: null,         // { intro, walletCard, homeCard, rules }
    topTen: null,        // [{ rank, habit }]
    selected: '',        // type id
    typeCache: new Map(),
    adviceCache: new Map(),
    openGroups: new Set(),
    allGroups: false,
    search: '',
    hits: null,          // search results [{ id, title, group }] or null
    searchTimer: 0,
    searchSeq: 0,
    detailSeq: 0,
    printing: '',
  };

  function typeTitle(id) {
    if (!st.meta) return '';
    for (const g of arr(st.meta.groups)) for (const t of arr(g.types)) if (t && t.id === id) return str(t.title);
    return '';
  }
  function tagList(key) { const t = st.tags && st.tags[key]; return t && Array.isArray(t.values) ? t.values.filter((v) => v && typeof v.id === 'string') : []; }
  function tagLabel(key, id) { const v = tagList(key).find((x) => x.id === id); return v ? str(v.label) : ''; }
  function seenOf(id) { const t = st.stats && isObj(st.stats.types) ? st.stats.types[id] : null; return t && Number.isFinite(Number(t.count)) ? Number(t.count) : 0; }

  // ---------------------------------------------------------------------------
  // The view
  // ---------------------------------------------------------------------------
  function build() {
    const root = $('scamLibRoot');
    if (!root || st.built) return !!root;
    st.built = true;
    clear(root);
    const wrap = el('div', 'scl');

    const head = el('div', 'scl-head');
    const ht = el('div', 'scl-head__text');
    const h = el('h2', 'scl-h2', 'Scam library');
    h.id = 'sclTitle';
    h.tabIndex = -1;
    ht.append(h, el('p', 'scl-dim', 'Every type, in plain words, with the advice that goes with it. Each finished job adds one line to the count: the month, the type and the answers from step 2. Never a name.'));
    const chip = el('span', 'scl-chip');
    chip.id = 'sclChip';
    chip.hidden = true;
    head.append(ht, chip);

    const err = el('div', 'scl-err');
    err.id = 'sclErr';
    err.setAttribute('role', 'alert');
    err.hidden = true;

    const lib = el('div', 'scl-lib');
    const left = el('div', 'scl-left');
    const sLabel = el('label', 'scl-field');
    sLabel.append(document.createTextNode('Search the library'));
    const sIn = el('input', 'scl-input');
    sIn.id = 'sclSearch';
    sIn.type = 'search';
    sIn.maxLength = 80;
    sIn.autocomplete = 'off';
    sIn.spellcheck = false;
    sIn.placeholder = 'For example: printer, parcel, refund';
    sIn.addEventListener('input', onSearch);
    sLabel.appendChild(sIn);
    const sStatus = el('p', 'scl-dim scl-small');
    sStatus.id = 'sclSearchStatus';
    sStatus.setAttribute('role', 'status');
    sStatus.setAttribute('aria-live', 'polite');
    const list = el('div', 'scl-list');
    list.id = 'sclList';
    list.setAttribute('aria-label', 'Scam types');
    left.append(sLabel, sStatus, list);

    const col = el('div', 'scl-col');
    const detail = el('article', 'scl-card scl-detail');
    detail.id = 'sclDetail';
    detail.setAttribute('aria-live', 'polite');
    const row = el('div', 'scl-row');
    const pc = btn('Print safe phrase cards', '', () => printIt('printCards', pc, 'Safe phrase cards saved.'));
    pc.id = 'sclPrintCards';
    const pt = btn('Top ten habits handout', '', () => printIt('printTopTen', pt, 'Top ten habits handout saved.'));
    pt.id = 'sclPrintTen';
    row.append(pc, pt);
    const pErr = el('div', 'scl-err');
    pErr.id = 'sclPrintErr';
    pErr.setAttribute('role', 'alert');
    pErr.hidden = true;
    col.append(detail, row, pErr);
    lib.append(left, col);

    // Below: the safe phrase cards as they print, the ten habits and the numbers.
    const more = el('div', 'scl-more');
    const cardsCard = el('section', 'scl-card scl-cards-card');
    cardsCard.id = 'sclCards';
    cardsCard.setAttribute('aria-labelledby', 'sclCardsH');
    const side = el('div', 'scl-side');
    const ten = el('section', 'scl-card');
    ten.id = 'sclTen';
    ten.setAttribute('aria-labelledby', 'sclTenH');
    const nums = el('section', 'scl-card');
    nums.id = 'sclNums';
    nums.setAttribute('aria-labelledby', 'sclNumsH');
    side.append(ten, nums);
    more.append(cardsCard, side);

    wrap.append(head, err, lib, more);
    root.appendChild(wrap);
    return true;
  }

  function showErr(box, res, retry) {
    if (!box) return;
    clear(box);
    box.appendChild(el('p', null, str(res && res.error) || 'That did not work. Try again.'));
    const why = Array.isArray(res && res.why) ? res.why : (res && typeof res.why === 'string' && res.why ? [res.why] : []);
    why.filter((w) => typeof w === 'string' && w).slice(0, 6).forEach((w) => box.appendChild(el('p', 'scl-dim', w)));
    if (retry) { const r = el('div', 'scl-row'); r.appendChild(btn('Try again', 'btn--sm', retry)); box.appendChild(r); }
    box.hidden = false;
  }
  function hideErr(box) { if (box) { clear(box); box.hidden = true; } }

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------
  async function load() {
    const err = $('sclErr');
    hideErr(err);
    const need = [];
    if (!st.meta) need.push(call('meta').then((r) => { if (r.ok && isObj(r.data)) st.meta = r.data; return r; }));
    // The counts change as jobs finish: read them every time the library opens.
    need.push(call('caseStats').then((r) => { st.stats = r.ok && isObj(r.data) ? r.data : null; return r; }));
    if (!st.tags) need.push(call('caseTags').then((r) => { if (r.ok && isObj(r.data) && isObj(r.data.case_tags)) st.tags = r.data.case_tags; return r; }));
    if (!st.contacts) need.push(call('contacts').then((r) => { if (r.ok && Array.isArray(r.data)) st.contacts = r.data; return r; }));
    if (!st.cards) need.push(call('safePhrase').then((r) => { if (r.ok && isObj(r.data)) st.cards = r.data; return r; }));
    if (!st.topTen) need.push(call('topTen').then((r) => { if (r.ok && Array.isArray(r.data)) st.topTen = r.data; return r; }));
    const res = await Promise.all(need);
    const bad = res.find((r) => !r.ok);
    if (!st.meta) {
      showErr(err, bad || { error: NO_API }, () => { load(); });
      renderList(); renderDetail(); renderCards(); renderTen(); renderNums();
      return;
    }
    // A missing count file is not an error (no job has finished yet); a damaged one is said plainly.
    if (st.stats && st.stats.corrupt === true) showErr(err, { error: 'The case counts file on the USB stick is damaged, so the counts show 0. It was kept aside and a new one starts with the next finished job.' });
    else if (!st.stats) showErr(err, Object.assign({}, bad || {}, { error: 'The case counts could not be read, so they show 0. ' + (str(bad && bad.error) || 'Try again.') }), () => { load(); });
    const chip = $('sclChip');
    if (chip) {
      const tc = Number(st.meta.typeCount) || 0;
      const ac = Number(st.meta.adviceCount) || 0;
      chip.textContent = tc + (tc === 1 ? ' type' : ' types') + ' · ' + ac + (ac === 1 ? ' piece' : ' pieces') + ' of advice';
      chip.hidden = !tc;
    }
    if (!st.selected) {
      const g0 = arr(st.meta.groups)[0];
      const t0 = g0 && arr(g0.types)[0];
      if (t0) st.selected = t0.id;
    }
    renderList();
    renderDetail();
    renderCards();
    renderTen();
    renderNums();
  }

  // ---------------------------------------------------------------------------
  // The list (left)
  // ---------------------------------------------------------------------------
  function typeRow(t) {
    const b = el('button', 'scl-lt');
    b.type = 'button';
    b.dataset.type = t.id;
    const on = t.id === st.selected;
    if (on) { b.classList.add('scl-lt--on'); b.setAttribute('aria-current', 'true'); }
    const n = seenOf(t.id);
    b.append(el('span', null, str(t.title)), el('i', null, n + ' seen'));
    b.addEventListener('click', () => select(t.id));
    return b;
  }
  function moreRow(text, onClick, expanded, controls) {
    const b = el('button', 'scl-lt scl-lt--more');
    b.type = 'button';
    b.appendChild(el('span', null, text));
    if (expanded != null) b.setAttribute('aria-expanded', String(!!expanded));
    if (controls) b.setAttribute('aria-controls', controls);
    b.addEventListener('click', onClick);
    return b;
  }

  function renderList() {
    const list = $('sclList');
    if (!list) return;
    clear(list);
    if (!st.meta) return;
    const groups = arr(st.meta.groups).filter((g) => g && Array.isArray(g.types));

    if (st.hits) {
      list.appendChild(el('div', 'scl-lg', 'Matches'));
      st.hits.forEach((t) => list.appendChild(typeRow(t)));
      return;
    }

    // The group of the chosen type is always open, so the highlighted row can be seen.
    const selGroup = groups.findIndex((g) => g.types.some((t) => t && t.id === st.selected));
    const shown = st.allGroups ? groups.length : Math.min(groups.length, Math.max(GROUPS_OPEN, selGroup + 1));
    groups.slice(0, shown).forEach((g) => {
      list.appendChild(el('div', 'scl-lg', str(g.title)));
      const types = g.types.filter((t) => t && typeof t.id === 'string');
      const selAt = types.findIndex((t) => t.id === st.selected);
      const open = st.openGroups.has(g.id) || selAt >= PER_GROUP;
      (open ? types : types.slice(0, PER_GROUP)).forEach((t) => list.appendChild(typeRow(t)));
      if (types.length > PER_GROUP) {
        const rest = types.length - PER_GROUP;
        list.appendChild(moreRow(open ? 'Show fewer' : rest + ' more', () => {
          if (open) st.openGroups.delete(g.id); else st.openGroups.add(g.id);
          // Showing fewer must not hide the chosen row.
          if (open && selAt >= PER_GROUP) st.selected = types[0].id;
          renderList();
          if (open && selAt >= PER_GROUP) renderDetail();
        }, open));
      }
    });
    const hidden = groups.slice(shown);
    if (hidden.length) {
      list.appendChild(el('div', 'scl-lg', hidden.length + (hidden.length === 1 ? ' more group' : ' more groups')));
      list.appendChild(moreRow(hidden.map((g) => str(g.title)).join(' · '), () => { st.allGroups = true; renderList(); }, false));
    } else if (st.allGroups && groups.length > GROUPS_OPEN) {
      list.appendChild(moreRow('Show fewer groups', () => { st.allGroups = false; renderList(); }, true));
    }
  }

  function onSearch(e) {
    const text = String(e.target.value || '').slice(0, 80);
    st.search = text;
    clearTimeout(st.searchTimer);
    st.searchTimer = setTimeout(() => runSearch(text), 200);
  }
  async function runSearch(text) {
    const status = $('sclSearchStatus');
    const seq = ++st.searchSeq;
    if (!text.trim()) {
      st.hits = null;
      if (status) status.textContent = '';
      renderList();
      return;
    }
    const r = await call('search', text.trim());
    if (seq !== st.searchSeq) return;
    if (!r.ok || !Array.isArray(r.data)) {
      st.hits = null;
      if (status) status.textContent = str(r.error) || 'The search did not work. Try again.';
      renderList();
      return;
    }
    st.hits = r.data.filter((t) => t && typeof t.id === 'string');
    if (status) {
      status.textContent = st.hits.length
        ? st.hits.length + (st.hits.length === 1 ? ' type matches.' : ' types match.')
        : 'Nothing matches. Try another word, such as bank, parcel or refund.';
    }
    renderList();
  }

  function select(id) {
    if (!id || id === st.selected) return;
    st.selected = id;
    // Mark the row without rebuilding the list, so keyboard focus stays where it is.
    const list = $('sclList');
    if (list) {
      list.querySelectorAll('.scl-lt[data-type]').forEach((b) => {
        const on = b.dataset.type === id;
        b.classList.toggle('scl-lt--on', on);
        if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
      });
    }
    renderDetail();
  }

  // ---------------------------------------------------------------------------
  // The type page (right)
  // ---------------------------------------------------------------------------
  function section(title, items, ordered, cls) {
    const list = strs(items);
    if (!list.length) return null;
    const box = el('div', 'scl-sec' + (cls ? ' ' + cls : ''));
    box.appendChild(el('h4', 'scl-h4', title));
    const l = el(ordered ? 'ol' : 'ul', 'scl-plain');
    list.forEach((x) => l.appendChild(el('li', null, x)));
    box.appendChild(l);
    return box;
  }

  async function renderDetail() {
    const box = $('sclDetail');
    if (!box) return;
    const id = st.selected;
    const seq = ++st.detailSeq;
    clear(box);
    if (!st.meta) return;
    if (!id) { box.appendChild(el('p', 'scl-dim', 'Pick a type on the left to read about it.')); return; }
    let t = st.typeCache.get(id);
    let adv = st.adviceCache.get(id);
    if (!t || !adv) {
      box.appendChild(el('h3', 'scl-h3', typeTitle(id) || 'Loading'));
      box.appendChild(el('p', 'scl-dim', 'Loading…'));
      const [rt, ra] = await Promise.all([t ? { ok: true, data: t } : call('type', id), adv ? { ok: true, data: adv } : call('advice', id)]);
      if (seq !== st.detailSeq) return;
      clear(box);
      if (!rt.ok || !isObj(rt.data)) {
        box.appendChild(el('h3', 'scl-h3', typeTitle(id) || 'Scam type'));
        const e = el('div', 'scl-err');
        e.setAttribute('role', 'alert');
        box.appendChild(e);
        showErr(e, rt, () => renderDetail());
        return;
      }
      t = rt.data;
      st.typeCache.set(id, t);
      adv = ra.ok && Array.isArray(ra.data) ? ra.data : null;
      if (adv) st.adviceCache.set(id, adv);
    }

    const h = el('h3', 'scl-h3', str(t.title));
    box.appendChild(h);
    if (str(t.summary)) box.appendChild(el('p', 'scl-dim', t.summary));

    // Our own counts: how often we have seen it, the tools and the usual loss.
    const s = st.stats && isObj(st.stats.types) ? st.stats.types[id] : null;
    const stat = el('div', 'scl-stat');
    const n = s ? Number(s.count) || 0 : 0;
    const since = s ? monthLabel(s.firstMonth) : '';
    const sp1 = el('span');
    if (n > 0) { sp1.append(el('b', null, String(n)), document.createTextNode(' seen by us' + (since ? ' since ' + since : ''))); } else sp1.textContent = 'Not seen by us yet';
    stat.appendChild(sp1);
    const tools = s ? arr(s.tools).filter((x) => x && typeof x.id === 'string' && x.id !== 'none' && x.id !== 'not-known') : [];
    if (tools.length) {
      const names = tools.map((x) => tagLabel('remote_tool', x.id) || x.id);
      const sp = el('span');
      sp.append(document.createTextNode('Tools seen: '), el('b', null, names.join(', ')));
      stat.appendChild(sp);
    }
    if (s && str(s.lossBand)) {
      const sp = el('span');
      sp.append(document.createTextNode('Usual loss: '), el('b', null, tagLabel('loss_band', s.lossBand) || s.lossBand));
      stat.appendChild(sp);
    }
    box.appendChild(stat);

    if (str(t.customer_story)) {
      const q = el('div', 'scl-sec');
      q.appendChild(el('h4', 'scl-h4', 'What the customer might say'));
      q.appendChild(el('p', 'scl-quote', '“' + t.customer_story + '”'));
      box.appendChild(q);
    }
    const how = section('How it works', t.how_it_works, true);
    if (how) box.appendChild(how);

    const tricks = arr(t.tricks).filter((x) => isObj(x) && str(x.title));
    if (tricks.length) {
      const tb = el('div', 'scl-how');
      tricks.forEach((x) => {
        const line = el('span');
        const why = str(x.explain) || str(x.text);
        line.append(el('b', null, tricks.length === 1 ? 'The trick being used:' : 'A trick being used:'), document.createTextNode(' ' + x.title + (why ? '. ' + why : '')));
        tb.appendChild(line);
      });
      box.appendChild(tb);
    }

    const two = el('div', 'scl-two');
    const spot = section('How to spot it', t.signs, false);
    const next = section('Next time', t.next_time, false);
    if (spot) two.appendChild(spot);
    if (next) two.appendChild(next);
    if (two.firstChild) box.appendChild(two);

    const now = section('If it is happening now', t.if_happening_now, true);
    if (now) box.appendChild(now);
    const after = section('Afterwards', t.afterwards, true);
    if (after) box.appendChild(after);

    if (isObj(t.pc_traces) && str(t.pc_traces.text)) {
      const p = el('div', 'scl-sec');
      p.appendChild(el('h4', 'scl-h4', 'Usually leaves on a PC'));
      p.appendChild(el('p', 'scl-small', t.pc_traces.text));
      box.appendChild(p);
    }

    if (adv && adv.length) {
      const a = el('div', 'scl-sec');
      a.appendChild(el('h4', 'scl-h4', 'Advice that goes with it'));
      const ul = el('ul', 'scl-advice');
      adv.filter((x) => isObj(x) && str(x.tip)).forEach((x) => {
        const li = el('li');
        if (str(x.title)) li.appendChild(el('b', null, x.title));
        li.appendChild(el('span', null, x.tip));
        ul.appendChild(li);
      });
      a.appendChild(ul);
      box.appendChild(a);
    } else if (!adv) {
      box.appendChild(el('p', 'scl-dim scl-small', 'The advice for this type could not be loaded. Pick the type again to try again.'));
    }
  }

  // ---------------------------------------------------------------------------
  // Safe phrase cards, the ten habits and the numbers (below)
  // ---------------------------------------------------------------------------
  function cutCard(card) {
    const c = el('div', 'scl-cut');
    // The words, not the scissors sign, so it reads the same in every font (as the PDF).
    if (str(card.cutLabel)) c.appendChild(el('span', 'scl-scis', 'Cut here: ' + card.cutLabel));
    if (str(card.title)) c.appendChild(el('span', 'scl-ct', card.title));
    strs(card.writeIn).forEach((w) => { c.appendChild(el('p', null, w)); c.appendChild(el('div', 'scl-write')); });
    const lines = strs(card.lines);
    if (card.id === 'wallet' && lines.length >= 3) {
      // First line sets the scene, the last is the rule; the ones between are the steps.
      c.appendChild(el('p', null, lines[0]));
      const ol = el('ol', 'scl-n');
      lines.slice(1, -1).forEach((x) => ol.appendChild(el('li', null, x)));
      c.appendChild(ol);
      c.appendChild(el('p', 'scl-strong', lines[lines.length - 1]));
    } else if (lines.length) {
      const ul = el('ul', 'scl-n');
      lines.forEach((x) => ul.appendChild(el('li', null, x)));
      c.appendChild(ul);
    }
    if (str(card.footer)) c.appendChild(el('p', 'scl-foot', card.footer));
    return c;
  }

  function renderCards() {
    const box = $('sclCards');
    if (!box) return;
    clear(box);
    const h = el('h3', 'scl-h3', 'Family safe phrase cards');
    h.id = 'sclCardsH';
    box.appendChild(h);
    const c = st.cards;
    if (!c || !isObj(c.walletCard) || !isObj(c.homeCard)) {
      box.appendChild(el('p', 'scl-dim', 'The cards could not be loaded. Close the library and open it again to try again.'));
      return;
    }
    box.appendChild(el('p', 'scl-dim', 'As they print on page 3 of the Scam check report, and on their own with Print safe phrase cards.'));
    const paper = el('div', 'scl-paper');
    if (str(c.intro)) {
      const intro = el('div', 'scl-paper__intro');
      intro.append(el('span', 'scl-paper__h6', 'One more thing: a family safe phrase'), el('p', null, c.intro));
      paper.appendChild(intro);
    }
    const two = el('div', 'scl-cards2');
    two.append(cutCard(c.walletCard), cutCard(c.homeCard));
    paper.appendChild(two);
    box.appendChild(paper);
    const rules = strs(c.rules);
    if (rules.length) {
      const d = el('details', 'scl-rules');
      d.appendChild(el('summary', null, 'How the cards keep the phrase safe'));
      const ul = el('ul', 'scl-plain');
      rules.forEach((x) => ul.appendChild(el('li', null, x)));
      d.appendChild(ul);
      box.appendChild(d);
    }
  }

  function renderTen() {
    const box = $('sclTen');
    if (!box) return;
    clear(box);
    const h = el('h3', 'scl-h3', 'Ten habits that stop scams');
    h.id = 'sclTenH';
    box.appendChild(h);
    const list = arr(st.topTen).filter((x) => isObj(x) && str(x.habit)).sort((a, b) => (Number(a.rank) || 0) - (Number(b.rank) || 0));
    if (!list.length) { box.appendChild(el('p', 'scl-dim', 'The habits could not be loaded. Close the library and open it again to try again.')); return; }
    box.appendChild(el('p', 'scl-dim', 'The same list prints as the Top ten habits handout.'));
    const ol = el('ol', 'scl-plain scl-ten');
    list.forEach((x) => ol.appendChild(el('li', null, x.habit)));
    box.appendChild(ol);
  }

  function renderNums() {
    const box = $('sclNums');
    if (!box) return;
    clear(box);
    const h = el('h3', 'scl-h3', 'Useful numbers');
    h.id = 'sclNumsH';
    box.appendChild(h);
    const list = arr(st.contacts).filter((c) => isObj(c) && str(c.label) && str(c.value) && c.kind !== 'name');
    if (!list.length) { box.appendChild(el('p', 'scl-dim', 'The numbers could not be loaded. Close the library and open it again to try again.')); return; }
    const dl = el('dl', 'scl-kv');
    list.forEach((c) => { dl.append(el('dt', null, c.label), el('dd', null, c.value)); });
    box.appendChild(dl);
  }

  // ---------------------------------------------------------------------------
  // Printing (main makes the PDF and asks where to save it)
  // ---------------------------------------------------------------------------
  async function printIt(name, b, done) {
    if (st.printing) return;
    const err = $('sclPrintErr');
    hideErr(err);
    st.printing = name;
    const label = b.textContent;
    const other = [$('sclPrintCards'), $('sclPrintTen')];
    other.forEach((x) => { if (x) { x.disabled = true; x.setAttribute('aria-disabled', 'true'); } });
    b.textContent = 'Making the PDF…';
    const act = window.TMActivity && typeof window.TMActivity.start === 'function' ? window.TMActivity : null;
    const token = 'scam-lib-' + name;
    try { if (act) act.start(token, name === 'printCards' ? 'Scam library: making the safe phrase cards' : 'Scam library: making the top ten habits handout', 'scam'); } catch { /* ignore */ }
    let r;
    try { r = await call(name); } finally {
      try { if (act && typeof act.end === 'function') act.end(token); } catch { /* ignore */ }
      st.printing = '';
      b.textContent = label;
      other.forEach((x) => { if (x) { x.disabled = false; x.removeAttribute('aria-disabled'); } });
    }
    if (r.ok) { toast(done); return; }
    if (r.cancelled) { toast(str(r.error) || 'Cancelled. Nothing was saved.'); return; }
    showErr(err, r, () => printIt(name, b, done));
  }

  // ---------------------------------------------------------------------------
  // The case record (offered by scam-ui.js when a job is finished)
  // ---------------------------------------------------------------------------
  const ASKED_FOR = { 'bank-login': 'password-or-login', code: 'one-time-code', 'photo-id': 'personal-details' };
  const norm = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  // The case list's remote_tool id for the program picked at set-up, or '' if not on that short list.
  function remoteToolId(name) {
    const n = norm(name);
    if (!n) return '';
    if (/logmein|goto|fastsupport/.test(n)) return tagList('remote_tool').some((v) => v.id === 'logmein-goto') ? 'logmein-goto' : '';
    if (/screenconnect|connectwise/.test(n)) return tagList('remote_tool').some((v) => v.id === 'screenconnect') ? 'screenconnect' : '';
    if (/quickassist/.test(n)) return tagList('remote_tool').some((v) => v.id === 'quick-assist') ? 'quick-assist' : '';
    for (const v of tagList('remote_tool')) {
      if (['none', 'other', 'not-known', 'phone-screen-share'].includes(v.id)) continue;
      const vid = norm(v.id);
      const vl = norm(v.label);
      if (n === vid || n === vl || n.startsWith(vid) || (vl && n.startsWith(vl))) return v.id;
    }
    return '';
  }

  // Tags exactly as cases.js keeps them: one value for a "pick one" list,
  // a list for a "pick many" list, and only ids the library has.
  // connectHow: the set-up's "Other ways they connected" ('video', 'phone' or 'unknown').
  function buildCase(typeId, answers, toolName, connectHow) {
    const a = isObj(answers) ? answers : {};
    const tags = {};
    const rows = [];   // what the technician is shown, in order
    const has = (key, id) => tagList(key).some((v) => v.id === id);
    if (str(a.pretendedToBe) && has('pretended_to_be', a.pretendedToBe)) {
      tags.pretended_to_be = a.pretendedToBe;
      rows.push({ title: 'Who they said they were', detail: tagLabel('pretended_to_be', a.pretendedToBe) });
    }
    const pay = (Array.isArray(a.paymentMethod) ? a.paymentMethod : [a.paymentMethod]).filter((x) => typeof x === 'string' && has('payment_method', x));
    if (pay.length) {
      // The case list keeps the main one only: the first ticked.
      tags.payment_method = pay[0];
      rows.push({ title: 'How the money went (the main one)', detail: tagLabel('payment_method', pay[0]) });
    }
    const asked = [];
    if (a.connected === 'yes' && has('asked_for', 'remote-access')) asked.push('remote-access');
    for (const s of strs(a.seen)) { const id = ASKED_FOR[s]; if (id && has('asked_for', id) && !asked.includes(id)) asked.push(id); }
    if (asked.length) {
      tags.asked_for = tagList('asked_for').map((v) => v.id).filter((id) => asked.includes(id));
      rows.push({ title: 'What they asked for', detail: tags.asked_for.map((id) => tagLabel('asked_for', id)).join('; ') });
    }
    let tool = remoteToolId(toolName);
    if (!tool && str(toolName).trim() && has('remote_tool', 'other')) tool = 'other';
    // A video call or a phone's screen shared: the case list's phone-screen-share. "Don't know": not-known.
    if (!tool && (connectHow === 'video' || connectHow === 'phone') && has('remote_tool', 'phone-screen-share')) tool = 'phone-screen-share';
    if (!tool && connectHow === 'unknown' && has('remote_tool', 'not-known')) tool = 'not-known';
    if (!tool && a.connected === 'no' && has('remote_tool', 'none')) tool = 'none';
    if (tool) {
      tags.remote_tool = tool;
      rows.push({ title: 'Remote-control program', detail: tool === 'other' ? 'Another program (its name is not saved)' : tagLabel('remote_tool', tool) });
    }
    let loss = str(a.lossBand);
    const answered = !!loss && has('loss_band', loss);
    // cases.js needs a band, so an unanswered question is kept as not-said, but shown as what it is.
    if (!answered) loss = has('loss_band', 'not-said') ? 'not-said' : '';
    rows.push({ title: 'Money lost', detail: answered ? tagLabel('loss_band', loss) : 'Not answered' });
    return { input: { typeId, tags, lossBand: loss }, rows };
  }

  // The question, drawn with the app's own dialog classes: every line that
  // will be saved, as label and value, all on screen at once.
  function askCase(rows) {
    if (!window.tmModal || typeof window.tmModal.trap !== 'function') return Promise.resolve(false);
    return new Promise((resolve) => {
      const overlay = el('div', 'modal');
      const panel = el('div', 'modal__panel scl-case');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      panel.setAttribute('aria-labelledby', 'sclCaseH');
      panel.setAttribute('aria-describedby', 'sclCaseP');
      const h = el('h2', null, 'Save an anonymous case record?');
      h.id = 'sclCaseH';
      const p = el('p', 'scl-dim', 'This adds one line to the scam library\'s counts. This is everything that will be saved:');
      p.id = 'sclCaseP';
      const dl = el('dl', 'scl-case__kv');
      rows.forEach((r) => { if (r && r.title) dl.append(el('dt', null, r.title), el('dd', null, r.detail || '')); });
      const note = el('p', 'scl-dim scl-small', 'No name, no ticket number, no amount and no program name. It stays on this USB stick only, is never synced or sent anywhere, and is deleted after 24 months.');
      const foot = el('div', 'modal__actions');
      const no = btn('Do not save', 'btn--ghost');
      const yes = btn('Save the case record', 'btn--primary');
      foot.append(no, yes);
      panel.append(h, p, dl, note, foot);
      overlay.appendChild(panel);
      let release = () => {};
      const done = (v) => { release(); overlay.remove(); resolve(v); };
      no.addEventListener('click', () => done(false));
      yes.addEventListener('click', () => done(true));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) done(false); });
      document.body.appendChild(overlay);
      // Focus starts on "Do not save", so a held Enter never saves by accident.
      try { no.focus(); } catch { /* ignore */ }
      release = window.tmModal.trap(overlay, () => done(false));
    });
  }

  async function offer(o) {
    const typeId = str(o && o.typeId);
    if (!typeId || typeId === 'not-on-list') return { saved: false, reason: 'no-type' };
    if (!api() || !window.tmModal || typeof window.tmModal.trap !== 'function') return { saved: false, reason: 'unavailable' };
    // The labels come from the library; read them if the library view has not been opened yet.
    const need = [];
    if (!st.meta) need.push(call('meta').then((r) => { if (r.ok && isObj(r.data)) st.meta = r.data; return r; }));
    if (!st.tags) need.push(call('caseTags').then((r) => { if (r.ok && isObj(r.data) && isObj(r.data.case_tags)) st.tags = r.data.case_tags; return r; }));
    const res = await Promise.all(need);
    if (!st.tags || !st.meta) {
      const bad = res.find((r) => !r.ok);
      toast('The case record was not saved: ' + (str(bad && bad.error) || NO_API), true);
      return { saved: false, reason: 'library' };
    }
    const title = typeTitle(typeId);
    if (!title) return { saved: false, reason: 'no-type' };
    const c = buildCase(typeId, o && o.answers, o && o.toolName, str(o && o.connectHow));
    const rows = [{ title: 'Month', detail: thisMonthLong() }, { title: 'Type of scam', detail: title }].concat(c.rows);
    const yes = await askCase(rows);
    if (!yes) return { saved: false, reason: 'declined' };
    const r = await call('addCase', c.input);
    if (!r.ok) {
      toast('The case record was not saved. ' + (str(r.error) || 'Try again next time.'), true);
      return { saved: false, reason: 'failed' };
    }
    st.stats = null;   // read again next time the library opens
    toast('Case record saved on this USB stick.');
    return { saved: true };
  }

  // ---------------------------------------------------------------------------
  // For scam-ui.js
  // ---------------------------------------------------------------------------
  window.tmScamLibrary = {
    show() {
      if (!build()) return;
      const sIn = $('sclSearch');
      if (sIn && sIn.value !== st.search) sIn.value = st.search;
      load();
    },
    hide() { clearTimeout(st.searchTimer); },
  };
  window.tmScamCase = { offer };
})();
