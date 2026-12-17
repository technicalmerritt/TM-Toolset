'use strict';

// "Diagnosis and quote": tick what the checks found and the work needed, then
// post a private diagnosis note, add the lines to the ticket, or make a Syncro
// estimate, all from one dialog. Opened from the job bar (jobs-ui.js), the
// ticket box's Quote button and the Parts tab, through window.tmDiagnosis.
//
// - What we found: the short results the tools reported in this run
//   (window.TMJobs.results(), already cleaned to a small safe vocabulary).
// - Labour and services: the owner's price list from the Parts & Quotes tab.
// - Parts: the part last priced on the Parts & Quotes tab.
// - Prices and VAT come from the Parts tab itself (window.TMPartsPricing), so
//   the sums are the same as there. The trade cost only goes into the Syncro
//   line, as "Add to ticket" on the Parts tab does. It is never shown here and
//   never goes in the note.
// - Nothing is stored: no localStorage, no file. The customer's name is shown
//   on screen only. Not offered in PC Builder's Customer view.
// - Lines are not idempotent, so the buttons lock while sending and after a
//   send, and a part-way failure says exactly which lines went in.
(function () {
  const RECO_MAX = 300;
  const QTY_MAX = 20;
  const LINES_MAX = 30;
  const NOTE_LABEL = 'Post diagnosis note only';
  const NOTE_DONE = 'Note posted';
  // Results that are about the paperwork, not the PC.
  const NOT_FINDINGS = new Set(['quote', 'report', 'asset', 'agent', 'emsisoft', 'intake', 'qc']);
  const RANK = { bad: 0, warn: 1, '': 2, ok: 3 };

  let dlg = null; // the open dialog, see open()

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const money = (n) => '£' + r2(n).toFixed(2);
  function esc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function toast(msg, isError) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 3200);
  }
  function customerView() {
    if (window.tmPresent) return window.tmPresent.on();
    const p = document.getElementById('panel-pcbuilder');
    return !!(p && !p.hidden && p.getAttribute('data-view') === 'customer');
  }
  function currentTicket() {
    const t = window.activeTicket && window.activeTicket.get ? window.activeTicket.get() : null;
    return t && t.id != null ? t : null;
  }
  const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));

  // ---- what the dialog offers ----
  function findings() {
    let list = [];
    try { list = (window.TMJobs && window.TMJobs.results) ? window.TMJobs.results() : []; } catch { list = []; }
    return (Array.isArray(list) ? list : [])
      .filter((r) => r && typeof r.text === 'string' && r.text && !NOT_FINDINGS.has(r.key))
      .map((r) => ({ key: String(r.key), text: String(r.label || 'Check') + ': ' + lowerFirst(r.text), kind: Object.prototype.hasOwnProperty.call(RANK, r.kind) ? r.kind : '' }))
      .sort((a, b) => RANK[a.kind] - RANK[b.kind]);
  }
  function pricing() {
    const P = window.TMPartsPricing;
    if (!P) return null;
    return {
      includeVat: !!P.includeVat(),
      addVat: (ex) => P.addVat(ex),
      services: P.services().filter((s) => s && s.name).slice(0, 40),
      part: P.lastPart(),
    };
  }

  // The ticked lines, in the order they are sent.
  function chosenLines() {
    const d = dlg;
    const out = [];
    d.svcRows.forEach((row) => {
      if (!row.box.checked) return;
      const q = qtyOf(row.qty);
      out.push({ name: row.s.name, description: row.s.name, quantity: q, price: r2(row.s.price), taxable: d.price.includeVat && row.s.taxable !== false, product: false });
    });
    if (d.partBox && d.partBox.checked && d.price.part) {
      const p = d.price.part;
      out.push({ name: p.name, description: p.description, quantity: 1, price: r2(p.price), cost: r2(p.cost), taxable: d.price.includeVat, product: true });
    }
    return out;
  }
  function qtyOf(input) {
    const v = Number(input.value);
    return Number.isInteger(v) && v >= 1 && v <= QTY_MAX ? v : (v > QTY_MAX ? QTY_MAX : 1);
  }
  // Same rule as the Parts tab: each line in pence, then VAT on it when it is taxable.
  function totals(lines) {
    let ex = 0, inc = 0;
    for (const ln of lines) {
      const lineEx = r2(ln.price * ln.quantity);
      ex = r2(ex + lineEx);
      inc = r2(inc + (ln.taxable ? dlg.price.addVat(lineEx) : lineEx));
    }
    return { ex, inc };
  }
  function chosenFindings() { return dlg.findRows.filter((r) => r.box.checked).map((r) => r.f.text); }
  function recommended() { return dlg.reco ? dlg.reco.value.replace(/\s+/g, ' ').trim().slice(0, RECO_MAX) : ''; }

  // The private note: findings, the recommended line, the quoted lines at the
  // customer's prices and the totals. No trade prices, no supplier codes.
  function noteHtml() {
    const f = chosenFindings();
    const reco = recommended();
    const lines = chosenLines();
    let h = '<p><strong>Diagnosis</strong></p>';
    if (f.length) h += '<p>What we found:</p><ul>' + f.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>';
    if (reco) h += '<p><strong>Recommended:</strong> ' + esc(reco) + '</p>';
    if (lines.length) {
      const t = totals(lines);
      h += '<p><strong>Quote</strong> (prices ex VAT)</p><ul>' + lines.map((ln) => '<li>' + ln.quantity + ' × ' + esc(ln.name) + ': ' + money(ln.price * ln.quantity) + '</li>').join('') + '</ul>';
      h += '<p>Total ex VAT: ' + money(t.ex) + '<br>Total including VAT: ' + money(t.inc) + (dlg.price.includeVat ? '' : ' (no VAT added)') + '</p>';
    }
    h += '<p><em>Prepared with TM Toolset · ' + esc(new Date().toLocaleDateString('en-GB')) + '</em></p>';
    return h;
  }

  // ---- state shown in the dialog ----
  function refresh() {
    const d = dlg;
    if (!d || !d.totalEx) return;
    const t = totals(chosenLines());
    d.totalEx.textContent = money(t.ex);
    d.totalInc.textContent = money(t.inc);
    setButtons();
  }
  function setButtons() {
    const d = dlg;
    if (!d || !d.actNote) return;
    // After a note went in, the button stays off (and says so) until the note would say something new.
    d.actNote.disabled = d.busy || !!d.notePosted;
    if (!d.busy) d.actNote.textContent = d.notePosted ? NOTE_DONE : NOTE_LABEL;
    d.actLines.disabled = d.busy || d.locked;
    d.actEst.disabled = d.busy || d.locked;
    d.closeX.disabled = d.busy;
    // A button that was pressed and is now locked drops the keyboard focus onto
    // the page behind; keep it in the dialog, on the close button.
    if (!d.busy && d.overlay.isConnected && (document.activeElement === document.body || !document.activeElement)) { try { d.closeX.focus(); } catch { /* ignore */ } }
  }
  function status(msg, bad) {
    const d = dlg;
    if (!d || !d.status) return;
    d.status.textContent = '';
    d.status.className = 'dxq__status' + (bad ? ' dxq__status--bad' : '');
    if (msg) d.status.appendChild(el('p', null, msg));
  }
  // Exactly which lines went in and which did not.
  function report(head, added, missed, tail, bad) {
    const d = dlg;
    if (!d || !d.status) return;
    status(head, bad);
    if (added.length) {
      d.status.appendChild(el('p', 'dxq__rhead', 'Added:'));
      const ul = el('ul', 'dxq__rlist'); added.forEach((x) => ul.appendChild(el('li', null, x))); d.status.appendChild(ul);
    }
    if (missed.length) {
      d.status.appendChild(el('p', 'dxq__rhead', 'Not added:'));
      const ul = el('ul', 'dxq__rlist'); missed.forEach((x) => ul.appendChild(el('li', null, x))); d.status.appendChild(ul);
    }
    if (tail) d.status.appendChild(el('p', null, tail));
  }
  // Still the same dialog, and still the same ticket it was opened for?
  function stillSame(d) {
    const t = currentTicket();
    return dlg === d && !d.closed && !!t && !!d.ticket && String(t.id) === String(d.ticket.id);
  }

  // ---- actions ----
  async function postNote() {
    const d = dlg;
    if (!d || d.busy || !d.ticket) return;
    if (!chosenFindings().length && !recommended() && !chosenLines().length) { status('Tick at least one finding or line, or type what you recommend, then post the note.', true); return; }
    if (!window.tmSyncroPost) { status('This version of the app cannot post notes. Update the app, then try again.', true); return; }
    d.busy = true; setButtons(); status('');
    try {
      if (!stillSame(d)) return;
      // tmSyncroPost asks the wrong-customer guard itself, posts a private note and
      // says how it went. It resolves { ok: true } only when Syncro took the note.
      const html = noteHtml();
      const key = noteKey(); // what is being posted (it may be edited while it goes)
      const r = await window.tmSyncroPost(d.actNote, 'Diagnosis and quote', html);
      if (r && r.ok === true && dlg === d) {
        d.postedKey = key;
        d.notePosted = noteKey() === key;
        status('Note posted to ticket #' + d.ticket.number + '. Change the diagnosis to post another.');
      }
    } catch { status('The note could not be posted. Check the connection, then try again.', true); }
    finally { if (dlg === d) { d.busy = false; setButtons(); } }
  }
  // What the note would say, without the date line, so it can be told whether it changed.
  function noteKey() { return noteHtml().replace(/<p><em>Prepared with TM Toolset[\s\S]*$/, ''); }
  // A change to the findings, the recommended line or the lines: the note can be posted
  // again. Changed back to exactly the note already posted, it would be a duplicate: off.
  function noteEdited() {
    const d = dlg;
    if (!d || !d.postedKey || d.busy) return;
    const same = noteKey() === d.postedKey;
    if (same === !!d.notePosted) return;
    d.notePosted = same;
    setButtons();
  }

  async function confirmSend(d, lines, what, okLabel) {
    const t = totals(lines);
    const n = lines.length;
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm(what === 'estimate' ? 'Create this estimate' : 'Add these lines to the ticket'))) return false;
    if (!stillSame(d)) return false;
    const ok = await window.tmConfirm({
      title: what === 'estimate' ? 'Create an estimate in Syncro?' : 'Add ' + plural(n, 'line') + ' to the ticket?',
      message: 'Ticket #' + d.ticket.number + ' · ' + (d.ticket.customerName || 'Customer') + '\n' +
        plural(n, 'line') + ', total ' + money(t.ex) + ' ex VAT (' + money(t.inc) + ' including VAT).\n' +
        (what === 'estimate' ? 'The estimate is made in Syncro straight away.' : 'Each line goes on the ticket straight away.'),
      okLabel,
      cancelLabel: 'Cancel',
    });
    return !!ok && stillSame(d);
  }

  async function addLines() {
    const d = dlg;
    if (!d || d.busy || d.locked || !d.ticket) return;
    const lines = chosenLines();
    if (!lines.length) { status('Tick at least one service or part first.', true); return; }
    if (lines.length > LINES_MAX) { status('Untick some lines: up to ' + LINES_MAX + ' can be sent at once.', true); return; }
    if (!(window.syncro && window.syncro.addTicketPart)) { status('This version of the app cannot add lines. Update the app, then try again.', true); return; }
    d.busy = true; setButtons(); status('');
    let sent = false;
    const added = [], missed = [];
    try {
      if (!(await confirmSend(d, lines, 'lines', 'Add ' + plural(lines.length, 'line')))) { if (dlg === d) status('Nothing was sent.'); return; }
      status('Adding lines to ticket #' + d.ticket.number + '…');
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        if (!stillSame(d)) { lines.slice(i).forEach((x) => missed.push(x.name)); break; }
        sent = true;
        let r;
        try {
          const args = { ticketId: d.ticket.id, name: ln.name, description: ln.description, quantity: ln.quantity, price: ln.price, taxable: ln.taxable, syncProduct: ln.product };
          if (ln.cost != null) args.cost = ln.cost;
          r = await window.syncro.addTicketPart(args);
        } catch { r = { ok: false, error: 'the app could not reach Syncro' }; }
        if (r && r.ok) { added.push(ln.quantity + ' × ' + ln.name); continue; }
        const why = String((r && (r.error || r.message)) || 'Syncro did not add it').replace(/[.\s]+$/, '');
        missed.push(ln.quantity + ' × ' + ln.name + ' (' + why + ')');
        lines.slice(i + 1).forEach((x) => missed.push(x.quantity + ' × ' + x.name + ' (not tried)'));
        break;
      }
    } finally {
      if (sent) d.locked = true;
      if (dlg === d) { d.busy = false; setButtons(); }
    }
    if (!sent) return;
    if (dlg !== d) {
      if (added.length) setTimeout(() => toast('The ticket changed, so the quote was closed. ' + plural(added.length, 'line was', 'lines were') + ' added before that. Check ticket #' + d.ticket.number + ' in Syncro.', true), 120);
      return;
    }
    if (!missed.length) {
      report('Added ' + plural(added.length, 'line') + ' to ticket #' + d.ticket.number + '.', added, [], '', false);
      toast('Added ' + plural(added.length, 'line') + ' to ticket #' + d.ticket.number + '.');
      if (window.TMJobs) window.TMJobs.signal('quote', { text: 'Sent to Syncro', kind: 'ok' });
    } else {
      report(added.length ? 'Only some lines were added to ticket #' + d.ticket.number + '.' : 'Nothing was added to ticket #' + d.ticket.number + '.', added, missed,
        'Check the ticket in Syncro before you try again, so nothing goes on twice. To try again, close this and open it again.', true);
    }
  }

  async function createEstimate() {
    const d = dlg;
    if (!d || d.busy || d.locked || !d.ticket) return;
    const lines = chosenLines();
    if (!lines.length) { status('Tick at least one service or part first.', true); return; }
    if (lines.length > LINES_MAX) { status('Untick some lines: an estimate can have up to ' + LINES_MAX + ' from here.', true); return; }
    if (!(window.syncro && window.syncro.createEstimate)) { status('This version of the app cannot make estimates. Update the app, then try again.', true); return; }
    d.busy = true; setButtons(); status('');
    let sent = false, r = null;
    try {
      if (!(await confirmSend(d, lines, 'estimate', 'Create the estimate'))) { if (dlg === d) status('Nothing was sent.'); return; }
      status('Creating the estimate…');
      sent = true;
      const est = lines.map((ln) => {
        const o = { item: ln.name, name: ln.name, quantity: ln.quantity, price: ln.price, taxable: ln.taxable };
        if (ln.cost != null) o.cost = ln.cost;
        return o;
      });
      try {
        r = await window.syncro.createEstimate({ ticketId: d.ticket.id, customerId: d.ticket.customerId, name: 'Quote for ticket #' + d.ticket.number, lines: est });
      } catch { r = { ok: false, error: 'The app could not reach Syncro.' }; }
    } finally {
      if (sent) d.locked = true;
      if (dlg === d) { d.busy = false; setButtons(); }
    }
    if (!sent) return;
    if (dlg !== d) { if (r && r.ok) setTimeout(() => toast('The ticket changed while the estimate was being made. Check estimate ' + (r.number ? '#' + r.number + ' ' : '') + 'in Syncro.', true), 120); return; }
    if (!(r && r.ok)) {
      const why = String((r && (r.error || r.message)) || 'Syncro did not answer').replace(/\s+$/, '');
      report('No estimate was made in Syncro.', [], [], why + (/[.!?]$/.test(why) ? '' : '.') + ' Check Syncro before you try again, in case part of it went through. To try again, close this and open it again.', true);
      return;
    }
    // Which lines Syncro refused, matched by name (the reply lists them as "name (reason)").
    const failed = Array.isArray(r.failed) ? r.failed.map(String) : [];
    const added = [], missed = [];
    const left = failed.slice();
    for (const ln of lines) {
      const i = left.findIndex((f) => f === ln.name || f.indexOf(ln.name + ' (') === 0);
      if (i >= 0) { missed.push(ln.quantity + ' × ' + left[i]); left.splice(i, 1); } else added.push(ln.quantity + ' × ' + ln.name);
    }
    const num = r.number ? '#' + r.number + ' ' : '';
    if (!missed.length && !left.length) {
      report('Estimate ' + num + 'created with ' + plural(added.length, 'line') + '.', added, [], '', false);
      toast('Estimate ' + num + 'created in Syncro.');
      if (window.TMJobs) window.TMJobs.signal('quote', { text: 'Estimate sent', kind: 'ok' });
    } else {
      report('Estimate ' + num + 'was made, but not every line went on it.', added, missed.concat(left), 'Add the missing lines to the estimate in Syncro.', true);
    }
    if (r.url && window.sys && window.sys.openUrl) { try { window.sys.openUrl(r.url); } catch { /* ignore */ } }
  }

  // ---- building the dialog ----
  function group(title) {
    const fs = el('fieldset', 'dxq__group');
    fs.appendChild(el('legend', 'dxq__grp', title));
    return fs;
  }
  function check(text, checked, id) {
    const lab = el('label', 'dxq__check');
    const box = el('input'); box.type = 'checkbox'; box.checked = !!checked; if (id) box.id = id;
    lab.appendChild(box);
    lab.appendChild(el('span', 'dxq__ctext', text));
    return { lab, box };
  }

  function build(opener) {
    const t = currentTicket();
    const ticket = t ? { id: t.id, number: t.number, customerId: t.customerId, customerName: t.customerName } : null;
    const overlay = el('div', 'modal dxq-modal');
    overlay.id = 'dxqModal';
    const panel = el('div', 'modal__panel dxq');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'dxqTitle');
    panel.setAttribute('aria-describedby', 'dxqSub');
    const head = el('div', 'dxq__head');
    const ht = el('div');
    const h2 = el('h2', null, 'Diagnosis and quote'); h2.id = 'dxqTitle';
    const sub = el('p', 'dxq__note', ticket ? 'Ticket #' + ticket.number + ' · ' + (ticket.customerName || 'Customer') : 'No ticket loaded'); sub.id = 'dxqSub';
    ht.append(h2, sub);
    const x = btn('tkp__x', '×'); x.setAttribute('aria-label', 'Close Diagnosis and quote'); x.title = 'Close (Esc)';
    head.append(ht, x);
    panel.appendChild(head);

    const d = { overlay, ticket, opener, busy: false, locked: false, closed: false, closeX: x, findRows: [], svcRows: [], partBox: null, price: pricing() };
    x.addEventListener('click', () => close());

    if (!ticket) {
      // A walk-in: offer a way on (Group C, screen 21). These only open the next screen.
      panel.appendChild(el('p', 'dxq__empty', 'There is no ticket loaded, so there is nowhere to send a quote. Pick the customer’s ticket, or create one.'));
      const acts = el('div', 'modal__actions');
      const pick = btn('btn btn--ghost', 'Pick a ticket'); pick.id = 'dxqPick';
      pick.setAttribute('data-ticket-picker', '');
      pick.addEventListener('click', () => { const back = d.opener; close(); if (window.activeTicket && window.activeTicket.openPicker) window.activeTicket.openPicker(back && back.isConnected ? back : null); });
      const make = btn('btn btn--primary', 'Create ticket…'); make.id = 'dxqCreate';
      make.addEventListener('click', () => { const back = d.opener; close(); if (window.tmTicketCreate) window.tmTicketCreate.open(back && back.isConnected ? back : null); });
      acts.append(pick, make);
      panel.appendChild(acts);
    } else if (!d.price) {
      panel.appendChild(el('p', 'dxq__empty', 'The Parts & Quotes prices could not be read. Restart the app, then try again.'));
      const acts = el('div', 'modal__actions');
      const c = btn('btn btn--ghost', 'Close'); c.addEventListener('click', () => close());
      acts.appendChild(c);
      panel.appendChild(acts);
    } else {
      const cols = el('div', 'dxq__cols');
      // What we found
      const left = el('div', 'dxq__col');
      const g1 = group('What we found (from this visit’s checks)');
      const found = findings();
      if (!found.length) g1.appendChild(el('p', 'dxq__dim', 'No checks have reported a result yet in this run. Run the checks, or type what you found under Recommended.'));
      found.forEach((f, i) => { const c = check(f.text, f.kind === 'bad' || f.kind === 'warn', 'dxqFind' + i); g1.appendChild(c.lab); d.findRows.push({ f, box: c.box }); });
      left.appendChild(g1);
      const rl = el('label', 'dxq__grp dxq__grp--label', 'Recommended'); rl.htmlFor = 'dxqReco';
      const reco = el('input', 'dxq__field'); reco.type = 'text'; reco.id = 'dxqReco'; reco.maxLength = RECO_MAX; reco.autocomplete = 'off';
      reco.placeholder = 'What you recommend, in one line';
      d.reco = reco;
      left.append(rl, reco);
      cols.appendChild(left);

      // Labour and services, parts, totals
      const right = el('div', 'dxq__col');
      const g2 = group('Labour and services (your price list, ex VAT)');
      if (!d.price.services.length) g2.appendChild(el('p', 'dxq__dim', 'Your price list is empty. Add labour and services on the Parts & Quotes tab.'));
      d.price.services.forEach((s, i) => {
        const row = el('div', 'dxq__line');
        const c = check(s.name, false, 'dxqSvc' + i);
        const q = el('input', 'dxq__qty'); q.type = 'number'; q.min = '1'; q.max = String(QTY_MAX); q.step = '1'; q.value = '1'; q.inputMode = 'numeric';
        q.setAttribute('aria-label', 'Quantity: ' + s.name);
        q.addEventListener('input', refresh);
        q.addEventListener('change', () => { q.value = String(qtyOf(q)); refresh(); });
        const pr = el('span', 'dxq__price', money(s.price));
        row.append(c.lab, el('span', 'dxq__x', '×'), q, pr);
        c.box.addEventListener('change', refresh);
        g2.appendChild(row);
        d.svcRows.push({ s, box: c.box, qty: q });
      });
      right.appendChild(g2);
      const g3 = group('Parts (ex VAT)');
      if (d.price.part) {
        const row = el('div', 'dxq__line');
        const c = check(d.price.part.name + ' (last priced on Parts)', false, 'dxqPart');
        c.box.addEventListener('change', refresh);
        row.append(c.lab, el('span', 'dxq__price', money(d.price.part.price)));
        g3.appendChild(row);
        d.partBox = c.box;
      } else {
        g3.appendChild(el('p', 'dxq__dim', 'No part priced yet. Price a part on the Parts & Quotes tab and it shows here.'));
      }
      right.appendChild(g3);
      const tot = el('div', 'dxq__totals');
      const r1 = el('div', 'dxq__total dxq__total--ex'); r1.appendChild(el('span', null, 'Total ex VAT')); d.totalEx = el('span', 'dxq__amt', money(0)); r1.appendChild(d.totalEx);
      const r2row = el('div', 'dxq__total'); r2row.appendChild(el('span', null, 'Total including VAT')); d.totalInc = el('span', 'dxq__amt', money(0)); r2row.appendChild(d.totalInc);
      tot.append(r1, r2row);
      if (!d.price.includeVat) tot.appendChild(el('p', 'dxq__dim', 'VAT is switched off on the Parts & Quotes tab, so none is added.'));
      right.appendChild(tot);
      cols.appendChild(right);
      panel.appendChild(cols);

      const st = el('div', 'dxq__status'); st.id = 'dxqStatus'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
      d.status = st;
      panel.appendChild(st);
      const acts = el('div', 'modal__actions dxq__actions');
      d.actNote = btn('btn btn--ghost', NOTE_LABEL);
      d.actLines = btn('btn', 'Add lines to ticket');
      d.actEst = btn('btn btn--primary', 'Create estimate in Syncro');
      d.actNote.addEventListener('click', postNote);
      d.actLines.addEventListener('click', addLines);
      d.actEst.addEventListener('click', createEstimate);
      acts.append(d.actNote, d.actLines, d.actEst);
      panel.appendChild(acts);
      cols.addEventListener('input', noteEdited);
      cols.addEventListener('change', noteEdited);
    }
    overlay.appendChild(panel);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    // A held Enter repeats, and each repeat would press the focused button
    // again (the note has no question in front of it). Only a fresh press counts.
    overlay.addEventListener('keydown', (e) => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target && e.target.tagName === 'BUTTON') e.preventDefault();
    }, true);
    return d;
  }

  async function open(opener) {
    if (dlg || customerView()) return;
    if (window.TMPartsPricing && window.TMPartsPricing.ready) { try { await window.TMPartsPricing.ready(); } catch { /* use what is there */ } }
    if (dlg || customerView()) return;
    const d = build(opener || document.activeElement);
    dlg = d;
    document.body.appendChild(d.overlay);
    d.release = window.tmModal && window.tmModal.trap ? window.tmModal.trap(d.overlay, () => close()) : () => {};
    refresh();
  }

  // force: the ticket changed, so the dialog goes even while it is sending
  // (the send loop sees it has gone and stops).
  function close(force) {
    const d = dlg;
    if (!d || (d.busy && !force)) return;
    d.closed = true;
    dlg = null;
    try { d.release(); } catch { /* ignore */ }
    d.overlay.remove();
    // The job bar is rebuilt when a step changes (a send marks "Quote parts and
    // labour" done), so the button that opened this may have been replaced.
    // It may also have been the ticket box's Quote button or the Parts tab's.
    const shown = (n) => !!(n && n.isConnected && !n.disabled && n.offsetParent !== null);
    let back = d.opener;
    if (!shown(back)) {
      // A replaced job-bar button goes back to its replacement first.
      const fromBar = !!(back && back.classList && back.classList.contains('jobbar__quote'));
      const order = fromBar ? ['#jobBar .jobbar__quote', '#ticketQuote', '#partsQuote'] : ['#ticketQuote', '#partsQuote', '#jobBar .jobbar__quote'];
      back = order.map((q) => document.querySelector(q)).find(shown) || null;
    }
    if (back && (document.activeElement === document.body || !document.activeElement)) { try { back.focus(); } catch { /* ignore */ } }
  }

  // One way to make a button that opens this dialog (the job bar, the ticket
  // box and the Parts tab all use the same dialog).
  function opener(cls, label) {
    const b = btn(cls || 'btn btn--sm btn--ghost', label || 'Diagnosis and quote');
    b.addEventListener('click', () => open(b));
    return b;
  }

  window.tmDiagnosis = { open: (from) => open(from), close: () => close(), opener };

  window.addEventListener('DOMContentLoaded', () => {
    // The ticket box's Quote button and the Parts tab's Diagnosis and quote.
    for (const id of ['ticketQuote', 'partsQuote']) {
      const b = document.getElementById(id);
      if (b) b.addEventListener('click', () => open(b));
    }
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange((t) => {
        const d = dlg;
        if (!d) return;
        const now = t && t.id != null ? String(t.id) : '';
        const was = d.ticket ? String(d.ticket.id) : '';
        if (now === was) return;
        close(true);
        // After the top bar's own "Ticket #… loaded" message, so this one is the one left showing.
        setTimeout(() => toast(was ? 'The ticket changed, so the quote was closed. Nothing more was sent.' : 'A ticket was loaded. Open Diagnosis and quote again to use it.', !!was), 60);
      });
    }
  });
})();
