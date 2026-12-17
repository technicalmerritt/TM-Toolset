'use strict';

// Create ticket for a walk-in (Group C, screens 22 and 23). A panel slides in
// from the right, like the ticket panel:
//   Step 1  Who is the customer? Always a search of Syncro's customers first,
//           so nobody is added twice. "None of these: add a new customer" is
//           the last option, under the matches.
//   Step 2  Ticket details: subject (from the job), issue type and status
//           from Syncro's own lists, and what the customer reported (the
//           ticket's first note). Then a clear confirm.
//
// Rules kept here:
//  - Nothing is created until the confirm is answered, and the Create button
//    locks after one press. Main also refuses a repeat of the same request.
//  - If Syncro did not answer, "Look for it now" must run before "Try again".
//  - Customer names and what was typed stay on screen only: nothing is saved
//    on the stick, in localStorage or in the log, and the panel is emptied
//    when it closes. Contact details typed for a new customer go only to Syncro.
//  - Syncro text is put on screen with textContent only.
//  - Not offered while a customer view is on screen.
(function () {
  const els = {};
  let S = null;   // the panel's state while it is open
  let seq = 0;    // bumps on open/close so late replies are dropped

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  function presentOn() { return !!(window.tmPresent && window.tmPresent.on()); }
  function toast(msg, isError) {
    if (presentOn()) return;
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 3200);
  }
  const api = () => window.syncroCreate;
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
  function newId() {
    try { if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID(); } catch { /* fall back */ }
    const b = new Uint8Array(16); window.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function shortDate(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '';
    // "12 Sep 2026", as drawn (en-GB's short month is "Sept" in newer engines).
    const d = new Date(ms);
    return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getFullYear();
  }
  const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
  const NAME_RE = /^[\p{L}][\p{L}\p{M} .'’-]{0,39}$/u;
  const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[A-Za-z]{2,24}$/;
  const PHONE_RE = /^\+?[0-9 ()-]{7,24}$/;
  function contactOk(v) { const c = String(v || '').trim(); return EMAIL_RE.test(c) || (PHONE_RE.test(c) && (c.match(/\d/g) || []).length >= 7); }

  // ---------- open / close ----------
  function open(opener) {
    if (S || presentOn()) return;
    if (!api()) { toast('This version of the app cannot create tickets. Update the app, then try again.', true); return; }
    seq++;
    const job = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null;
    S = {
      opener: opener || document.activeElement, step: 1, query: '', results: null, more: false, picked: null, // picked: { id, name } | 'new'
      fresh: { first: '', last: '', contact: '' }, searching: false,
      jobName: job && job.name ? String(job.name).slice(0, 60) : '', subject: '', subjectEdited: false, reported: '',
      options: null, issueType: '', status: '', requestId: '', busy: false, outcome: null, lookedOk: false,
    };
    S.subject = S.jobName;
    els.wrap.hidden = false;
    document.addEventListener('keydown', onKey, true);
    render();
    setTimeout(() => { if (S && els.search) els.search.focus(); }, 0);
  }
  function close() {
    if (!S || S.busy) return;
    const back = S.opener;
    S = null;
    seq++;
    document.removeEventListener('keydown', onKey, true);
    els.body.textContent = '';
    els.foot.textContent = '';
    els.result.textContent = '';
    els.wrap.hidden = true;
    els.search = null;
    if (back && document.contains(back) && back.offsetParent !== null) { try { back.focus(); } catch { /* ignore */ } return; }
    // The opener (the picker's Create entry) has usually closed: go to the ticket box.
    const box = ['ticketPickBtn', 'ticketInput', 'ticketClear'].map((x) => document.getElementById(x)).find((n) => n && n.offsetParent !== null);
    if (box) { try { box.focus(); } catch { /* ignore */ } }
  }
  function onKey(e) {
    if (!S) return;
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
    if (document.getElementById('tmPromptModal')) return; // the confirm has the keyboard
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const nodes = Array.from(els.panel.querySelectorAll('button, select, input, textarea, [tabindex]:not([tabindex="-1"])')).filter((n) => !n.disabled && n.offsetParent !== null);
    if (!nodes.length) { e.preventDefault(); els.panel.focus(); return; }
    const first = nodes[0], last = nodes[nodes.length - 1];
    const at = document.activeElement;
    if (!els.panel.contains(at) || at === els.panel) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  // ---------- step 1: who is the customer? ----------
  function thisPcIds() {
    try { return new Set((window.tmThisPc && window.tmThisPc.customerIds ? window.tmThisPc.customerIds() : []).map(String)); } catch { return new Set(); }
  }
  async function search() {
    if (!S || S.searching) return;
    const q = (els.search ? els.search.value : '').replace(/\s+/g, ' ').trim();
    S.query = q;
    if (q.length < 2) { status('Type at least 2 letters of the customer’s name, or their phone number or email.', true); return; }
    const mine = seq;
    S.searching = true; S.picked = null;
    status('Searching Syncro…');
    renderFoot();
    let r;
    try { r = await api().searchCustomers(q); } catch { r = { ok: false, error: 'The app could not reach Syncro. Check the connection, then search again.' }; }
    if (!S || mine !== seq) return;
    S.searching = false;
    if (!r || !r.ok) { S.results = null; status((r && r.error) || 'Syncro did not answer. Try again.', true); renderStep1Results(); renderFoot(); return; }
    const pcIds = thisPcIds();
    const list = (r.data.customers || []).map((c) => Object.assign({}, c, { thisPc: pcIds.has(String(c.id)) }));
    // This PC's customer first; otherwise as Syncro sent them.
    list.sort((a, b) => (b.thisPc ? 1 : 0) - (a.thisPc ? 1 : 0));
    const names = {};
    list.forEach((c) => { const k = c.name.toLowerCase(); names[k] = (names[k] || 0) + 1; });
    list.forEach((c) => { c.sameName = names[c.name.toLowerCase()] > 1 && !c.thisPc; });
    S.results = list; S.more = !!r.data.more;
    if (list.length === 1 && list[0].thisPc) S.picked = { id: list[0].id, name: list[0].name };
    status(list.length ? plural(list.length, 'customer') + ' in Syncro ' + (list.length === 1 ? 'matches' : 'match') + ' “' + q + '”.' + (S.more ? ' Only the first ' + list.length + ' are shown: type more of the name to narrow it down.' : '')
      : 'No customers in Syncro match “' + q + '”. Check the spelling, try their phone number or email, or add a new customer.');
    renderStep1Results();
    renderFoot();
  }
  function status(text, bad) {
    if (!els.stat) return;
    els.stat.textContent = text || '';
    els.stat.classList.toggle('tkc__stat--bad', !!bad);
  }
  function radio(name, checked) { const r = el('input'); r.type = 'radio'; r.name = name; r.checked = !!checked; return r; }
  function renderStep1Results() {
    const host = els.cands;
    if (!host) return;
    host.textContent = '';
    if (!S.results) return;
    S.results.forEach((c, i) => {
      const lab = el('label', 'bk-mode bk-card tkc-cand' + (S.picked && S.picked !== 'new' && S.picked.id === c.id ? ' bk-card--on' : ''));
      const r = radio('tkcWho', S.picked && S.picked !== 'new' && S.picked.id === c.id);
      r.id = 'tkcCand' + i;
      r.addEventListener('change', () => { S.picked = { id: c.id, name: c.name }; renderStep1Results(); renderFoot(); });
      const body = el('div', 'bk-mode__body');
      const top = el('div', 'bk-card__top');
      top.appendChild(el('h4', null, c.name));
      const pills = el('div', 'bk-marks');
      if (c.thisPc) pills.appendChild(el('span', 'bk-badge bk-badge--ok', 'This PC is saved under them'));
      else if (c.sameName) pills.appendChild(el('span', 'bk-badge bk-badge--sys', 'Same name'));
      top.appendChild(pills);
      const dl = el('dl', 'bk-dl');
      dl.appendChild(el('dt', null, 'Earlier tickets'));
      dl.appendChild(el('dd', null, c.tickets == null ? 'Not known' : c.tickets === 0 ? 'None' : c.tickets + (c.newest ? ' · ' + (c.tickets > 1 ? 'newest ' : '') + shortDate(c.newest) : '')));
      dl.appendChild(el('dt', null, 'Business'));
      dl.appendChild(el('dd', null, c.business || 'None'));
      body.append(top, dl);
      lab.append(r, body);
      host.appendChild(lab);
    });
    // Adding a new customer: the last option, only after a search.
    const box = el('div', 'tkc-new' + (S.picked === 'new' ? ' tkc-new--on' : ''));
    const head = el('label', 'tkc-new__head');
    const r = radio('tkcWho', S.picked === 'new');
    r.id = 'tkcNew';
    r.addEventListener('change', () => { S.picked = 'new'; renderStep1Results(); renderFoot(); const f = document.getElementById('tkcFirst'); if (f) f.focus(); });
    head.append(r, el('strong', null, 'None of these: add a new customer'));
    box.appendChild(head);
    const form = el('div', 'tkc-form');
    const field = (id, label, key, wide, type) => {
      const w = el('label', 'field tkc-fld' + (wide ? ' tkc-fld--wide' : ''));
      w.htmlFor = id;
      w.appendChild(el('span', null, label));
      const inp = el('input'); inp.id = id; inp.type = type || 'text'; inp.autocomplete = 'off'; inp.maxLength = key === 'contact' ? 120 : 40; inp.value = S.fresh[key];
      inp.disabled = S.picked !== 'new';
      inp.addEventListener('input', () => { S.fresh[key] = inp.value; renderFoot(); });
      w.appendChild(inp);
      return w;
    };
    form.append(field('tkcFirst', 'First name', 'first'), field('tkcLast', 'Last name', 'last'), field('tkcContact', 'Phone or email (at least one)', 'contact', true));
    box.appendChild(form);
    host.appendChild(box);
  }
  function step1Ready() {
    if (!S || S.searching) return false;
    if (S.picked === 'new') return NAME_RE.test(S.fresh.first.trim()) && NAME_RE.test(S.fresh.last.trim()) && contactOk(S.fresh.contact);
    return !!(S.picked && S.picked.id);
  }
  function whoName() {
    if (!S) return '';
    if (S.picked === 'new') return (S.fresh.first.trim() + ' ' + S.fresh.last.trim()).trim();
    return S.picked ? S.picked.name : '';
  }

  // ---------- step 2: ticket details ----------
  async function loadOptions() {
    const mine = seq;
    let r;
    try { r = await api().ticketOptions(); } catch { r = { ok: false, error: 'The app could not reach Syncro. Check the connection, then try again.' }; }
    if (!S || mine !== seq) return;
    if (!r || !r.ok) { S.options = { error: (r && r.error) || 'Syncro did not send its lists. Try again.' }; render(); return; }
    S.options = r.data;
    if (!S.issueType) S.issueType = r.data.defaults && r.data.issueTypes.includes(r.data.defaults.issueType) ? r.data.defaults.issueType : '';
    if (!S.status) S.status = r.data.defaults && r.data.statuses.includes(r.data.defaults.status) ? r.data.defaults.status : '';
    render();
  }
  // The subject follows what the customer reported until it is edited by hand:
  // "Tune-up: slow and noisy laptop".
  function autoSubject() {
    if (S.subjectEdited) return;
    const first = S.reported.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '').slice(0, 80);
    S.subject = S.jobName ? (first ? S.jobName + ': ' + lowerFirst(first) : S.jobName) : first;
    if (els.subject) els.subject.value = S.subject;
  }
  function step2Ready() {
    if (!S || !S.options || S.options.error) return false;
    const subj = S.subject.replace(/\s+/g, ' ').trim();
    if (!subj || subj.length > 120) return false;
    if (S.options.issueTypes.length && !S.options.issueTypes.includes(S.issueType)) return false;
    return true;
  }
  function select(id, list, value, placeholder, onPick) {
    const s = el('select', 'select tkp__select');
    s.id = id;
    if (placeholder != null) { const o = el('option', null, placeholder); o.value = ''; s.appendChild(o); }
    for (const v of list) { const o = el('option', null, v); o.value = v; s.appendChild(o); }
    s.value = value;
    s.addEventListener('change', () => { onPick(s.value); renderFoot(); });
    return s;
  }

  async function create() {
    if (!S || S.busy || !step2Ready()) return;
    const who = whoName();
    const subject = S.subject.replace(/\s+/g, ' ').trim();
    const extra = [S.issueType, S.status].filter(Boolean).join(', ');
    const ok = await window.tmConfirm({
      title: 'Create a ticket in Syncro?',
      message: (S.picked === 'new' ? 'A new customer, ' + who + ', and a new ticket for them: ' : 'A new ticket for ' + who + ': ') + '“' + subject + '”' + (extra ? ' (' + extra + ')' : '') + '. ' +
        'It is made in Syncro straight away. If anything is wrong, change or close it in Syncro.',
      okLabel: 'Create ticket', cancelLabel: 'Cancel',
    });
    if (!ok || !S || S.busy) return;
    const mine = seq;
    if (!S.requestId) S.requestId = newId();
    S.busy = true; S.outcome = null;
    renderFoot(); renderResult();
    const args = { requestId: S.requestId, subject, issueType: S.issueType, status: S.status, reported: S.reported };
    if (S.picked === 'new') args.newCustomer = { first: S.fresh.first.trim(), last: S.fresh.last.trim(), contact: S.fresh.contact.trim() };
    else args.customerId = S.picked.id;
    let r;
    try { r = await api().createTicket(args); } catch { r = { ok: false, unknown: true, error: 'The app lost touch with Syncro.' }; }
    if (!S || mine !== seq) return;
    S.busy = false;
    if (r && r.ok) { await loaded(r.data.number, false); return; }
    S.outcome = r && r.unknown ? { kind: 'unknown', error: r.error } : { kind: r && r.customerUnknown ? 'deadend' : 'bad', error: (r && r.error) || 'Syncro did not create the ticket.' };
    S.lookedOk = false;
    renderFoot(); renderResult();
  }
  async function loaded(number, found) {
    S.outcome = { kind: 'ok', number: String(number), found };
    renderFoot(); renderResult();
    if (window.activeTicket && window.activeTicket.load) await window.activeTicket.load(String(number));
  }
  async function lookNow() {
    if (!S || S.busy || !S.requestId) return;
    const mine = seq;
    S.busy = true;
    renderResult(); renderFoot();
    let r;
    try { r = await api().findNewTicket(S.requestId); } catch { r = { ok: false, error: 'The app could not reach Syncro.' }; }
    if (!S || mine !== seq) return;
    S.busy = false;
    if (r && r.ok && r.data.tickets.length) { await loaded(r.data.tickets[0].number, true); return; }
    if (r && r.ok) { S.lookedOk = true; S.outcome = { kind: 'none' }; }
    else S.outcome = { kind: 'unknown', error: r && r.error, lookFailed: true };
    renderResult(); renderFoot();
  }

  // ---------- drawing ----------
  function render() {
    if (!S) return;
    els.note.textContent = S.step === 1 ? 'Step 1 of 2 · Who is the customer?' : 'Step 2 of 2 · Ticket details';
    els.body.textContent = '';
    els.result.textContent = '';
    if (S.step === 1) {
      const row = el('div', 'tkp__row');
      const lab = el('label', 'tm-sr-only', 'Search Syncro’s customers by name, phone or email');
      lab.htmlFor = 'tkcSearch';
      const inp = el('input', 'tkc-search tkp__grow');
      inp.id = 'tkcSearch'; inp.type = 'search'; inp.autocomplete = 'off'; inp.maxLength = 60; inp.value = S.query;
      inp.placeholder = 'Name, phone or email';
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); search(); } });
      const go = btn('btn', 'Search'); go.id = 'tkcSearchBtn';
      go.addEventListener('click', search);
      row.append(lab, inp, go);
      els.search = inp;
      const st = el('p', 'tkc__stat'); st.id = 'tkcStat'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
      els.stat = st;
      const cands = el('div', 'tkc-cands'); cands.setAttribute('role', 'radiogroup'); cands.setAttribute('aria-label', 'Customers that match');
      els.cands = cands;
      els.body.append(row, st, cands);
      if (S.results) { renderStep1Results(); status(S.results.length ? plural(S.results.length, 'customer') + ' in Syncro ' + (S.results.length === 1 ? 'matches' : 'match') + ' “' + S.query + '”.' : 'No customers in Syncro match “' + S.query + '”.'); }
      else status('Search first, so nobody is added twice. Searching only reads Syncro.');
    } else {
      const form = el('div', 'tkc-form');
      const cust = el('div', 'field tkc-fld tkc-fld--wide');
      cust.appendChild(el('span', null, 'Customer'));
      const crow = el('div', 'tkp__row');
      const nm = el('strong', 'tkp__grow', whoName() + (S.picked === 'new' ? ' (new customer)' : ''));
      const ch = btn('btn btn--sm btn--ghost', 'Change'); ch.id = 'tkcChange';
      ch.disabled = S.busy || !!(S.outcome && S.outcome.kind !== 'bad');
      ch.addEventListener('click', () => { if (S.busy) return; S.step = 1; S.requestId = ''; S.outcome = null; render(); });
      crow.append(nm, ch);
      cust.appendChild(crow);
      form.appendChild(cust);
      const subj = el('label', 'field tkc-fld tkc-fld--wide'); subj.htmlFor = 'tkcSubject';
      subj.appendChild(el('span', null, 'Subject'));
      const si = el('input'); si.id = 'tkcSubject'; si.type = 'text'; si.maxLength = 120; si.autocomplete = 'off'; si.value = S.subject;
      si.addEventListener('input', () => { S.subject = si.value; S.subjectEdited = true; renderFoot(); });
      els.subject = si;
      subj.appendChild(si);
      form.appendChild(subj);
      if (!S.options) {
        form.appendChild(el('p', 'tkp__state tkc-fld--wide', 'Reading Syncro’s issue types and statuses…'));
        loadOptions();
      } else if (S.options.error) {
        const p = el('p', 'tkp__state tkp__state--error tkc-fld--wide', S.options.error);
        const again = btn('btn btn--sm', 'Try again'); again.addEventListener('click', () => { S.options = null; render(); });
        form.append(p, again);
      } else {
        const it = el('label', 'field tkc-fld'); it.htmlFor = 'tkcIssue';
        it.appendChild(el('span', null, 'Issue type'));
        it.appendChild(S.options.issueTypes.length ? select('tkcIssue', S.options.issueTypes, S.issueType, S.issueType ? null : 'Choose…', (v) => { S.issueType = v; })
          : el('span', 'tkp__dim', 'Syncro has no issue types set up'));
        const stl = el('label', 'field tkc-fld'); stl.htmlFor = 'tkcStatus';
        stl.appendChild(el('span', null, 'Status'));
        stl.appendChild(select('tkcStatus', S.options.statuses, S.status, S.status ? null : 'Syncro’s default', (v) => { S.status = v; }));
        form.append(it, stl);
      }
      const rep = el('label', 'field tkc-fld tkc-fld--wide'); rep.htmlFor = 'tkcReported';
      rep.appendChild(el('span', null, 'What the customer reported (first note on the ticket)'));
      const ta = el('textarea'); ta.id = 'tkcReported'; ta.rows = 4; ta.maxLength = 2000; ta.value = S.reported;
      ta.placeholder = 'In their words. Don’t type passwords here.';
      ta.addEventListener('input', () => { S.reported = ta.value; autoSubject(); renderFoot(); });
      rep.appendChild(ta);
      form.appendChild(rep);
      els.body.appendChild(form);
    }
    renderFoot();
    renderResult();
  }
  function renderFoot() {
    if (!S) return;
    els.foot.textContent = '';
    const done = S.outcome && (S.outcome.kind === 'ok' || S.outcome.kind === 'unknown' || S.outcome.kind === 'none' || S.outcome.kind === 'deadend');
    els.x.disabled = S.busy;
    if (S.step === 1) {
      const c = btn('btn btn--ghost', 'Cancel'); c.addEventListener('click', close);
      const n = btn('btn btn--primary', 'Next: ticket details'); n.id = 'tkcNext';
      n.disabled = !step1Ready();
      n.addEventListener('click', () => { if (!step1Ready()) return; S.step = 2; render(); setTimeout(() => { const f = document.getElementById('tkcReported'); if (f && S && S.step === 2) f.focus(); }, 0); });
      els.foot.append(c, n);
      return;
    }
    if (done) return; // the result box has the next buttons
    const b = btn('btn btn--ghost', 'Back'); b.disabled = S.busy;
    b.addEventListener('click', () => { if (S.busy) return; S.step = 1; S.requestId = ''; S.outcome = null; render(); });
    const go = btn('btn btn--primary', S.busy ? 'Creating…' : (S.outcome && S.outcome.kind === 'bad' ? 'Try again…' : 'Create ticket…'));
    go.id = 'tkcCreate';
    go.disabled = S.busy || !step2Ready();
    go.addEventListener('click', create);
    els.foot.append(b, go);
  }
  function renderResult() {
    const host = els.result;
    host.textContent = '';
    if (!S || !S.outcome) { if (S && S.busy) host.appendChild(el('p', 'tkp__state', S.requestId ? 'Talking to Syncro…' : '')); return; }
    const o = S.outcome;
    const box = el('div', 'bk-panel bk-result tkc-res ' + (o.kind === 'ok' ? 'bk-result--ok' : o.kind === 'none' ? 'bk-result--warn' : 'bk-result--bad'));
    const who = whoName();
    if (o.kind === 'ok') {
      box.appendChild(el('h4', null, o.found ? 'Found ticket #' + o.number + ' in Syncro and loaded it' : 'Ticket #' + o.number + ' created and loaded'));
      box.appendChild(el('p', null, 'It’s in the top bar now, so the checklist, the quote and the report all use it.'));
      const row = el('div', 'bk-actions');
      const c = btn('btn btn--sm btn--primary', 'Close'); c.id = 'tkcDone'; c.addEventListener('click', close);
      row.appendChild(c); box.appendChild(row);
    } else if (o.kind === 'unknown') {
      box.appendChild(el('h4', null, o.lookFailed ? 'The app still can’t reach Syncro' : 'Syncro didn’t answer, so the app can’t tell if the ticket was made'));
      box.appendChild(el('p', null, o.lookFailed ? ((o.error ? String(o.error).replace(/[.\s]+$/, '') + '. ' : '') + 'Check the connection, then look again. Don’t make the ticket again until the look has worked.')
        : 'Check ' + who + '’s tickets in Syncro before you try again, so it isn’t made twice.'));
      const row = el('div', 'bk-actions');
      const look = btn('btn btn--sm', S.busy ? 'Looking…' : 'Look for it now'); look.id = 'tkcLook'; look.disabled = S.busy;
      look.addEventListener('click', lookNow);
      const c = btn('btn btn--sm btn--ghost', 'Close'); c.disabled = S.busy; c.addEventListener('click', close);
      row.append(look, c); box.appendChild(row);
    } else if (o.kind === 'none') {
      box.appendChild(el('h4', null, 'No new ticket was found'));
      box.appendChild(el('p', null, 'Syncro has no ticket for ' + who + ' with this subject from the last few minutes, so it was not made. You can try again now.'));
      const row = el('div', 'bk-actions');
      const again = btn('btn btn--sm btn--primary', S.busy ? 'Creating…' : 'Try again'); again.id = 'tkcRetry'; again.disabled = S.busy || !S.lookedOk;
      again.addEventListener('click', retry);
      const c = btn('btn btn--sm btn--ghost', 'Close'); c.disabled = S.busy; c.addEventListener('click', close);
      row.append(again, c); box.appendChild(row);
    } else {
      box.appendChild(el('h4', null, 'The ticket was not created'));
      box.appendChild(el('p', null, o.error));
      if (o.kind === 'deadend') {
        const row = el('div', 'bk-actions');
        const c = btn('btn btn--sm btn--ghost', 'Close'); c.addEventListener('click', close);
        row.appendChild(c); box.appendChild(row);
      }
    }
    host.appendChild(box);
    // A new outcome takes the keyboard to its heading: the Create button it
    // came from has gone, and the heading says what happened.
    if (S.focusedOutcome !== o) {
      S.focusedOutcome = o;
      const h = box.querySelector('h4');
      setTimeout(() => { if (h && document.contains(h) && !document.getElementById('tmPromptModal')) { h.tabIndex = -1; try { h.focus(); } catch { /* ignore */ } } }, 0);
    }
  }
  // After "Look for it now" found nothing: the same request goes again (main
  // reuses a customer it already added for it), straight away, no second confirm.
  async function retry() {
    if (!S || S.busy || !S.lookedOk) return;
    const mine = seq;
    S.busy = true; S.lookedOk = false;
    renderResult(); renderFoot();
    const args = { requestId: S.requestId, subject: S.subject.replace(/\s+/g, ' ').trim(), issueType: S.issueType, status: S.status, reported: S.reported };
    if (S.picked === 'new') args.newCustomer = { first: S.fresh.first.trim(), last: S.fresh.last.trim(), contact: S.fresh.contact.trim() };
    else args.customerId = S.picked.id;
    let r;
    try { r = await api().createTicket(args); } catch { r = { ok: false, unknown: true, error: 'The app lost touch with Syncro.' }; }
    if (!S || mine !== seq) return;
    S.busy = false;
    if (r && r.ok) { await loaded(r.data.number, false); return; }
    S.outcome = r && r.unknown ? { kind: 'unknown', error: r.error } : { kind: 'bad', error: (r && r.error) || 'Syncro did not create the ticket.' };
    renderResult(); renderFoot();
  }

  window.tmTicketCreate = Object.freeze({ open: (opener) => open(opener), isOpen: () => !!S });

  window.addEventListener('DOMContentLoaded', () => {
    const wrap = el('div', 'tkp-wrap'); wrap.id = 'ticketCreateWrap'; wrap.hidden = true;
    const back = el('div', 'tkp-backdrop');
    back.addEventListener('click', () => close());
    const panel = el('aside', 'tkp tkc'); panel.id = 'ticketCreate';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'tkcTitle'); panel.setAttribute('aria-describedby', 'tkcNote'); panel.tabIndex = -1;
    const head = el('div', 'tkp__head');
    const ht = el('div', 'tkp__headtext');
    const h = el('h2', 'tkp__title', 'Create a ticket'); h.id = 'tkcTitle';
    const note = el('p', 'tkp__note'); note.id = 'tkcNote';
    ht.append(h, note);
    const x = btn('tkp__x', '×'); x.setAttribute('aria-label', 'Close Create a ticket'); x.title = 'Close (Esc)';
    x.addEventListener('click', () => close());
    head.append(ht, x);
    const body = el('div', 'tkp__body');
    const result = el('div', 'tkc-result'); result.setAttribute('role', 'status'); result.setAttribute('aria-live', 'polite');
    const foot = el('div', 'modal__actions tkc-foot');
    panel.append(head, body, foot, result);
    wrap.append(back, panel);
    document.body.appendChild(wrap);
    Object.assign(els, { wrap, panel, note, body, foot, result, x });
    // A customer view coming on closes the panel (nothing can be sent while it is on).
    if (window.tmPresent && window.tmPresent.onChange) window.tmPresent.onChange((on) => { if (on && S && !S.busy) close(); });
  });
})();
