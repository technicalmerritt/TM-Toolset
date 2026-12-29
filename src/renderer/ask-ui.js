'use strict';

// Ask Claude: a panel that slides in from the right. The technician says what
// the PC is doing, sees the exact text that will be sent, sends it, and gets a
// suggestion back. Also the Claude part of Settings.
//
// Rules this file keeps:
//   - It never talks to the internet. Everything goes through window.askClaude,
//     and main builds, scrubs, sends and checks the text.
//   - Nothing is sent until "Send to Claude" is pressed on the preview, and the
//     preview shows every line of what will be sent.
//   - Claude's words, and any text from the PC, go on screen with textContent only.
//   - A reply can only offer the buttons in OPEN below. They open a part of the
//     app; none of them starts a repair or runs anything.
//   - The BitLocker warning is this file's own rule. A reply cannot switch it off.
//   - The key is typed here and handed to main. It never comes back.
//   - The conversation is kept in memory while the panel is closed, and cleared by
//     "New question" and when the ticket changes. Nothing goes in localStorage.
(function () {
  // =====================================================================
  // Adapter: every call to main, and the shape this file expects back. If a
  // channel answers differently, change it here only.
  // =====================================================================
  const api = {
    there: () => !!window.askClaude,
    async call(name, args) {
      const f = window.askClaude && window.askClaude[name];
      if (typeof f !== 'function') return { ok: false, code: 'missing', error: '' };
      let r;
      try { r = await f(args); } catch { return { ok: false, code: 'broken', error: '' }; }
      if (!r || r.ok !== true) return { ok: false, code: String((r && r.code) || ''), error: typeof (r && r.error) === 'string' ? r.error : '' };
      return { ok: true, data: r.data && typeof r.data === 'object' ? r.data : {} };
    },
    // { hasKey, limitUsd, usedUsd, canSave, blocked, blockedWhy, pages: { events, crash, performance }, performanceWhy, savedCount, instructions }
    status: () => api.call('status'),
    saveKey: (key, ownPc) => api.call('saveKey', ownPc ? { key, ownPc: true } : { key }),
    // main's messages are written for a question, and there is none here.
    async testKey() {
      const r = await api.call('testKey');
      if (!r.ok) r.error = r.error.replace(/\s*(?:Save the question to the stick|Your question is still here)[^.]*\./g, '').trim();
      return r;
    },
    removeKey: () => api.call('removeKey'),
    setLimit: (limitUsd) => api.call('setLimit', { limitUsd }),
    // { where, other, question, pages, convId? } -> { previewId, text, notice }
    preview: (q) => api.call('preview', q),
    // -> { convId, reply, costUsd, usedUsd, limitUsd, bitlocker, followUpsLeft, lines }
    send: (previewId) => api.call('send', { previewId }),
    cancel: () => api.call('cancel'),
    end: (convId) => api.call('end', { convId }),
    save: (what) => api.call('save', what),           // { previewId } or { convId }
    // -> [{ id, savedAt, title, where, answered, question }]
    async listSaved() {
      const r = await api.call('listSaved');
      if (r.ok) r.items = arr(r.data).filter((x) => x && x.id);
      return r;
    },
    // main: { where, bitlocker, convId, followUpsLeft, lines, turns: [{ question, text, reply }], preview: { previewId, text, notice } | null }
    // `turns` holds the answered part. A question still waiting is only in `preview`.
    // -> r.saved = { where, bitlocker, convId, left, turns: [{ question, reply, lines }], preview: { id, text, notice } | null }
    async openSaved(id) {
      const r = await api.call('openSaved', { id });
      if (!r.ok) return r;
      const d = r.data, p = d.preview;
      r.saved = {
        where: d.where === 'other' ? 'other' : 'this', bitlocker: d.bitlocker, convId: str(d.convId),
        left: Number.isFinite(d.followUpsLeft) ? d.followUpsLeft : null,
        turns: arr(d.turns).filter((t) => t && t.reply && str(t.reply.cause)).map((t) => ({ question: str(t.question), reply: t.reply, lines: arr(d.lines) })),
        preview: p && str(p.previewId) && str(p.text) ? { id: p.previewId, text: p.text, notice: str(p.notice) } : null,
      };
      return r;
    },
    deleteSaved: (id) => api.call('deleteSaved', { id }),
    note: (n) => api.call('note', n),                 // { convId, whatFixed, ticketId }
  };

  // The only places a reply can open. The ids are the ones in main (ask/prompt.js);
  // `tab` and `sub` are what the guided jobs use (jobs-ui.js openTab).
  const OPEN = {
    recent: ['Recent Problems', 'diagnose', ['data-dgsub', 'events']],
    crash: ['Crash Analysis', 'crash'],
    memory: ['Memory Test', 'diagnose', ['data-dgsub', 'mem']],
    nopower: ['Won’t Power On / POST', 'diagnose', ['data-dgsub', 'post']],
    scanner: ['Issue Scanner', 'scanner'],
    information: ['System Information', 'information'],
    drives: ['Drive Health', 'drives'],
    backup: ['Backup', 'backup'],
    gpu: ['GPU', 'gpu'],
    thermals: ['Thermals', 'thermal'],
    battery: ['Battery', 'battery'],
    network: ['Networking', 'network'],
    startup: ['Startup Items', 'startup'],
    drivers: ['Drivers', 'drivers', ['data-dsub', 'scan']],
    repairs: ['Repairs', 'repairs'],
    bootrepair: ['Boot repair', 'bootrepair'],
    bios: ['BIOS tab', 'bios', ['data-bbsub', 'sys']],
    biosget: ['Get Firmware', 'bios', ['data-bbsub', 'get']],
    bitlocker: ['Safeguards', 'bios', ['data-bbsub', 'safeguards']],
  };
  const has = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

  // Performance is the PC monitor's readings (monitor-ui.js). Main holds them and
  // builds that part of the text itself; this file only ever says "include it".
  // It is read all the time, not by something the technician pressed, so it
  // starts unticked unless the panel was opened from the monitor (`ask: true`).
  const PAGES = [
    { key: 'events', open: 'recent', name: 'Recent Problems' },
    { key: 'crash', open: 'crash', name: 'Crash Analysis' },
    { key: 'performance', name: 'Performance', ask: true },
  ];
  const MAX_QUESTION = 4000;
  const CONSOLE_URL = 'https://platform.claude.com/';

  // What to say for each way it can go wrong, and the buttons offered. main's own
  // words are used when it sends some, because one code can have several causes
  // ("limit" is this stick's limit or the Console's). These are for when it does not.
  const FAIL = {
    offline: ['No internet on this PC', 'Nothing was sent. Save the question to the stick and open it on the bench PC.', ['save', 'again']],
    key: ['Claude did not accept the key', 'Check it in Settings.', ['settings', 'again']],
    limit: ['This month’s limit is reached', 'Nothing was sent. Raise the limit in Settings, or wait until next month.', ['settings', 'again', 'save']],
    credit: ['The Claude account has no credit left', 'There is no answer. Add credit in the Claude Console, then try again.', ['again', 'save']],
    busy: ['Claude is busy', 'Your question is still here. Try again in a minute.', ['again', 'save']],
    timeout: ['No answer arrived', 'You may still be charged. Your question is still here.', ['again', 'save']],
    declined: ['Claude would not answer this one', 'Reword the question, or carry on without it.', ['edit']],
    cut: ['The answer was incomplete', 'It is not shown. You may still be charged. Try again.', ['again', 'save']],
    scam: ['A scam job is open on this PC', 'Ask Claude is off until that job is finished or the PC is marked clean, the same as Send to Syncro. Open Scam recovery to carry on with the job or close it.', []],
    'scam-unknown': ['Ask Claude is off', 'The app could not check whether a scam job is open on this PC. Open Scam recovery to check, then try again.', ['again']],
    expired: ['The preview is out of date', 'Nothing was sent. Check what will be sent again.', ['again', 'edit']],
    unsaved: ['It was not saved', 'The app could not write to the stick. Check that it is plugged in and not write-protected.', []],
    cancelled: ['Stopped', 'You may still be charged. Your question is still here.', ['again', 'edit']],
    'tls-off': ['The connection to Claude could not be trusted', 'Nothing was sent. Send the question from the bench PC.', ['save', 'again']],
    usage: ['The app could not check this month’s limit', 'Nothing was sent. Check that the stick is plugged in and not write-protected, then try again.', ['again']],
    private: ['A private detail is still in the text', 'Nothing was sent. Take names, passwords and keys out of the question, then check it again.', ['edit']],
    question: ['The question can’t be sent as it is', 'Say what the PC is doing in under ' + MAX_QUESTION + ' characters, and give the make or model if it is a different PC.', ['edit']],
    'too-long': ['That is too much for one conversation', 'Nothing was sent. Leave a page out, shorten the question, or start a new one.', ['edit']],
    'follow-ups': ['That was the last follow-up for this question', 'Start a new question to ask more.', []],
    missing: ['Ask Claude is not available', 'This copy of TM Toolset does not have it. Check for updates in Settings.', []],
  };
  // main's first sentence is the heading and the rest goes under it. The scam
  // message keeps the words on the approved screen; it has only one cause.
  function failure(r) {
    const code = (r && r.code) || '';
    const own = has(FAIL, code) ? FAIL[code] : ['Ask Claude could not finish', 'Something went wrong in the app. Your question is still here. Try again.', ['again', 'edit']];
    const said = code === 'scam' ? '' : str(r && r.error);
    if (!said) return { code, title: own[0], text: own[1], go: own[2] };
    const m = /^([\s\S]*?[^.\s])\.\s+([A-Z“"][\s\S]*)$/.exec(said);
    return { code, title: m ? m[1] : said.replace(/\.$/, ''), text: m ? m[2] : '', go: own[2] };
  }
  // The same as one line, for the message under the buttons and for Settings.
  function words(r) {
    if (r.code !== 'scam' && str(r.error)) return str(r.error);
    const f = failure(r);
    return f.title + '. ' + f.text;
  }
  const CANT_SAVE = 'Questions can’t be saved here, because the app is keeping its data on this PC and not on the stick.';
  const cantSave = () => !!status && status.canSave === false;
  // null: the file is there but could not be read. The list says what to do about it.
  const hasSaved = () => !!status && (status.savedCount === null || Number(status.savedCount) > 0);

  // =====================================================================
  // Small helpers
  // =====================================================================
  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function add(parent, ...kids) { for (const k of kids) if (k) parent.appendChild(k); return parent; }
  function btn(text, cls, onClick) {
    const b = el('button', 'btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', () => onClick(b));
    return b;
  }
  const arr = (v) => (Array.isArray(v) ? v : []);
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  function toast(msg, isError) {
    const t = $('toast');
    if (!t || customerView()) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 4200);
  }
  function customerView() {
    const p = $('panel-pcbuilder');
    return window.tmPresent ? window.tmPresent.on() : !!(p && !p.hidden && p.getAttribute('data-view') === 'customer');
  }
  const ticketNow = () => (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null;
  const msOf = (v) => (typeof v === 'number' ? v : Date.parse(v || ''));
  function ago(v) {
    const ms = msOf(v);
    if (!Number.isFinite(ms)) return 'Read earlier';
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return 'Read just now';
    if (min < 60) return 'Read ' + min + ' minute' + (min === 1 ? '' : 's') + ' ago';
    return 'Read at ' + new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  function money(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '';
    return '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));
  }
  const spent = (v) => { const n = Number(v); return !Number.isFinite(n) ? '' : n > 0 && n < 0.01 ? 'less than $0.01' : '$' + n.toFixed(2); };

  // =====================================================================
  // State. One object per question, so "is this still the same question?" is a
  // plain comparison after every wait.
  // =====================================================================
  const els = {};
  let open = false;
  let opener = null;
  let openedAt = 0;
  let status = null;      // last answer from api.status()
  let statusSeq = 0;
  let latest = null;      // the newest status read, so a caller can wait for that one
  let perfAsked = false;  // opened by "Ask Claude about this" on the PC monitor: Performance starts ticked
  let q = fresh();

  function fresh() {
    return {
      ticketId: null, where: 'this', make: '', model: '', text: '', pages: {}, pagesSet: {},
      follow: '', followPages: {}, followSet: {}, sentPages: {},
      view: 'ask', preview: null, args: null, convId: '', turns: [], fail: null, seq: 0,
      sending: false, pendingFollow: false, left: null, fixed: '', note: '',
    };
  }
  const started = () => !!(q.turns.length || q.sending || q.preview || q.text.trim());

  // Forgets the question and tells main to do the same.
  function forget() {
    const old = q;
    q = fresh();
    const t = ticketNow();
    q.ticketId = t && t.id != null ? String(t.id) : null;
    if (old.sending) api.cancel();
    if (old.convId) api.end(old.convId);
    if (els.body) els.body.textContent = '';
    if (els.title) { els.title.textContent = ''; els.sub.textContent = ''; }
    say('');
    syncButtons();
  }

  // =====================================================================
  // Opening and closing
  // =====================================================================
  function say(text) { if (els.state) els.state.textContent = text || ''; }

  function openPanel(from, where) {
    if (open || customerView() || !els.wrap) return;
    open = true;
    openedAt = Date.now();
    opener = from || document.activeElement;
    if (where === 'other' && !started()) q.where = 'other';
    if (where === 'saved' && !q.turns.length && !q.sending) { q.seq++; q.view = 'saved'; }
    // A message with nothing to press (a scam job was open) is looked at afresh.
    if (q.view === 'fail' && q.fail && (!q.fail.go.length || q.fail.code === 'scam')) { q.fail = null; q.view = q.preview && q.preview.savedId ? 'preview' : q.turns.length ? 'answer' : 'ask'; }
    els.wrap.hidden = false;
    document.addEventListener('keydown', onKey, true);
    // Straight to what was there before; a new question waits for the status, so
    // it does not show a form and then take it away.
    if (q.view !== 'ask') draw(); else { heading('Ask Claude', 'Advice only. Claude cannot change anything on this PC.'); els.body.textContent = ''; say('One moment…'); }
    els.panel.focus();
    refresh().then(() => {
      if (open && q.view === 'ask') { say(''); draw(); }
      // Opened from the PC monitor on a follow-up: the readings main has just kept are newer than the list drawn a moment ago.
      else if (open && perfAsked && q.view === 'follow' && !q.follow) draw();
    });
  }

  // Closes the panel. The question stays until "New question" or another ticket.
  function closePanel(returnFocus) {
    if (!open) return;
    open = false;
    perfAsked = false;
    document.removeEventListener('keydown', onKey, true);
    els.wrap.hidden = true;
    say('');
    const back = opener;
    opener = null;
    if (returnFocus && back && document.contains(back)) {
      const to = back.offsetParent !== null && !back.disabled ? back : Array.from(document.querySelectorAll('.ask-open, .ask-other')).find((n) => n.offsetParent !== null && !n.disabled);
      if (to) { try { to.focus(); } catch { /* ignore */ } }
    }
  }

  function onKey(e) {
    if (!open) return;
    if (e.key === 'Enter' && e.repeat && !/^TEXTAREA$/.test((e.target && e.target.tagName) || '')) { e.preventDefault(); return; }
    // The search box would open on top of the panel.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); e.stopPropagation(); return; }
    if ($('tmPromptModal')) return; // a question is open on top: it has the keyboard
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(true); return; }
    if (e.key !== 'Tab') return;
    const nodes = Array.from(els.panel.querySelectorAll('button, select, input, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])'))
      .filter((n) => !n.disabled && n.offsetParent !== null);
    if (!nodes.length) { e.preventDefault(); els.panel.focus(); return; }
    const first = nodes[0], last = nodes[nodes.length - 1];
    const at = document.activeElement;
    if (!els.panel.contains(at) || at === els.panel) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  // Reads the status again. Only the newest answer counts, and refresh()
  // resolves once it is in, whoever asked first.
  function refresh() {
    const p = readStatus();
    latest = p;
    return p.then(() => (latest === p ? undefined : latest));
  }
  async function readStatus() {
    const my = ++statusSeq;
    const r = await api.status();
    if (my !== statusSeq) return;
    status = r.ok ? r.data : null;
    syncButtons();
    if (r.ok) drawSettings(); else drawSettings(r);
  }
  const pageRead = (key) => (status && status.pages && status.pages[key]) || null;

  // =====================================================================
  // Views
  // =====================================================================
  function heading(title, note) {
    els.title.textContent = title;
    els.sub.textContent = note || '';
  }
  // Moving to another view also drops a check or an Open still on its way, so a
  // late answer cannot replace what is on screen now.
  function show(view) {
    q.seq++;
    q.view = view;
    if (!open) return;
    draw();
    els.panel.scrollTop = 0;
    try { els.title.focus(); } catch { /* ignore */ }
  }
  function draw() {
    if (!open) return;
    els.body.textContent = '';
    els.msg = null;
    ({ ask: viewAsk, preview: viewPreview, wait: viewWait, answer: viewAnswer, follow: viewFollow, ticket: viewTicket, saved: viewSaved, fail: viewFail })[q.view]();
  }
  function col(...kids) { return add(el('div', 'ask-col'), ...kids); }
  function row(...kids) { return add(el('div', 'tkp__row'), ...kids); }
  const note = (t) => el('p', 'tkp__note', t);
  function card(title, text, warn, ...kids) {
    const c = el('div', 'ask-card' + (warn ? ' ask-card--warn' : ''));
    add(c, el('b', null, title), text ? el('span', null, text) : null);
    const more = kids.filter(Boolean);
    if (more.length) add(c, add(el('div', 'tkp__row ask-go'), ...more));
    return c;
  }
  // One line under the buttons for "saved" and "could not", read out by itself.
  function message() {
    els.msg = el('p', 'ask-msg');
    els.msg.setAttribute('role', 'alert');
    els.msg.tabIndex = -1;
    return els.msg;
  }
  function tell(text, isError) {
    if (!els.msg) return;
    els.msg.className = 'ask-msg' + (isError ? ' ask-msg--bad' : '');
    els.msg.textContent = text || '';
  }
  // Puts the keyboard back when the button it was on has been turned off or redrawn.
  function refocus(node) {
    const at = document.activeElement;
    if (!open || !node || (at && at !== document.body && at !== els.panel && !at.disabled)) return;
    try { node.focus(); } catch { /* ignore */ }
  }
  function areaField(id, labelText, value, max, onInput) {
    const lab = el('label', 'ask-lab', labelText);
    lab.htmlFor = id;
    const t = el('textarea', 'ask-in');
    t.id = id; t.rows = 4; t.value = value; t.maxLength = max;
    t.addEventListener('input', () => { t.removeAttribute('aria-invalid'); onInput(t.value); });
    return [lab, t];
  }
  // The scam cards say to go there, so they take you there.
  function goScam() { closePanel(false); if (window.TMJobs && window.TMJobs.openTab) window.TMJobs.openTab('scam'); }
  const scamBtn = () => btn('Open Scam recovery', 'btn--sm', goScam);
  function goSettings() { closePanel(false); if (window.tmSettingsGo) window.tmSettingsGo('claude', status && status.hasKey ? '#askLimit' : '#askKey'); }

  // Why the panel cannot be used at all, or null.
  function blocked() {
    if (!status) return null;
    if (status.blocked === 'scam' || status.blocked === 'scam-unknown') { const f = failure({ code: status.blocked, error: status.blockedWhy }); return card(f.title, f.text, true, scamBtn()); }
    if (!status.hasKey) return card('No Claude key is saved', 'Ask Claude needs an API key. Add one in Settings. You do this once per stick.', false, btn('Open Settings', 'btn--sm', goSettings));
    return null;
  }

  // ---- 1. the question ----
  function viewAsk() {
    heading('Ask Claude', 'Advice only. Claude cannot change anything on this PC.');
    if (!status) {
      const f = failure({ code: api.there() ? '' : 'missing', error: 'The app could not read the Ask Claude settings. Close the panel and open it again.' });
      add(els.body, alertCard(f));
      return;
    }
    const no = blocked();
    if (no) { add(els.body, no); return; }

    // Which PC
    const set = el('fieldset', 'ask-field');
    add(set, el('legend', 'ask-lab', 'Which PC is this about?'));
    const seg = el('div', 'ask-seg');
    for (const [v, label] of [['this', 'This PC'], ['other', 'A different PC']]) {
      const l = el('label', 'ask-seg__opt');
      const r = el('input');
      r.type = 'radio'; r.name = 'askWhere'; r.value = v; r.checked = q.where === v;
      r.addEventListener('change', () => {
        if (!r.checked) return;
        q.seq++;
        say('');
        q.where = v;
        draw();
        const again = els.body.querySelector('input[name="askWhere"]:checked');
        if (again) again.focus();
      });
      add(seg, add(l, r, el('span', null, label)));
    }
    add(set, seg);
    if (q.where === 'this') add(set, note('Choose “A different PC” when the faulty one won’t start. You then type its make and model.'));
    else {
      const two = el('div', 'ask-two');
      for (const [k, label, ph] of [['make', 'Make', 'HP'], ['model', 'Model', 'Pavilion 15']]) {
        const l = el('label', 'ask-col');
        const i = el('input', 'ask-in');
        i.type = 'text'; i.maxLength = 80; i.value = q[k]; i.placeholder = ph; i.id = 'askOther' + k; i.autocomplete = 'off';
        i.addEventListener('input', () => { q[k] = i.value; i.removeAttribute('aria-invalid'); });
        add(two, add(l, el('span', 'ask-lab', label), i));
      }
      add(set, two, note('Nothing is read from this PC for the question.'));
    }
    add(els.body, set);

    // The question
    const [lab, box] = areaField('askText', 'What is it doing, and what have you tried?', q.text, MAX_QUESTION, (v) => { q.text = v; });
    box.setAttribute('aria-describedby', 'askTextNote');
    const hint = note('Include the exact words on any blue screen. Leave out customer names and passwords.');
    hint.id = 'askTextNote';
    add(els.body, col(lab, box, hint));

    // The pages
    if (q.where === 'this') add(els.body, pageTicks(PAGES, 'Also send', q.pages, q.pagesSet));

    const go = btn('Check what will be sent', 'btn--primary', (b) => {
      const typed = q.where !== 'other' || q.make.trim() || q.model.trim();
      if (!typed) return refuse($('askOthermake'), 'Type the make or model of the faulty PC first.');
      if (!q.text.trim()) return refuse(box, 'Say what the PC is doing first.');
      return check(b, { where: q.where, other: q.where === 'other' ? { make: q.make.trim(), model: q.model.trim() } : null, question: q.text.trim(), pages: q.where === 'this' ? chosen(PAGES, q.pages) : [] }, false);
    });
    const saved = hasSaved() ? btn('Saved questions' + (status.savedCount === null ? '' : ' (' + Number(status.savedCount) + ')'), 'btn--ghost', () => show('saved')) : null;
    add(els.body, row(go, saved), message());
  }
  function refuse(field, text) {
    tell(text, true);
    if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); field.addEventListener('input', () => tell(''), { once: true }); }
  }
  const chosen = (list, ticks) => list.filter((p) => ticks[p.key] && pageRead(p.key)).map((p) => p.key);

  // Tick boxes for the pages that can go with the question. A page that has been
  // read starts ticked; one that has not says so and cannot be ticked.
  function pageTicks(list, labelText, ticks, touched) {
    const set = el('fieldset', 'ask-field');
    add(set, el('legend', 'ask-lab', labelText));
    for (const p of list) {
      const read = pageRead(p.key);
      if (!touched[p.key]) ticks[p.key] = !!read && (!p.ask || perfAsked);
      const l = el('label', 'ask-tick' + (read ? '' : ' ask-tick--off'));
      const c = el('input');
      c.type = 'checkbox'; c.disabled = !read; c.checked = !!read && !!ticks[p.key];
      c.addEventListener('change', () => { ticks[p.key] = c.checked; touched[p.key] = true; });
      const t = el('span', null, p.name);
      const n = read ? Number(read.count) : NaN;
      let what = read ? ago(read.at) : 'Not read yet on this PC, so there is nothing to send';
      // The monitor's readings: what they come to, in main's own few words, or why there are none.
      if (p.key === 'performance') what = read ? ago(read.at) + (str(read.summary) ? ': ' + str(read.summary) : '') : str(status && status.performanceWhy) || 'There are no performance readings yet. Check the PC monitor is switched on in Settings.';
      if (read && p.key === 'crash' && Number.isFinite(n)) what = (n ? n + ' blue screen' + (n === 1 ? '' : 's') + ' found' : 'No blue screens found') + ' · ' + ago(read.at).toLowerCase();
      add(set, add(l, c, add(t, el('small', null, what))));
    }
    return set;
  }

  // Asks main for the exact text. Nothing is sent. The last preview goes first: if
  // this check fails, only the question just asked for can be tried again or saved.
  async function check(b, args, follow) {
    const mine = q;
    const my = ++mine.seq;
    mine.preview = null;
    mine.args = args;
    mine.pendingFollow = follow;
    // Which reading of each page goes with it. One read later is a newer one.
    const readAt = {};
    for (const k of args.pages) { const got = pageRead(k); readAt[k] = got ? String(got.at) : 'sent'; }
    if (b) { b.disabled = true; b.textContent = args.where === 'other' ? 'Checking…' : 'Reading this PC…'; }
    say('Putting together what will be sent.');
    const r = await api.preview(args);
    if (q !== mine || my !== mine.seq) return;
    say('');
    if (!r.ok || !str(r.data.previewId) || !str(r.data.text)) { failed(r.ok ? { code: '' } : r); return; }
    mine.preview = { id: r.data.previewId, text: r.data.text, notice: str(r.data.notice), args, readAt, saved: false };
    mine.fail = null;
    show('preview');
  }
  function failed(r) { q.fail = failure(r); show('fail'); }

  // ---- 2. exactly what will be sent ----
  // The text as it will be sent, every line of it: headings, then numbered lines.
  function sentBox(text) {
    const box = el('div', 'ask-sent');
    for (const line of String(text).split('\n')) {
      if (!line.trim()) continue;
      const m = /^(L\d+)(?::|\s)\s*(.*)$/.exec(line);
      if (m) add(box, add(el('div', 'ask-sent__row'), el('span', 'ask-sent__n', m[1]), el('span', null, m[2])));
      else add(box, el('p', 'ask-sent__cap', line));
    }
    return box;
  }
  // The question as it was sent, private details taken out: the first part of the
  // text, without its heading and line numbers. main puts the same in the ticket note.
  function sentQuestion(text) {
    return String(text).split('\n\n')[0].split('\n').slice(1).map((l) => l.replace(/^L\d+:\s*/, '')).join('\n').trim();
  }
  function viewPreview() {
    heading('This is what will be sent', 'Names, serial numbers and network addresses are taken out. Have a quick look in case something slipped through.');
    const p = q.preview;
    if (p.notice) add(els.body, add(el('div', 'ask-card ask-card--warn'), el('b', null, 'Read this one closely'), el('span', null, p.notice)));
    add(els.body, sentBox(p.text));
    const rules = str(status && status.instructions);
    if (rules) {
      const d = el('details', 'ask-more');
      add(d, el('summary', null, 'The fixed instructions sent with it'), el('p', 'ask-more__text', rules));
      add(els.body, d);
    }
    add(els.body, note('Goes to Anthropic, the company behind Claude, in the US. It is normally deleted within 30 days.'),
      row(btn('Send to Claude', 'btn--primary', send), p.savedId ? btn('Back to saved questions', '', backToSaved) : btn('Edit', '', edit), saveBtn({ previewId: p.id }, p)), cantSaveNote(), message());
  }
  // Leaving a saved question clears it, so nothing of it can join the next one.
  function backToSaved() { forget(); show('saved'); }
  function edit() { show(q.pendingFollow && q.turns.length ? 'follow' : 'ask'); }

  // "Save to stick". `mark` remembers that it was saved, or is being saved, so
  // it is not saved twice, even when the panel is closed and opened meanwhile.
  function saveBtn(what, mark, small) {
    const b = btn(mark.saved ? 'Saved to stick' : mark.saving ? 'Saving…' : 'Save to stick', small ? 'btn--sm' : 'btn--ghost', async () => {
      if (mark.saving || mark.saved) return;
      const mine = q, view = q.view;
      mark.saving = true;
      b.disabled = true;
      b.textContent = 'Saving…';
      const r = await api.save(what);
      mark.saving = false;
      mark.saved = r.ok;
      if (r.ok) refresh();
      if (q !== mine) return;
      const text = r.ok ? 'Saved. To open it on any PC with this stick, go to Recent Problems and press Saved questions. If you don’t see it there, press Ask Claude first. It is deleted after 30 days.' : words(r);
      const bad = !r.ok && r.code !== 'cancelled';
      if (!open || q.view !== view) { toast(r.ok ? 'Saved to the stick.' : text, bad); return; }
      if (b.isConnected) { b.disabled = r.ok; b.textContent = r.ok ? 'Saved to stick' : 'Save to stick'; } else draw();
      tell(text, bad);
      refocus(r.ok || !b.isConnected ? els.msg : b);
    });
    if (mark.saved || mark.saving) b.disabled = true;
    if (cantSave()) { b.disabled = true; b.setAttribute('aria-describedby', 'askCantSave'); }
    return b;
  }
  // Why "Save to stick" is off, in words on the page.
  function cantSaveNote() {
    if (!cantSave()) return null;
    const n = note(CANT_SAVE);
    n.id = 'askCantSave';
    return n;
  }

  // ---- 3. waiting ----
  async function send() {
    const mine = q;
    if (mine.sending || !mine.preview) return;
    mine.sending = true;
    const p = mine.preview;
    const follow = mine.pendingFollow;
    show('wait');
    const my = mine.seq;
    const r = await api.send(p.id);
    if (q !== mine || my !== mine.seq) {
      // Stopped, or moved on to another ticket: let main forget a new conversation too.
      if (r.ok && str(r.data.convId) && r.data.convId !== mine.convId) api.end(r.data.convId);
      return;
    }
    mine.sending = false;
    say('');
    const d = r.ok ? r.data : null;
    if (!d || !d.reply || typeof d.reply !== 'object' || !str(d.reply.cause)) {
      failed(r.ok ? { code: 'cut' } : r);
      if (!open) toast('Claude could not answer. Open Ask Claude to see why.', true);
      refresh();
      return;
    }
    if (str(d.convId)) mine.convId = d.convId;
    mine.left = Number.isFinite(d.followUpsLeft) ? d.followUpsLeft : null;
    Object.assign(mine.sentPages, p.readAt);
    mine.turns.push({ question: sentQuestion(p.text) || p.args.question, reply: d.reply, lines: arr(d.lines), bitlocker: d.bitlocker, where: follow && mine.turns.length ? mine.turns[0].where : p.args.where, costUsd: d.costUsd, usedUsd: d.usedUsd, limitUsd: d.limitUsd, saved: false });
    mine.preview = null;
    mine.fail = null;
    if (follow) { mine.follow = ''; mine.followPages = {}; mine.followSet = {}; }
    show('answer');
    if (open) say('Claude has answered.');
    else toast('Claude has answered. Open Ask Claude to read it.');
    refresh();
  }
  function viewWait() {
    heading('Waiting for Claude', 'You can close this panel and carry on. The answer will be here when you come back.');
    const spin = el('div', 'spinner');
    spin.setAttribute('aria-hidden', 'true');
    add(els.body, add(el('div', 'ask-wait'), spin, el('p', null, 'This can take a minute or two.')),
      row(btn('Cancel', '', async (b) => {
        const mine = q;
        mine.seq++; // the answer, if one still comes, is dropped
        b.disabled = true;
        b.textContent = 'Stopping…';
        await api.cancel();
        if (q !== mine) return;
        mine.sending = false;
        syncButtons();
        say('');
        failed({ code: 'cancelled' });
      })));
    say('Sent. Waiting for Claude. This can take a minute or two.');
  }

  // ---- 4. the answer ----
  const SURE = { fairly: ['Fairly sure', 'ok'], possible: ['Possible', 'warn'], guess: ['A guess', 'flat'] };
  // The line that was sent, looked up in what went with this answer, then in earlier ones.
  function lineText(n, at) {
    for (let i = at; i >= 0; i--) {
      const l = q.turns[i].lines.find((x) => x && x.n === n);
      if (l && typeof l.text === 'string') return l.text;
    }
    return null;
  }
  let refId = 0;
  // One reason, with a small "L8" button for each line it rests on. Pressing one
  // shows that line underneath.
  function whyItem(text, nums, at) {
    const li = el('li', null, text);
    const shown = [];
    for (const n of arr(nums)) {
      const sent = Number.isInteger(n) ? lineText(n, at) : null;
      if (sent === null) continue;
      const b = el('button', 'ask-ref', 'L' + n);
      b.type = 'button';
      b.title = 'Show the line that was sent';
      b.setAttribute('aria-label', 'Show line ' + n + ' of what was sent');
      b.setAttribute('aria-expanded', 'false');
      const out = el('span', 'ask-refline');
      out.id = 'askRef' + (++refId);
      out.hidden = true;
      add(out, el('b', null, 'L' + n), document.createTextNode(' ' + sent));
      b.setAttribute('aria-controls', out.id);
      b.addEventListener('click', () => {
        out.hidden = !out.hidden;
        b.setAttribute('aria-expanded', String(!out.hidden));
      });
      li.append(document.createTextNode(' '), b);
      shown.push(out);
    }
    return add(li, ...shown);
  }

  // The app's own rule. main marks the steps that touch the BIOS; the words are
  // checked here as well (and in "If that doesn't work"), so a reply that forgets
  // to say so still brings the warning up.
  const BIOS_RE = /bios|uefi|cmos|firmware|tpm|trusted platform|platform trust|secure[\s_-]{0,3}boot|\bptt\b|\bcsm\b|\bvmd\b|\bahci\b/i;
  function touchesBios(reply) {
    return arr(reply.steps).some((s) => s && (s.touchesBios === true || [s.text, s.detail, s.command].some((v) => BIOS_RE.test(str(v))))) || BIOS_RE.test(str(reply.ifNot));
  }
  function biosWarning(turn) {
    const lead = 'BitLocker can lock the customer out after a BIOS change. ';
    if (turn.where === 'other') return card('Before you change the BIOS', lead + 'Check BitLocker on that PC first. If it is on, save the recovery key before you go on.', true);
    if (turn.where === 'saved') {
      const was = { on: 'BitLocker was on', suspended: 'BitLocker was paused, but the drive was still encrypted', off: 'it was not encrypted' }[turn.bitlocker] || 'BitLocker could not be read, so treat it as on';
      return card('Before you change the BIOS', lead + 'When the faulty PC was read, ' + was + '. Check BitLocker on that PC again first, and save the recovery key if it is on.', true);
    }
    const keyBtn = btn('Open Safeguards', 'btn--sm', () => openPart('bitlocker'));
    if (turn.bitlocker === 'off') return card('Before you change the BIOS', lead + 'This PC: not encrypted, so there is no key to save.', true);
    if (turn.bitlocker === 'on') return card('Before you change the BIOS', lead + 'This PC: BitLocker is on. Save the recovery key first.', true, keyBtn);
    if (turn.bitlocker === 'suspended') return card('Before you change the BIOS', lead + 'This PC: BitLocker is paused, but the drive is still encrypted. Save the recovery key first, because it can switch itself back on after a restart.', true, keyBtn);
    return card('Before you change the BIOS', lead + 'BitLocker could not be read. Treat it as on. Save the recovery key first.', true, keyBtn);
  }

  // Opens part of the app from the fixed list, and nothing else.
  function openPart(id) {
    if (!has(OPEN, id)) return;
    closePanel(false);
    if (id === 'bitlocker' && window.tmBitlockerKeys) window.tmBitlockerKeys.open();
    else if (window.TMJobs && window.TMJobs.openTab) window.TMJobs.openTab(OPEN[id][1], OPEN[id][2]);
    if (q.turns.length) toast('Your answer is kept. Press Ask Claude on Recent Problems or Crash Analysis to go back to it.');
  }

  // Buttons open this PC's own pages, so an answer about another PC has none.
  function stepEl(s, where) {
    const li = el('li');
    const d = el('div');
    add(d, document.createTextNode(str(s.text)));
    if (str(s.detail)) add(d, el('small', null, str(s.detail)));
    if (str(s.command)) add(d, add(el('div', 'ask-cmd'), el('span', 'ask-pill ask-pill--flat', 'Not run'), el('code', null, str(s.command))));
    if (where === 'this' && has(OPEN, s.open)) add(d, add(el('div', 'tkp__row ask-go'), btn('Open ' + OPEN[s.open][0], 'btn--sm', () => openPart(s.open))));
    return add(li, d);
  }

  function viewAnswer() {
    const at = q.turns.length - 1;
    const t = q.turns[at];
    if (!t) { show('ask'); return; }
    const r = t.reply;
    heading('Claude’s suggestion', 'Not confirmed. Check before you act on it.');
    const canAsk = !!q.convId && q.left !== 0;
    const need = arr(r.need).map(str).filter(Boolean);
    const unsure = r.sure !== 'fairly' && r.sure !== 'possible';

    if (unsure) {
      const c = card('Claude is not sure', 'There isn’t enough here to be certain of a cause.' + (need.length ? ' This would help most:' : ''), false);
      if (need.length) add(c, needList(need));
      if (canAsk) add(c, add(el('div', 'tkp__row ask-go'), btn('Add more detail', 'btn--sm', () => show('follow'))));
      add(els.body, c);
    }
    const sure = SURE[has(SURE, r.sure) ? r.sure : 'guess'];
    add(els.body, col(row(el('span', 'ask-pill ask-pill--' + sure[1], sure[0])), el('p', 'ask-cause', str(r.cause))));

    const why = arr(r.why).filter((w) => w && str(w.text));
    const ignore = arr(r.ignore).map(str).filter(Boolean);
    if (why.length || ignore.length) {
      const c = col(el('h3', 'tkp__cap', 'Why'));
      if (why.length) {
        const ul = el('ul', 'ask-list');
        for (const w of why) add(ul, whyItem(str(w.text), w.lines, at));
        add(c, ul);
      }
      if (ignore.length === 1) add(c, note('You can ignore: ' + ignore[0]));
      else if (ignore.length) { add(c, note('You can ignore:')); const ul = el('ul', 'ask-list ask-list--dim'); for (const x of ignore) add(ul, el('li', null, x)); add(c, ul); }
      add(els.body, c);
    }

    if (touchesBios(r)) add(els.body, biosWarning(t));

    const steps = arr(r.steps).filter((s) => s && str(s.text));
    if (steps.length) {
      const ol = el('ol', 'ask-steps');
      for (const s of steps) add(ol, stepEl(s, t.where));
      add(els.body, col(el('h3', 'tkp__cap', 'What to do'), ol));
    }
    if (str(r.ifNot)) add(els.body, card('If that doesn’t work', str(r.ifNot), false));
    if (!unsure && need.length) add(els.body, col(el('h3', 'tkp__cap', 'What would help Claude'), needList(need)));

    const follow = btn('Ask a follow-up', 'btn--primary', () => show('follow'));
    follow.disabled = !canAsk;
    const ticket = btn(t.noted ? 'Saved to ticket' : 'Save to ticket', '', () => {
      if (!ticketNow()) { tell('Load the ticket in the top bar first, then open Ask Claude again. This answer is kept.', true); return; }
      show('ticket');
    });
    ticket.disabled = !q.convId || !!t.noted;
    add(els.body, row(follow, ticket, q.convId ? saveBtn({ convId: q.convId }, t) : null, btn('New question', 'btn--ghost', newQuestion)), cantSaveNote(), message());
    if (q.note) { tell(q.note); q.note = ''; }
    if (!q.convId) add(els.body, note('This is a saved answer. To go further, start a new question.'));
    else if (q.left === 0) add(els.body, note('That was the last follow-up for this question. Start a new question to ask more.'));
    if (spent(t.costUsd)) add(els.body, note('This answer cost ' + spent(t.costUsd) + '.' + (spent(t.usedUsd) && money(t.limitUsd) ? ' This month: ' + spent(t.usedUsd) + ' of your ' + money(t.limitUsd) + ' limit.' : '')));

    if (at > 0) {
      const d = el('details', 'ask-more');
      add(d, el('summary', null, 'Earlier in this conversation (' + at + ')'));
      for (const e of q.turns.slice(0, at)) add(d, add(el('div', 'tkp__block'), el('h3', 'tkp__cap', 'You asked'), el('p', 'tkp__notep', e.question), el('h3', 'tkp__cap', 'Claude suggested'), el('p', 'tkp__notep', str(e.reply.cause))));
      add(els.body, d);
    }
  }
  function needList(need) { const ul = el('ul', 'ask-list'); for (const n of need) add(ul, el('li', null, n)); return ul; }

  async function newQuestion() {
    if (q.turns.length) {
      const yes = window.tmConfirm ? await window.tmConfirm({ title: 'Start a new question?', message: 'This answer will be cleared. Save it to the ticket or the stick first if you want to keep it.', okLabel: 'New question', cancelLabel: 'Keep this answer' }) : true;
      if (!yes) return;
    } else if (q.text.trim() && window.tmConfirm) {
      if (!(await window.tmConfirm({ title: 'Start a new question?', message: 'What you typed will be cleared.', okLabel: 'New question', cancelLabel: 'Keep this question' }))) return;
    }
    forget();
    show('ask');
  }

  // ---- 5. follow-up ----
  function viewFollow() {
    heading('Ask a follow-up', 'Claude remembers this question until you start a new one or change ticket.');
    const where = q.turns[0].where;
    const [lab, box] = areaField('askFollow', 'What happened, or what do you want to know?', q.follow, MAX_QUESTION, (v) => { q.follow = v; });
    add(els.body, col(lab, box));
    // Only pages read since they were last sent (or never sent) are worth adding.
    const list = where === 'this' ? PAGES.filter((p) => { const r = pageRead(p.key); return r && q.sentPages[p.key] !== String(r.at); }) : [];
    if (list.length) add(els.body, pageTicks(list, 'Also send', q.followPages, q.followSet));
    if (where === 'this' && !list.some((p) => !p.ask)) add(els.body, note('If you read Crash Analysis or Recent Problems again, you can add that here too.'));
    add(els.body, row(btn('Check what will be sent', 'btn--primary', (b) => {
      if (!q.follow.trim()) return refuse(box, 'Type your follow-up first.');
      return check(b, { where: where === 'this' ? 'this' : 'other', other: where === 'other' ? { make: q.make.trim(), model: q.model.trim() } : null, question: q.follow.trim(), pages: chosen(list, q.followPages), convId: q.convId }, true);
    }), btn('Back to the answer', 'btn--ghost', () => show('answer'))), message());
  }

  // ---- 6. save to ticket ----
  function viewTicket() {
    const t = ticketNow();
    if (!t) { show('answer'); return; }
    heading('Save to ticket #' + t.number, 'Private note' + (t.customerName ? ' for ' + t.customerName : '') + '. The customer won’t see it.');
    const [lab, box] = areaField('askFixed', 'What fixed it?', q.fixed, 1000, (v) => { q.fixed = v; fill(); });
    box.rows = 3;
    const pre = el('div', 'ask-sent ask-notebox');
    const line = (label) => { const s = el('span'); add(pre, add(el('p'), el('b', null, label + ' '), s)); return s; };
    line('Problem:').textContent = q.turns[0].question;
    const fixed = line('Fixed by (technician):');
    line('Claude suggested (advice only):').textContent = str(q.turns[q.turns.length - 1].reply.cause);
    function fill() { fixed.textContent = q.fixed.trim() || 'Fix not confirmed'; }
    fill();
    add(els.body, col(lab, box, note('Leave it blank and the note says “Fix not confirmed”.')), pre,
      row(btn('Save private note', 'btn--primary', saveNote), btn('Back to the answer', 'btn--ghost', () => show('answer'))), message());
  }
  async function saveNote(b) {
    const mine = q;
    const t = ticketNow();
    const turn = mine.turns[mine.turns.length - 1];
    if (!t || mine.noting) return;
    mine.noting = true;
    b.disabled = true;
    b.textContent = 'Saving…';
    let r = null;
    try {
      // Asks first while the app thinks this PC belongs to another customer (thispc-ui.js).
      const yes = !window.tmTicketGuard || (await window.tmTicketGuard.confirm('Save this to the ticket'));
      const now = ticketNow();
      if (yes && q === mine && now && String(now.id) === String(t.id)) r = await api.note({ convId: mine.convId, whatFixed: mine.fixed.trim(), ticketId: t.id });
    } finally { mine.noting = false; }
    if (r && r.ok) {
      turn.noted = true;
      const done = 'Saved to ticket #' + t.number + ' as a private note.';
      if (q === mine && open && mine.view === 'ticket') { mine.note = done; show('answer'); els.msg.scrollIntoView({ block: 'nearest' }); } else toast(done);
      return;
    }
    if (q !== mine) return;
    if (!open || mine.view !== 'ticket') { if (r) toast('The note was not saved. Open Ask Claude to try again.', true); return; }
    if (b.isConnected) { b.disabled = false; b.textContent = 'Save private note'; } else draw();
    if (!r) tell('Not saved. Nothing was sent to Syncro.');
    else tell(r.error || has(FAIL, r.code) ? words(r) : 'Syncro did not take the note. Check the connection and try again.', true);
    refocus(b.isConnected ? b : els.msg);
  }

  // ---- 7. saved questions ----
  async function viewSaved() {
    heading('Saved questions', 'Kept on this stick, and deleted after 30 days.');
    const mine = q;
    const listEl = el('div', 'ask-col');
    add(els.body, listEl, row(btn('Back', 'btn--ghost', () => show('ask'))), message());
    listEl.textContent = 'Reading the stick…';
    const r = await api.listSaved();
    if (q !== mine || q.view !== 'saved' || !listEl.isConnected) return;
    listEl.textContent = '';
    if (!r.ok) { tell(r.error || 'The saved questions could not be read. Check that the stick is plugged in, then try again.', true); return; }
    if (!r.items.length) { add(listEl, note('Nothing is saved on this stick.')); return; }
    for (const x of r.items) {
      const box = el('div', 'tkp__block');
      const when = Number.isFinite(msOf(x.savedAt)) ? new Date(msOf(x.savedAt)).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      const name = str(x.title) || str(x.question) || 'Saved question';
      add(box, el('b', null, name));
      if (str(x.question) && str(x.question) !== name) add(box, el('p', 'tkp__notep', str(x.question)));
      add(box, note([when, x.answered ? 'answered' : 'not sent yet'].filter(Boolean).join(' · ')));
      const o = btn('Open', 'btn--sm', () => openSaved(x.id, o));
      const d = btn('Delete', 'btn--ghost btn--sm', async () => {
        if (window.tmConfirm && !(await window.tmConfirm({ title: 'Delete this saved question?', message: 'It is removed from the stick. This cannot be undone.', okLabel: 'Delete', deleteStyle: true }))) return;
        const del = await api.deleteSaved(x.id);
        if (!del.ok) { tell(del.error || 'It could not be deleted. Check that the stick is plugged in and not write-protected.', true); return; }
        await refresh();
        if (q.view === 'saved') show('saved');
      });
      o.setAttribute('aria-label', 'Open: ' + name.slice(0, 80));
      d.setAttribute('aria-label', 'Delete: ' + name.slice(0, 80));
      add(listEl, add(box, add(el('div', 'tkp__row'), o, d)));
    }
  }
  // Opens one as a question of its own: nothing of the last question goes with it.
  async function openSaved(id, b) {
    const mine = q;
    const my = ++mine.seq;
    b.disabled = true;
    const r = await api.openSaved(id);
    const s = r.saved;
    if (q !== mine || my !== mine.seq) { b.disabled = false; if (s && s.convId) api.end(s.convId); return; }
    if (!s || (!s.turns.length && !s.preview)) {
      b.disabled = false;
      tell(r.error || 'That question could not be opened. It may have been deleted or damaged.', true);
      refocus(b);
      return;
    }
    if (mine.convId) api.end(mine.convId);
    q = fresh();
    q.ticketId = mine.ticketId;
    q.convId = s.convId;
    q.left = s.left;
    // 'saved': it was read on the faulty PC, which is probably not this one.
    const where = s.where === 'other' ? 'other' : 'saved';
    q.turns = s.turns.map((t) => ({ question: t.question, reply: t.reply, lines: t.lines, bitlocker: s.bitlocker, where, saved: true }));
    if (s.preview) {
      q.pendingFollow = q.turns.length > 0;
      q.preview = { id: s.preview.id, text: s.preview.text, notice: s.preview.notice, args: { where, other: null, question: sentQuestion(s.preview.text), pages: [] }, readAt: {}, saved: true, savedId: id };
    }
    syncButtons();
    show(s.preview ? 'preview' : 'answer');
  }

  // ---- 8. when it goes wrong ----
  function alertCard(f, ...kids) {
    const c = card(f.title, f.text, true, ...kids);
    c.setAttribute('role', 'alert');
    return c;
  }
  function viewFail() {
    const f = q.fail;
    const p = q.preview;
    heading('Ask Claude', q.turns.length ? 'Your earlier answer is still here.' : 'Your question is still here.');
    const make = {
      again: () => btn('Check and try again', 'btn--sm', (b) => { if (p && p.savedId) openSaved(p.savedId, b); else if (q.args) check(b, q.args, q.pendingFollow); else edit(); }),
      edit: () => btn('Edit the question', 'btn--sm', edit),
      settings: () => btn('Open Settings', 'btn--sm', goSettings),
      save: () => (p && !cantSave() ? saveBtn({ previewId: p.id }, p, true) : null),
    };
    const fixedText = !!(p && p.savedId); // a saved question goes as it was saved
    const kids = f.go.filter((k) => k !== 'edit' || !fixedText).map((k) => make[k]());
    if (f.go.length && !f.go.includes('edit') && !fixedText) kids.push(btn('Edit the question', 'btn--ghost btn--sm', edit));
    if (f.code === 'scam' || f.code === 'scam-unknown') kids.push(scamBtn());
    // Do not tell someone to save when it cannot be saved here.
    let text = f.text;
    if (f.go.includes('save') && (cantSave() || !p)) text = text.replace(/\s*Save the question to the stick[^.]*\./, '');
    if (f.go.includes('save') && cantSave()) text += ' ' + CANT_SAVE + (f.go[0] === 'save' ? ' If this PC can’t connect, ask from the bench PC and choose “A different PC”.' : '');
    // There is always a way on. A scam job is the exception: the question comes back once it is closed.
    const stuck = f.code === 'scam' || f.code === 'missing';
    const on = [q.turns.length ? btn('Back to the answer', 'btn--ghost', () => show('answer')) : null, fixedText ? btn('Back to saved questions', 'btn--ghost', backToSaved) : null, stuck ? null : btn('New question', 'btn--ghost', newQuestion)].filter(Boolean);
    add(els.body, alertCard({ title: f.title, text }, ...kids), on.length ? row(...on) : null, message());
  }

  // =====================================================================
  // The Ask Claude buttons on Crash Analysis and Recent Problems
  // =====================================================================
  // Added from here so those pages do not need to know about this one. Each
  // button is off until main holds a reading from that page, and the line under
  // it still offers the way in for a PC that will not start.
  const spots = [];
  function addButton(page, holder, before, lineAfter) {
    if (!holder) return;
    const b = btn('Ask Claude', 'btn--primary ask-open', () => openPanel(b));
    b.id = 'askOpen-' + page;
    holder.insertBefore(b, before && before.parentNode === holder ? before : null);
    const line = el('p', 'muted ask-off');
    line.id = 'askOff-' + page;
    const other = el('button', 'ask-other', 'Ask about a different PC');
    other.type = 'button';
    other.addEventListener('click', () => openPanel(other, 'other'));
    line.append(document.createTextNode('Ask Claude turns on once this page has read the PC. If the faulty PC won’t start: '), other);
    // A question saved on the faulty PC is opened from here on the bench PC.
    const saved = el('button', 'ask-other ask-saved', 'Saved questions');
    saved.type = 'button';
    saved.hidden = true;
    saved.addEventListener('click', () => openPanel(saved, 'saved'));
    line.append(saved);
    lineAfter.insertAdjacentElement('afterend', line);
    b.setAttribute('aria-describedby', line.id);
    spots.push({ page, b, line, saved });
  }
  function syncButtons() {
    for (const s of spots) {
      const on = !!pageRead(s.page) || q.turns.length > 0 || q.sending;
      s.b.disabled = !on;
      s.line.hidden = on;
      s.saved.hidden = !hasSaved();
      if (s.page === 'events') {
        // As drawn in the approved screens: once there is something to ask about,
        // Ask Claude is the main button and the scan steps back.
        const scan = $('dgEventsGo');
        if (scan) { scan.classList.toggle('btn--primary', !on); scan.classList.toggle('btn--ghost', on); scan.textContent = on ? 'Scan again' : 'Scan recent problems'; }
      }
    }
  }
  function watch(node) {
    if (!node) return;
    let t = null;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(refresh, 150); }).observe(node, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  }

  // =====================================================================
  // Settings > Claude
  // =====================================================================
  function setMsg(text, isError) {
    const p = $('askSetStatus');
    if (!p) return;
    if (p.textContent !== (text || '')) p.textContent = text || ''; // the same words are not read out twice
    p.classList.toggle('test-err', !!isError);
  }
  function drawSettings(fail) {
    if (!$('askCard')) return;
    const s = status;
    const none = !s || !s.hasKey;
    $('askKeyNew').hidden = !none;
    $('askKeyHave').hidden = none;
    const cant = !!s && s.canSave === false;
    $('askKeyNo').hidden = !(cant && none);
    $('askKey').disabled = !s || cant;
    $('askKeySave').disabled = !s || cant;
    $('askLimitSave').disabled = !s;
    $('askLimitNote').textContent = s ? str(s.limitNote) : '';
    const lim = $('askLimit');
    if (s && document.activeElement !== lim) lim.value = Number.isFinite(Number(s.limitUsd)) ? String(s.limitUsd) : '';
    $('askUsed').textContent = s ? 'Claude bills in dollars. Used so far this month: ' + (spent(s.usedUsd) || 'could not be read') + '.' : '';
    if (fail) setMsg(fail.error || fail.code === 'missing' ? words(fail) : 'The Claude settings could not be read. Open this page again.', true);
  }
  // Runs one Settings action with its button off, then reads the settings again.
  async function setting(b, busyText, act, okText) {
    if (b.disabled) return false;
    const label = b.textContent;
    b.disabled = true;
    setMsg(busyText);
    const r = await act();
    b.disabled = false;
    b.textContent = label;
    const tellIt = () => setMsg(r.ok ? okText : r.error || has(FAIL, r.code) ? words(r) : 'That did not work. Try again.', !r.ok);
    tellIt();
    await refresh();
    tellIt(); // reading the settings again can have put its own message there
    return r.ok;
  }
  function wireSettings() {
    if (!$('askCard')) return;
    $('askKeySave').addEventListener('click', async () => {
      const box = $('askKey');
      const key = box.value.trim();
      if (!key) { setMsg('Paste the key first.', true); box.focus(); return; }
      const ok = await setting($('askKeySave'), 'Saving…', async () => {
        let r = await api.saveKey(key);
        // An installed copy: main asks whose PC it is before a key is kept on it.
        if (!r.ok && r.code === 'own-pc') {
          const yes = window.tmConfirm && await window.tmConfirm({ title: 'Is this your own PC?', message: 'TM Toolset is installed on this PC, not running from a stick, so the key would stay here. Only save it on a PC that belongs to the shop.', okLabel: 'Yes, save it here' });
          if (!yes) return { ok: false, code: 'not-own', error: 'The key was not saved.' };
          r = await api.saveKey(key, true);
        }
        // Out of the box at once, whatever happens next.
        if (r.ok) { box.value = ''; if (window.TMReveal) window.TMReveal.hide(box); }
        return r;
      }, 'Key saved. Press Test to check it.');
      if (ok) $('askKeyTest').focus();
    });
    $('askKeyTest').addEventListener('click', () => setting($('askKeyTest'), 'Testing…', () => api.testKey(), 'The key works.'));
    $('askKeyRemove').addEventListener('click', async () => {
      if (window.tmConfirm && !(await window.tmConfirm({ title: 'Remove the Claude key?', message: 'It is taken off this stick. The key itself keeps working until you delete it in the Claude Console.', okLabel: 'Remove', danger: true }))) return;
      if (await setting($('askKeyRemove'), 'Removing…', () => api.removeKey(), 'Key removed from this stick.')) $('askKey').focus();
    });
    $('askLimitSave').addEventListener('click', () => {
      const v = Number($('askLimit').value);
      if (!$('askLimit').value.trim() || !Number.isFinite(v) || v < 1 || v > 100) { setMsg('Type a limit between 1 and 100 dollars.', true); $('askLimit').focus(); return; }
      setting($('askLimitSave'), 'Saving…', () => api.setLimit(v), 'Limit saved.');
    });
    $('askConsole').addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl(CONSOLE_URL); });
    const nav = document.querySelector('#settingsSub [data-ssub="claude"]');
    if (nav) nav.addEventListener('click', () => { setMsg(''); refresh(); });
  }

  // =====================================================================
  // Start-up
  // =====================================================================
  function init() {
    els.wrap = $('askWrap');
    if (!els.wrap) return;
    els.panel = $('askPanel');
    els.title = $('askTitle');
    els.sub = $('askSub');
    els.state = $('askState');
    els.body = $('askBody');
    $('askClose').addEventListener('click', () => closePanel(true));
    $('askBackdrop').addEventListener('click', () => { if (Date.now() - openedAt > 400) closePanel(true); });
    wireSettings();

    if (api.there()) {
      const crash = $('crashSyncro');
      if (crash) addButton('crash', crash.parentNode, crash, crash.closest('.info-top'));
      const scan = $('dgEventsGo');
      if (scan) {
        const sync = $('dgEventsSyncro');
        const bar = scan.parentNode;
        // In the approved order: Ask Claude, Send to Syncro, then the scan.
        if (sync) { sync.classList.remove('btn--primary'); bar.appendChild(scan); }
        addButton('events', bar, bar.firstChild, bar);
      }
      watch($('crashContent'));
      watch($('dgEventsResult'));
      syncButtons();
    }
    refresh();

    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange((t) => {
        const id = t && t.id != null ? String(t.id) : null;
        if (id === q.ticketId) return;
        // Asked before any ticket was loaded: it belongs to the first one that is,
        // or there would be no way to save the answer.
        if (q.ticketId === null) { q.ticketId = id; return; }
        const lost = q.turns.length > 0 || !!q.text.trim();
        closePanel(false);
        forget();
        // After ticket.js has said what it loaded, or its message would cover this one.
        if (lost) setTimeout(() => toast('The ticket changed, so your Ask Claude question was cleared.' + (id ? ' The new ticket is in the top bar.' : '')), 0);
      });
    }
    if (window.tmPresent) window.tmPresent.onChange((on) => { if (on) closePanel(false); });
  }
  // "Ask Claude about this" on the PC monitor: the usual panel, with Performance
  // ticked for this question. When an earlier answer is still there, it opens on
  // that answer's follow-up, with Performance ticked there: opening on the old
  // answer would show no sign of the readings. When no follow-up can take them
  // (the earlier question was about a different PC, or none are left), the
  // answer is shown with a line that says what to do.
  // The tick can still be taken off, and the preview shows what it adds.
  function openPerformance(from) {
    if (!els.wrap || !api.there() || customerView()) return false;
    perfAsked = true;
    if (!started()) q.where = 'this';
    if (open) { if (q.view === 'ask' || q.view === 'follow') draw(); return true; }
    let cannot = '';
    if (q.view === 'answer' && q.turns.length && !q.sending) {
      const other = q.turns[0].where !== 'this';
      if (!other && q.convId && q.left !== 0) { q.seq++; q.view = 'follow'; }
      else cannot = other
        ? 'This answer is about a different PC, so this PC’s performance readings cannot be added to it. Press New question to ask about this PC.'
        : 'No more follow-ups can be added to this answer. Press New question to ask about this PC’s performance.';
    }
    openPanel(from);
    perfAsked = true; // closePanel() is the only thing that clears it
    if (open && cannot && q.view === 'answer') tell(cannot, false);
    return open;
  }
  window.TMAsk = Object.freeze({ openIds: Object.freeze(Object.keys(OPEN)), openPerformance });

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init);
  else init();
})();
