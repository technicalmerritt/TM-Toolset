'use strict';
// Two cards at the top of the Issue Scanner results (approved sample, section 7):
//   "Windows 11 readiness": the verdict and one row per requirement.
//   "Security check": the pass / fail sheet under the Cyber Essentials headings.
// And a third on a PC that is low-spec or borderline (0.97, approved sample):
//   "Low-spec PC": the same finding the job picker shows, and a button that
//   opens the Low-spec PC tab. Its words come from the Low-spec PC engine in
//   main (window.lowSpec.status()). It is not shown in Customer view, or in TM
//   Rescue, where the engine answers "not available".
//
// scanner.js calls window.tmScanCards.clear() when a scan starts and
// window.tmScanCards.load(job) when it finishes. The cards come from main
// (window.scanner.cards), which builds them from its own copy of the scan.
// Posting and the handout send only which card and the ticket id: main
// writes the text itself.
//
// Rules kept here:
//  - Built with textContent and createElement only. No inline styles.
//  - Every post to the ticket asks the wrong-customer guard first.
//  - Nothing is stored (no localStorage, no sessionStorage, nothing on the stick).
//  - The pills say the state in words, so colour is never the only cue.
(function () {
  const WORD = { pass: 'Pass', fail: 'Fail', unsure: 'Not sure', unchecked: 'Not checked' };
  const PILL = { pass: 'ok', fail: 'bad', unsure: 'warn', unchecked: 'flat' };
  const VERDICT = { ready: 'ok', firmware: 'warn', unsure: 'warn', no: 'bad' };

  let gen = 0;     // bumped by every clear() and load(), so a late answer is dropped
  let box = null;
  let uid = 0;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3600);
  }
  function customerView() {
    return (window.tmPresent ? window.tmPresent.on() : !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]'));
  }
  function ticket() {
    return (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null;
  }
  const isId = (v) => /^\d{1,12}$/.test(String(v == null ? '' : v));
  const ticketNumber = (t) => String((t && t.number) == null ? '' : t.number).replace(/\D/g, '').slice(0, 12);
  const str = (v) => (typeof v === 'string' ? v : '');

  function ensureBox() {
    if (box && box.isConnected) return box;
    box = document.getElementById('scanCards');
    if (box) return box;
    const results = document.getElementById('scanResults');
    if (!results) return null;
    box = el('div', 'scards');
    box.id = 'scanCards';
    box.hidden = true;
    results.insertBefore(box, results.firstChild);
    return box;
  }

  function clear() {
    gen++;
    const b = ensureBox();
    if (!b) return;
    b.replaceChildren();
    b.hidden = true;
  }

  // "found. what to do" as one sentence pair.
  function joinText(found, fix) {
    const f = str(found).trim();
    const x = str(fix).trim();
    if (!x) return f;
    if (!f) return x;
    return f + (/[.!?]$/.test(f) ? ' ' : '. ') + x;
  }

  function pill(state) {
    const s = WORD[state] ? state : 'unchecked';
    return el('span', 'scard__pill scard__pill--' + PILL[s], WORD[s]);
  }

  function rowItem(r, withLink) {
    const li = el('li', 'scard__row');
    li.appendChild(pill(r.state));
    li.appendChild(el('span', 'scard__label', r.label));
    const small = el('span', 'scard__found', joinText(r.found, r.fix));
    if (withLink && /^https:\/\//i.test(str(r.url))) {
      const b = el('button', 'btn btn--sm btn--ghost scard__link', 'Open Microsoft’s list');
      b.type = 'button';
      b.addEventListener('click', async () => {
        let okd = false;
        try { okd = !!(window.sys && (await window.sys.openUrl(r.url))); } catch { okd = false; }
        if (!okd) toast('Microsoft’s list could not be opened. Check the internet connection, then try again.', 'error');
      });
      small.appendChild(document.createTextNode(' '));
      small.appendChild(b);
    }
    li.appendChild(small);
    return li;
  }

  function head(title, note) {
    const h = el('div', 'scard__head');
    const t = el('h3', 'scard__title', title);
    t.id = 'scardTitle' + (++uid);
    h.appendChild(t);
    if (note) h.appendChild(el('p', 'scard__note', note));
    return { h, id: t.id };
  }

  function postButton(label, which, aria) {
    const b = el('button', 'btn btn--sm', label);
    b.type = 'button';
    b.setAttribute('data-card-post', which);
    if (aria) b.setAttribute('aria-label', aria);
    b.addEventListener('click', () => post(which, b));
    return b;
  }

  function win11Card(w, osLine) {
    const card = el('section', 'card scard scard--win11');
    const hd = head('Windows 11 readiness', osLine);
    card.setAttribute('aria-labelledby', hd.id);
    card.appendChild(hd.h);

    const verdict = el('div', 'scard__verdict scard__verdict--' + (VERDICT[w.verdict] || 'warn'));
    verdict.appendChild(el('strong', 'scard__vtitle', w.title));
    verdict.appendChild(el('span', 'scard__vsum', w.summary));
    card.appendChild(verdict);

    const more = el('div', 'scard__more');
    more.id = 'scardMore' + (++uid);
    const list = el('ul', 'scard__rows');
    for (const r of Array.isArray(w.rows) ? w.rows : []) list.appendChild(rowItem(r, true));
    more.appendChild(list);
    const actions = el('div', 'scard__actions');
    actions.appendChild(postButton('Post verdict to ticket', 'win11'));
    more.appendChild(actions);
    card.appendChild(more);

    // Already on Windows 11: only the one-line verdict until asked for the rest.
    if (w.already === true) {
      const tog = el('button', 'btn btn--sm btn--ghost scard__toggle', 'Show details');
      tog.type = 'button';
      tog.setAttribute('aria-expanded', 'false');
      tog.setAttribute('aria-controls', more.id);
      more.hidden = true;
      tog.addEventListener('click', () => {
        const open = more.hidden;
        more.hidden = !open;
        tog.setAttribute('aria-expanded', open ? 'true' : 'false');
        tog.textContent = open ? 'Hide details' : 'Show details';
      });
      verdict.appendChild(tog);
    }
    return card;
  }

  function baselineCard(b) {
    const card = el('section', 'card scard scard--baseline');
    const hd = head('Security check', [b.title, b.summary].filter(Boolean).join(' · '));
    card.setAttribute('aria-labelledby', hd.id);
    card.appendChild(hd.h);
    for (const g of Array.isArray(b.groups) ? b.groups : []) {
      const rows = Array.isArray(g.rows) ? g.rows : [];
      if (!rows.length) continue;
      card.appendChild(el('h4', 'scard__grp', g.id === 'extra' ? g.title + ' · not counted' : g.title));
      const list = el('ul', 'scard__rows');
      for (const r of rows) list.appendChild(rowItem(r, false));
      card.appendChild(list);
    }
    card.appendChild(el('p', 'scard__note scard__disclaimer', b.disclaimer));
    const actions = el('div', 'scard__actions');
    const save = el('button', 'btn btn--sm', 'Save handout');
    save.type = 'button';
    save.setAttribute('data-card-handout', 'baseline');
    save.addEventListener('click', () => handout(save));
    actions.appendChild(save);
    actions.appendChild(postButton('Post to ticket', 'baseline', 'Post the security check to the ticket'));
    card.appendChild(actions);
    return card;
  }

  async function post(which, btn) {
    if (customerView()) return;
    const t = ticket();
    if (!t || !isId(t.id)) {
      toast('No ticket is loaded. Load the ticket in the top bar, then post again.', 'error');
      return;
    }
    const what = which === 'win11' ? 'Post the Windows 11 verdict to the ticket' : 'Post the security check to the ticket';
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm(what))) return;
    // The ticket may have been changed while the question was open.
    const now = ticket();
    if (!now || String(now.id) !== String(t.id)) {
      toast('The ticket in the top bar changed. Check it, then post again.', 'error');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Posting…';
    try {
      const res = await window.scanner.cardNote(which, String(t.id));
      const n = ticketNumber(t);
      if (res && res.ok) toast('Posted to ticket' + (n ? ' #' + n : '') + ' as a private note.');
      else toast(str(res && res.error) || 'The card could not be posted. Try again.', 'error');
    } catch (e) {
      toast('The card could not be posted (' + str((e && e.message) || '') + '). Try again.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  async function handout(btn) {
    if (customerView()) return;
    const label = btn.textContent;
    btn.disabled = true;
    try {
      const res = await window.scanner.cardHandout();
      if (res && res.ok && res.data && res.data.path) toast('Handout saved:\n' + str(res.data.path));
      else if (res && res.cancelled) { /* the technician closed the save box */ }
      else toast(str(res && res.error) || 'The handout could not be saved. Try again.', 'error');
    } catch (e) {
      toast('The handout could not be saved (' + str((e && e.message) || '') + '). Try again.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  // ---- Low-spec PC ----
  const LS_PILL = { low: 'bad', borderline: 'warn' };
  let lowCard = null;   // the card on screen, so Customer view can take it away
  function lowSpecCard(d, pcLine) {
    const card = el('section', 'card scard scard--lowspec');
    card.id = 'scanLowSpec';
    const hd = head('Low-spec PC', pcLine);
    card.setAttribute('aria-labelledby', hd.id);
    card.appendChild(hd.h);

    const verdict = el('div', 'scard__verdict');
    verdict.appendChild(el('strong', 'scard__vtitle', str(d.title)));
    const sum = str(d.summary).trim();
    if (sum) verdict.appendChild(el('span', 'scard__vsum', sum + (/[.!?]$/.test(sum) ? '' : '.')));
    card.appendChild(verdict);

    const rows = (Array.isArray(d.scanRows) ? d.scanRows : []).filter((r) => r && LS_PILL[r.level]).slice(0, 6);
    if (rows.length) {
      const ul = el('ul', 'scard__rows');
      for (const r of rows) {
        const li = el('li', 'scard__row');
        li.appendChild(el('span', 'scard__pill scard__pill--' + LS_PILL[r.level], str(r.tag) || (r.level === 'low' ? 'Low' : 'Borderline')));
        li.appendChild(el('span', 'scard__label', str(r.label)));
        li.appendChild(el('span', 'scard__found', str(r.text)));
        ul.appendChild(li);
      }
      card.appendChild(ul);
    }

    const acts = el('div', 'scard__actions');
    const open = el('button', 'btn btn--sm btn--primary', 'Open Low-spec PC');
    open.type = 'button';
    open.addEventListener('click', () => {
      const tab = document.querySelector('.tab[data-tab="lowspec"]');
      if (tab) tab.click(); else toast('The Low-spec PC tab could not be opened. Close TM Toolset and open it again.', 'error');
    });
    acts.appendChild(open);
    acts.appendChild(el('span', 'scard__note', 'Nothing is changed by opening it.'));
    card.appendChild(acts);
    return card;
  }
  // What Low-spec PC says about this PC, or null. Never holds the other cards
  // up for long: it has usually answered already, when the app opened.
  async function lowSpecStatus() {
    if (!window.lowSpec || typeof window.lowSpec.status !== 'function') return null;
    try {
      const res = await Promise.race([window.lowSpec.status(), new Promise((done) => setTimeout(() => done(null), 4000))]);
      const s = res && res.ok === true ? res.data : null;
      const d = s && s.available === true ? s.detect : null;
      return d && (d.band === 'low' || d.band === 'borderline') ? d : null;
    } catch { return null; }
  }

  async function load(job) {
    const my = ++gen;
    const b = ensureBox();
    if (!b || !window.scanner || typeof window.scanner.cards !== 'function') return;
    let res;
    const lowAsked = lowSpecStatus();
    try { res = await window.scanner.cards(); } catch (e) { res = { ok: false, error: '' }; }
    const low = await lowAsked;
    if (my !== gen) return; // a new scan started meanwhile
    lowCard = null;
    b.replaceChildren();
    if (!res || res.ok !== true || !res.data || !res.data.win11 || !res.data.baseline) {
      b.appendChild(el('p', 'scard__note scard__error', 'The Windows 11 and security cards could not be built. Run the scan again.'));
      b.hidden = false;
      return;
    }
    const d = res.data;
    const w11 = win11Card(d.win11, str(d.osLine));
    if (low && !document.body.classList.contains('tm-rescue')) {
      // Two short cards about the PC itself share a column, beside the long check sheet.
      lowCard = lowSpecCard(low, str(d.pcLine));
      lowCard.hidden = customerView();
      const col = el('div', 'scards__col');
      col.append(w11, lowCard);
      b.appendChild(col);
    } else b.appendChild(w11);
    b.appendChild(baselineCard(d.baseline));
    b.hidden = false;

    // Guided jobs: add the check count to the scan step, only in words the stick may keep.
    try {
      const base = job && typeof job.text === 'string' ? job.text : '';
      const passed = Number(d.baseline.passed), total = Number(d.baseline.total);
      if (base && window.TMJobs && window.TMJobsData && Number.isInteger(passed) && Number.isInteger(total) && total > 0) {
        const text = base + ', ' + passed + ' of ' + total + ' checks';
        if (window.TMJobsData.cleanNote(text) === text) window.TMJobs.signal('scan', { text, kind: job.kind });
      }
    } catch { /* the cards still show */ }
  }

  window.tmScanCards = { clear, load };
  window.addEventListener('DOMContentLoaded', () => {
    ensureBox();
    // The customer never sees the Low-spec PC card.
    if (window.tmPresent && window.tmPresent.onChange) window.tmPresent.onChange((on) => { if (lowCard && lowCard.isConnected) lowCard.hidden = !!on; });
  });
})();
