'use strict';

// Scam recovery screen (approved second sample, FOLLOWUPS section 41).
// Steps: 1 Make safe, 2 Set up, 3 Check, 4 Decide and fix, 5 Check again,
// 6 Report. Talks to window.scam (engine channels) and window.scamLib (the
// read-only scam library). The library view itself is built by
// scam-library-ui.js inside #scamLibRoot; this file only shows and hides it.
//
// Rules this file keeps:
//   - The page sends only ids (job, finding, action, journal entry), a profile
//     key, a date and the technician's own answers. Main finds every real
//     target in the stored scan.
//   - Everything that came from the customer's PC (program names, paths,
//     account names) and from the library goes in with textContent only.
//   - Fixes are switched off in this version (main's release-flags.js). Each
//     fix button is shown disabled with main's plain reason beside it and the
//     by-hand steps under it, never as a button that does nothing. Leave (with
//     a reason) and taking that back only record a decision, so they work.
//   - The Make safe quick check runs only when the technician clicks the tab
//     or "Check now", never on a tab restored at start-up.
//   - Counts (tools on the list, scam types, groups) are always read from
//     main, never written here.
//   - The customer's name for the report is kept in memory only, and cleared
//     when the job is finished.
(function () {
  const $ = (id) => document.getElementById(id);

  // ---------- fixed words ----------
  const NOT_WIRED = 'This part of Scam recovery is not connected in this build, so nothing was done. Restart TM Toolset. If this message stays, the update did not install fully: install it again.';
  const NO_PS = 'Windows PowerShell could not be found on this computer, so nothing can be checked here. Scam recovery only works on Windows.';
  const FIXES_OFF_FALLBACK = 'Fixes are switched off in this version until they have been tried on a spare PC. Do this one by hand for now, using the steps shown.';
  const COLLECTORS = [
    ['quick', 'What is running now'],
    ['remote', 'Remote-control programs'],
    ['newprog', 'New programs'],
    ['settings', 'Security settings'],
    ['accounts', 'Accounts and network'],
  ];
  const GROUP_ORDER = ['remote-tools', 'new-programs', 'security', 'damage', 'accounts-network'];
  const GROUP_FALLBACK = {
    'remote-tools': 'Remote-control programs',
    'new-programs': 'New programs since the chosen date',
    security: 'Security settings',
    damage: 'Damage and lock-in',
    'accounts-network': 'Accounts and network',
  };
  const TILES = [
    ['needs-decision', 'Need a decision', 'bad'],
    ['fixed', 'Fixed', 'done'],
    ['left', 'Left as it is', 'warn'],
    ['clear', 'Nothing found', 'ok'],
    ['could-not-check', 'Could not check', ''],
  ];
  // Used only until main's listActions gives the real label for a row.
  const ACTION_LABELS = {
    'stop-process': 'Stop it now', 'stop-service': 'Stop the service now', 'disconnect-network': 'Disconnect the internet',
    'remove-program': 'Remove', 'quarantine-file': 'Quarantine', 'remove-defender-exclusion': 'Remove exclusion',
    'resume-windows-update': 'Resume Windows Update', 'remove-lockin-policy': 'Switch back on', 'switch-off-remote-desktop': 'Switch Remote Desktop off',
    'remove-proxy': 'Remove proxy', 'remove-startup-entry': 'Remove start-up entry', 'remove-startup-shortcut': 'Remove start-up shortcut',
    'disable-scheduled-task': 'Switch task off', 'disable-service': 'Switch service off', 'remove-hosts-line': 'Remove line',
    'remove-port-proxy': 'Remove forwarding', 'disable-firewall-rule': 'Switch rule off', 'disable-account': 'Switch account off',
    'delete-expired-quarantine': 'Delete expired files', 'put-back': 'Put back',
  };
  // Short labels from the approved sample. The library's own titles stay as
  // the button's tooltip; an id the library no longer has is not shown.
  const GROUP_SHORT = {
    'rang-me': 'Someone rang me', 'on-screen': 'It started on my screen, or I searched for help', message: 'A text, email or QR code',
    'someone-i-know': 'Someone I know', money: 'Buying or investing', 'accounts-business': 'My phone or accounts', 'at-the-door': 'At the door',
  };
  // The first answers shown for "Who" and "How paid"; the rest are under "Other…".
  const WHO_FIRST = [['device-maker', 'HP'], ['tech-company', 'Microsoft'], ['broadband-or-phone', 'BT'], ['retailer', 'Amazon'], ['bank', 'A bank']];
  const PAY_FIRST = [['card', 'Card'], ['bank-transfer', 'Bank transfer'], ['gift-cards', 'Gift cards'], ['crypto', 'Crypto'], ['cash', 'Cash or courier'], ['none', 'Nothing paid']];
  const LOSS_SHORT = { none: 'Nothing', 'under-100': 'Under £100', '100-to-500': '£100 to £500', '500-to-5000': '£500 to £5,000', 'over-5000': 'More', 'not-said': 'Not said' };
  // The by-hand box's heading for each fix: says what is done, not the button's words.
  const HAND_LABELS = {
    'stop-process': 'End the program', 'stop-service': 'Stop the service', 'disable-service': 'Switch the service off',
    'remove-program': 'Uninstall it', 'quarantine-file': 'Move the file away', 'remove-startup-entry': 'Switch off its start-up entry',
    'remove-startup-shortcut': 'Move its start-up shortcut away', 'disable-scheduled-task': 'Switch off the scheduled task',
    'disable-firewall-rule': 'Switch off its firewall rule', 'put-back': 'Put it back',
  };
  const SEEN = [['card-number', 'Card number'], ['bank-login', 'Bank log-in'], ['code', 'A code sent to the phone'], ['email-open', 'Email was open'], ['photo-id', 'Photo ID']];
  const CONNECTED = [['yes', 'Yes'], ['no', 'No'], ['not-sure', 'Not sure']];
  const IDENTITY_WORDS = {
    certain: 'Certain which program this is',
    strong: 'Fairly sure which program this is',
    likely: 'Probably this program',
    weak: 'A weak match only',
  };
  const OWNER_WORDS = {
    ours: ['Ours', 'scm-owner--ours'],
    'customers-own': ['The customer\'s own', ''],
    work: ['Work', ''],
    'makers-support-tool': ['Maker\'s support tool', ''],
    old: ['Old, not used', ''],
    'not-recognised': ['Not recognised', 'scm-owner--unk'],
  };
  const STEP_NO = { 'make-safe': 1, 'set-up': 2, checking: 3, results: 4, report: 6 };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAY_MS = 86400000;

  // ---------- state ----------
  const st = {
    initP: null,
    status: null,          // scam:status
    psMissing: false,
    step: 'make-safe',
    stepBeforeLib: 'make-safe',
    busy: '',              // what is running: 'quick' | 'scan' | 'action' | 'pdf' | ...
    quickAt: 0,
    money: '',
    // set up
    meta: null, caseTags: null, toolList: null, profiles: null,
    groupId: '', search: '', searchHits: null,
    typeId: '', typeTitle: '', otherText: '',
    answers: { pretendedToBe: '', pretendedName: '', connected: '', paymentMethod: [], lossBand: '', seen: [], phoneInvolved: false, workUse: false },
    whenValue: '', whenPick: '', profileKey: '',
    toolText: '', toolName: '', connectHow: '',
    whoMore: false, payMore: false,   // "Other…" opened on the Who / How paid questions
    // the job
    job: null, jobId: '',
    view: null,            // { job, scanNumber, scanFinishedUtc, results, fixesOff, ... } from main
    actions: {},           // findingId -> listActions data
    actionsSeq: 0,
    againDone: false,
    lastScanKind: '',
    panels: null,
    showAll: {},           // group/toggle id -> true
    customerName: '',
    pdfMade: false,
    progress: { collector: '', n: 0, total: 0 },
  };

  // ---------- small helpers ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function setHidden(n, h) { if (n) n.hidden = !!h; }
  function btn(label, cls, onClick) {
    const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function offBtn(b, reason) {
    b.disabled = true;
    b.setAttribute('aria-disabled', 'true');
    if (reason) b.title = reason;
    return b;
  }
  function toast(msg, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 3600);
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function msOf(iso) { const t = Date.parse(String(iso || '')); return Number.isFinite(t) ? t : null; }
  // "Wed 9 Dec 2026, 14:00" in this PC's local time.
  function dateTime(iso) {
    const t = msOf(iso);
    if (t === null) return '';
    const d = new Date(t);
    return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ', ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  // '2026-12-20' (a date with no time) as '20 Dec 2026'.
  function dayOnly(text) {
    const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(text || ''));
    if (!m) return '';
    const mo = Number(m[2]);
    return mo >= 1 && mo <= 12 ? Number(m[3]) + ' ' + MONTHS[mo - 1] + ' ' + m[1] : '';
  }
  function shortDay(iso) {
    const t = msOf(iso);
    if (t === null) return '';
    const d = new Date(t);
    return d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  function localInputValue(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function str(v) { return typeof v === 'string' ? v : ''; }
  function api() { return window.scam && typeof window.scam === 'object' ? window.scam : null; }
  function lib() { return window.scamLib && typeof window.scamLib === 'object' ? window.scamLib : null; }

  // Every call to main goes through here: a missing bridge or channel becomes
  // a plain error instead of an exception.
  async function call(obj, name, ...args) {
    if (!obj || typeof obj[name] !== 'function') return { ok: false, code: 'no-channel', error: NOT_WIRED };
    try {
      const r = await obj[name](...args);
      if (r && typeof r === 'object' && typeof r.ok === 'boolean') return r;
      return { ok: false, code: 'bad-answer', error: 'Scam recovery got an answer it did not understand, so nothing more was done. Restart TM Toolset and try again.' };
    } catch (e) {
      const msg = String(e && e.message || '');
      if (/No handler registered/i.test(msg)) return { ok: false, code: 'no-channel', error: NOT_WIRED };
      return { ok: false, code: 'failed', error: 'Scam recovery hit a problem it did not expect, so nothing was changed. Restart TM Toolset and try again.' };
    }
  }
  const fixesOffMsg = () => (st.status && str(st.status.fixesOffMessage)) || FIXES_OFF_FALLBACK;
  const fixesOff = () => !(st.status && st.status.fixesEnabled === true) || !!(st.view && st.view.fixesOff === true);

  // Show a refusal or failure from main where the action was: the error, then
  // main's "why" lines, then the buttons that make sense here.
  function showErr(box, res, buttons) {
    if (!box) return;
    clear(box);
    const r = res || {};
    let msg = str(r.error) || 'That did not work. Try again.';
    if (r.code === 'no-powershell') st.psMissing = true;
    box.appendChild(el('p', null, msg));
    const why = Array.isArray(r.why) ? r.why : (typeof r.why === 'string' && r.why ? [r.why] : []);
    if (why.length) {
      const ul = el('ul');
      why.slice(0, 12).forEach((w) => { if (typeof w === 'string' && w) ul.appendChild(el('li', null, w)); });
      box.appendChild(ul);
    }
    const bs = (buttons || []).filter(Boolean);
    if (bs.length) {
      const row = el('div', 'scm-row');
      bs.forEach((b) => row.appendChild(btn(b.label, 'btn--sm' + (b.primary ? ' btn--primary' : ''), b.fn)));
      box.appendChild(row);
    }
    box.hidden = false;
  }
  function hideErr(box) { if (box) { clear(box); box.hidden = true; } }
  function startBusy(kind, label, text) {
    st.busy = kind;
    try { if (window.TMActivity) window.TMActivity.start('scam-' + kind, label, 'scam'); if (text && window.TMActivity) window.TMActivity.update('scam-' + kind, text); } catch { /* ignore */ }
  }
  function endBusy(kind) {
    if (st.busy === kind) st.busy = '';
    try { if (window.TMActivity) window.TMActivity.end('scam-' + kind); } catch { /* ignore */ }
  }
  function focusEl(n) { try { if (n && !n.hidden) n.focus(); } catch { /* ignore */ } }

  // ---------- steps ----------
  function setStep(step) {
    st.step = step;
    const map = { 'make-safe': 'scmSafe', 'set-up': 'scmSetup', checking: 'scmCheck', results: 'scmResults', report: 'scmReport', library: 'scmLibView' };
    Object.entries(map).forEach(([k, id]) => setHidden($(id), k !== step));
    setHidden($('scmResume'), true);
    const lib = step === 'library';
    if (!lib && window.tmScamLibrary && typeof window.tmScamLibrary.hide === 'function') { try { window.tmScamLibrary.hide(); } catch { /* ignore */ } }
    setHidden($('scamLibRoot'), !lib);
    const at = lib ? (STEP_NO[st.stepBeforeLib] || 1) : stepNumber(step);
    const cur = lib ? 0 : at;
    $('scmSteps').querySelectorAll('li').forEach((li) => {
      const n = Number(li.dataset.n);
      if (n === cur) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      li.classList.toggle('done', n < at && (n !== 5 || st.againDone));
    });
    setHidden($('scmSteps'), lib);
    setHidden($('scmLibBtn'), lib || !(window.tmScamLibrary && typeof window.tmScamLibrary.show === 'function'));
  }
  function stepNumber(step) {
    if (step === 'checking') return st.lastScanKind === 'again' ? 5 : 3;
    if (step === 'results') return st.againDone ? 5 : 4;
    return STEP_NO[step] || 1;
  }

  // ---------- opening the tab ----------
  // One start-up per opening of the app, shared by everything that asks.
  function init() {
    if (!st.initP) st.initP = initOnce();
    return st.initP;
  }
  async function initOnce() {
    if (!api()) {
      showErr($('scmTopErr'), { error: NOT_WIRED });
      [$('scmQuickGo'), $('scmToSetup')].forEach((b) => offBtn(b, NOT_WIRED));
      return;
    }
    const s = await call(api(), 'status');
    if (s.ok && s.data) {
      st.status = s.data;
      if (s.data.winpe === true) {
        setHidden($('scmWinpe'), false);
        const tab = document.querySelector('.tab[data-tab="scam"]');
        if (tab) tab.hidden = true;
      }
      if (s.data.powershell === false) { st.psMissing = true; showErr($('scmTopErr'), { error: NO_PS + (window.tmScamLibrary ? ' The scam library still works.' : '') }); }
      if (s.data.fixesEnabled !== true) { $('scmFixesOff').textContent = 'Fixes are switched off in this version: every fix is shown with the steps to do it by hand. Leaving a finding with a reason still works.'; setHidden($('scmFixesOff'), false); }
    } else {
      showErr($('scmTopErr'), s, [{ label: 'Try again', fn: () => { st.initP = null; hideErr($('scmTopErr')); init(); } }]);
    }
    updateQuickButton();
    await checkResume(false);
  }

  // An open (or clean but not closed) job on this stick: offer to carry on.
  async function checkResume(fromCreate) {
    const r = await call(api(), 'listJobs');
    if (!r.ok) { if (fromCreate) showErr($('scmStartErr'), r); return; }
    const jobs = arr(r.data && r.data.jobs).filter((j) => j && j.readable !== false && j.state && j.state !== 'closed');
    // This PC's jobs first; another PC's job can only be closed from here.
    jobs.sort((a, b) => (b.thisPc === true) - (a.thisPc === true) || (msOf(b.updatedUtc) || 0) - (msOf(a.updatedUtc) || 0));
    const j = jobs[0];
    if (!j || (st.jobId && st.jobId === j.jobId)) return;
    const mine = j.thisPc === true;
    const job = mine ? await (async () => { const res = await call(api(), 'results', j.jobId); return res.ok && res.data && res.data.job ? res.data.job : null; })() : null;
    const box = $('scmResume');
    const parts = ['Started ' + (dateTime(j.createdUtc) || 'on an unknown date')];
    if (job && job.computerName) parts.push('on ' + job.computerName);
    if (j.ticketNumber) parts.push('for ticket #' + j.ticketNumber);
    parts.push(j.state === 'clean' ? 'Marked clean, not finished yet.' : (j.scans ? plural(j.scans, 'check', 'checks') + ' so far.' : 'No checks yet.'));
    $('scmResumeText').textContent = mine
      ? parts.slice(0, -1).join(' ') + '. ' + parts[parts.length - 1] + ' Only one job can be open for a PC at a time.'
      : 'This USB stick holds an open scam recovery job from another PC (' + parts.slice(0, -1).join(' ').replace(/^Started/, 'started') + '). Carry it on from that PC, or close it here. Its findings are not shown on this PC.';
    setHidden($('scmResumeGo'), !mine);
    $('scmResumeNew').textContent = mine ? 'Close it and start a new job' : 'Close that job';
    box.dataset.jobId = j.jobId;
    hideErr($('scmResumeErr'));
    box.hidden = false;
    if (fromCreate) focusEl($('scmResumeGo'));
  }

  async function resumeJob() {
    const id = $('scmResume').dataset.jobId;
    if (!id) return;
    const r = await call(api(), 'results', id);
    if (!r.ok) { showErr($('scmResumeErr'), r, [{ label: 'Try again', fn: resumeJob }]); return; }
    st.job = r.data.job; st.jobId = r.data.job.jobId;
    st.actions = {}; st.panels = null;
    applySetup(r.data.setup);
    if (!st.toolList) loadToolList();
    if (r.data.results) {
      st.view = r.data;
      st.againDone = Number(r.data.scanNumber) > 1;
      setStep('results');
      renderResults();
      loadActions();
      loadPanels();
    } else {
      st.view = null;
      await enterSetup();
    }
  }

  async function closeOpenAndRestart() {
    const id = $('scmResume').dataset.jobId;
    if (!id) return;
    const ok = window.tmConfirm ? await window.tmConfirm({ title: 'Close the open job?', message: 'The open job is closed as it stands. Its findings stay on the USB stick for 90 days and are not changed. Syncro posting comes back on for that PC. Then you can start a new job.', okLabel: 'Close it' }) : false;
    if (!ok) return;
    const r = await call(api(), 'closeJob', id);
    if (!r.ok) { showErr($('scmResumeErr'), r, [{ label: 'Try again', fn: closeOpenAndRestart }]); return; }
    if (st.jobId === id) resetJob();
    setHidden($('scmResume'), true);
    toast('The open job was closed.');
    setStep('make-safe');
  }

  // ---------- step 1: make safe ----------
  function updateQuickButton() {
    const b = $('scmQuickGo');
    const note = $('scmQuickNote');
    b.disabled = false; b.removeAttribute('aria-disabled'); b.title = '';
    note.textContent = '';
    if (!api()) { offBtn(b, NOT_WIRED); return; }
    if (st.psMissing) { offBtn(b, NO_PS); note.textContent = 'Needs Windows PowerShell, which this computer does not have.'; return; }
    if (st.busy === 'quick') { offBtn(b, 'Checking now'); }
  }

  async function quickCheck() {
    if (!api() || st.busy === 'quick' || st.psMissing) return;
    st.quickAt = Date.now();
    hideErr($('scmQuickErr'));
    setHidden($('scmQuickStatus'), false);
    startBusy('quick', 'Scam recovery: what is running now');
    updateQuickButton();
    const r = await call(api(), 'quickCheck', { profileKey: st.profileKey || '' });
    setHidden($('scmQuickStatus'), true);
    endBusy('quick');
    updateQuickButton();
    if (!r.ok) {
      clear($('scmQuickList'));
      $('scmLiveCard').classList.remove('scm-card--live');
      showErr($('scmQuickErr'), r, st.psMissing ? [] : [{ label: 'Try again', fn: quickCheck }]);
      updateQuickButton();
      return;
    }
    renderQuick(r.data || {});
  }

  function byHandFor(f, actionId) {
    const own = f && f.byHand && typeof f.byHand === 'object' ? f.byHand[actionId] : null;
    if (Array.isArray(own) && own.length) return own;
    const gen = st.status && st.status.byHand && Array.isArray(st.status.byHand[actionId]) ? st.status.byHand[actionId] : null;
    return gen || [];
  }
  // "Look for": what the steps' "shown above" means, from the stored scan (main's lookFor).
  function lookForBox(box, lines) {
    if (!lines || !lines.length) return;
    const p = el('div', 'scm-lookfor');
    p.appendChild(el('b', null, 'Look for: '));
    lines.slice(0, 6).forEach((l, i) => { if (i) p.appendChild(el('br')); p.appendChild(el('span', 'scm-path', l)); });
    const cap = box.querySelector('.scm-byhand-cap');
    if (cap && cap.nextSibling) box.insertBefore(p, cap.nextSibling); else box.appendChild(p);
  }
  function handBox(title, steps, reason) {
    const box = el('div', 'scm-handbox');
    if (reason) box.appendChild(el('p', 'scm-off', reason));
    if (title) box.appendChild(el('p', 'scm-byhand-cap', title));
    if (steps && steps.length) {
      const ol = el('ol', 'scm-byhand');
      steps.forEach((s) => ol.appendChild(el('li', null, s)));
      box.appendChild(ol);
    }
    return box;
  }

  function renderQuick(data) {
    const list = $('scmQuickList');
    clear(list);
    const res = data.results || {};
    const fs = arr(res.findings);
    const ownerOf = (f) => (f.owner && typeof f.owner === 'object' ? f.owner.owner : f.owner) || '';
    const live = fs.filter((f) => f.runningNow === true && ownerOf(f) !== 'ours' && (f.kind === 'remote-tool' || f.kind === 'context-tool'));
    const ours = fs.filter((f) => f.runningNow === true && ownerOf(f) === 'ours');
    const off = fixesOff();
    // The reason the Stop buttons are unavailable, said once for the whole list.
    const stopWhy = off ? fixesOffMsg() : 'Stopping it from here needs a job, which starts in step 2.';
    if (live.some((f) => f.kind !== 'context-tool')) {
      const p = el('p', 'scm-off', stopWhy);
      p.id = 'scmQuickOff';
      list.appendChild(p);
    }
    live.forEach((f) => {
      const line = el('div', 'scm-status');
      line.appendChild(el('span', 'scm-pulse', null)).setAttribute('aria-hidden', 'true');
      const box = el('div');
      box.appendChild(el('b', null, str(f.title) + ' is running'));
      const bits = [];
      if (f.kind === 'context-tool') bits.push('Not a remote-control program, but worth knowing about.');
      const ses = arr(res.sessions).filter((s) => s && s.findingId === f.id);
      bits.push(ses.length ? plural(ses.length, 'remote session was', 'remote sessions were') + ' recorded by it.' : 'This quick check cannot see whether a session is open at this moment.');
      box.appendChild(el('small', null, bits.join(' ')));
      if (f.kind !== 'context-tool') {
        const row = el('div', 'scm-row');
        const b = btn('Stop ' + str(f.title) + ' now', 'btn--sm btn--stop');
        offBtn(b, stopWhy);
        b.setAttribute('aria-describedby', 'scmQuickOff');
        row.appendChild(b);
        box.appendChild(row);
        box.appendChild(handBox('To stop it by hand:', byHandFor(f, 'stop-process'), null));
        box.appendChild(el('small', null, 'Stopping it removes nothing. Its logs stay where they are, so they can be copied as evidence later.'));
      }
      line.appendChild(box);
      list.appendChild(line);
    });
    if (!live.length) {
      const line = el('div', 'scm-status');
      line.appendChild(el('span', 'scm-pulse scm-pulse--ok')).setAttribute('aria-hidden', 'true');
      const box = el('div');
      box.appendChild(el('b', null, 'No remote-control program is running now'));
      box.appendChild(el('small', null, 'Something could still be installed and set to start later. The full check in step 3 looks for that.'));
      line.appendChild(box);
      list.appendChild(line);
    }
    if (res.online === true) {
      const line = el('div', 'scm-status');
      line.appendChild(el('span', 'scm-pulse scm-pulse--warn')).setAttribute('aria-hidden', 'true');
      const box = el('div');
      box.appendChild(el('b', null, 'This PC is online'));
      box.appendChild(el('small', null, 'On scam jobs, unplug the network before the USB stick goes in. The stick holds our Syncro key.'));
      box.appendChild(handBox('To disconnect it by hand:', byHandFor(null, 'disconnect-network'), null));
      line.appendChild(box);
      list.appendChild(line);
    } else if (res.online === false) {
      const line = el('div', 'scm-status');
      line.appendChild(el('span', 'scm-pulse scm-pulse--ok')).setAttribute('aria-hidden', 'true');
      const box = el('div');
      box.appendChild(el('b', null, 'This PC is not online'));
      box.appendChild(el('small', null, 'Keep it off the internet until the checks and fixes are done.'));
      line.appendChild(box);
      list.appendChild(line);
    }
    if (ours.length) {
      const line = el('div', 'scm-status');
      line.appendChild(el('span', 'scm-pulse scm-pulse--ok')).setAttribute('aria-hidden', 'true');
      const box = el('div');
      box.appendChild(el('b', null, ours.map((f) => str(f.title)).join(' and ') + (ours.length === 1 ? ' is running' : ' are running')));
      box.appendChild(el('small', null, 'Ours. Left alone.'));
      line.appendChild(box);
      list.appendChild(line);
    }
    $('scmLiveCard').classList.toggle('scm-card--live', live.length > 0 || res.online === true);
    const sumBits = [live.length ? plural(live.length, 'program to look at is', 'programs to look at are') + ' running' : 'No remote-control program is running'];
    if (res.online === true) sumBits.push('this PC is online');
    else if (res.online === false) sumBits.push('this PC is not online');
    $('scmQuickWho').textContent = 'Checked at ' + dateTime(new Date().toISOString()).split(', ')[1] + ': ' + sumBits.join(', ') + '. Only what is running now; nothing was changed.';
  }

  // ---------- step 2: set up ----------
  async function enterSetup() {
    setStep('set-up');
    applyMoneyDefaults();
    renderJobLock();
    const tasks = [];
    if (!st.meta) tasks.push(loadMeta());
    if (!st.caseTags) tasks.push(loadCaseTags()); else renderQs();
    if (!st.toolList) tasks.push(loadToolList());
    if (!st.profiles && !st.jobId) tasks.push(loadProfiles());
    if (!st.whenValue && !st.jobId) $('scmWhen').max = localInputValue(Date.now());
    updateStart();
    await Promise.all(tasks);
    updateStart();
    focusEl($('scmTypeSearch'));
  }

  function renderJobLock() {
    const locked = !!st.jobId;
    const banner = $('scmSetupJob');
    if (locked && st.job) {
      banner.textContent = 'This job was started ' + dateTime(st.job.createdUtc) + ' for the account "' + (str(st.job.profileName) || 'not named') + '", checking from ' + dateTime(st.job.sinceUtc) + '. The account and the date cannot be changed now.';
    }
    setHidden(banner, !locked);
    $('scmWhen').disabled = locked;
    $('scmWhenPills').querySelectorAll('button').forEach((b) => { b.disabled = locked; });
    $('scmProfiles').querySelectorAll('input').forEach((i) => { i.disabled = locked; });
    if (!locked && st.profiles) renderProfiles();
    if (locked) {
      const box = $('scmProfiles');
      clear(box);
      box.appendChild(el('p', 'scm-hint', 'Set when the job started: ' + (st.job && str(st.job.profileName) ? '"' + str(st.job.profileName) + '"' : 'an account with no name') + '.'));
    }
  }

  function applyMoneyDefaults() {
    const a = st.answers;
    if (st.money === 'no-money') {
      if (!a.paymentMethod.length) a.paymentMethod = ['none'];
      if (!a.lossBand) a.lossBand = 'none';
    } else if (st.money === 'card-only') {
      if (!a.paymentMethod.length) a.paymentMethod = ['card'];
    }
  }

  async function loadMeta() {
    const L = lib();
    if (!L) { showErr($('scmTypeErr'), { error: NOT_WIRED }); return; }
    const r = await call(L, 'meta');
    if (!r.ok || !r.data) { showErr($('scmTypeErr'), r, [{ label: 'Try again', fn: () => { hideErr($('scmTypeErr')); loadMeta(); } }]); return; }
    hideErr($('scmTypeErr'));
    st.meta = r.data;
    const groups = arr(r.data.groups);
    $('scmTypeHint').textContent = 'Start with how it began. ' + plural(Number(r.data.typeCount) || 0, 'type', 'types') + ' in ' + plural(groups.length, 'group', 'groups') + ', or search.';
    if (!st.groupId && groups.length) st.groupId = groupOfType(st.typeId) || groups[0].id;
    renderGroups();
    renderTypes();
  }

  function groupOfType(id) {
    if (!id || !st.meta) return '';
    const g = arr(st.meta.groups).find((x) => arr(x.types).some((t) => t && t.id === id));
    return g ? g.id : '';
  }
  function renderGroups() {
    const box = $('scmTypeGroups');
    clear(box);
    arr(st.meta && st.meta.groups).forEach((g) => {
      const b = el('button', 'scm-pill', GROUP_SHORT[g.id] || str(g.title));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(!st.searchHits && st.groupId === g.id));
      b.title = [str(g.title), str(g.ask)].filter(Boolean).join(': ');
      b.addEventListener('click', () => {
        st.groupId = g.id; st.searchHits = null; st.search = ''; $('scmTypeSearch').value = '';
        renderGroups(); renderTypes();
      });
      box.appendChild(b);
    });
  }

  function typeOption(t, groupTitle) {
    const lab = el('label', 'scm-opt');
    const inp = el('input');
    inp.type = 'radio'; inp.name = 'scmType'; inp.value = t.id;
    inp.checked = st.typeId === t.id;
    const txt = el('div');
    txt.appendChild(document.createTextNode(str(t.title)));
    if (groupTitle) txt.appendChild(el('small', null, groupTitle));
    if (t.summary) { const s = el('small', 'scm-opt-sum', str(t.summary)); s.hidden = !inp.checked; txt.appendChild(s); }
    inp.addEventListener('change', () => { if (inp.checked) chooseType(t.id, str(t.title)); });
    lab.append(inp, txt);
    return lab;
  }

  function renderTypes() {
    const box = $('scmTypeList');
    clear(box);
    const groups = arr(st.meta && st.meta.groups);
    const titleOfGroup = (id) => { const g = groups.find((x) => x.id === id); return g ? str(g.title) : ''; };
    if (st.searchHits) {
      if (!st.searchHits.length) box.appendChild(el('div', 'scm-opt', 'Nothing matches "' + st.search + '". Try another word, pick a group, or choose Not on the list.'));
      st.searchHits.forEach((t) => box.appendChild(typeOption(t, titleOfGroup(t.group))));
    } else {
      const g = groups.find((x) => x.id === st.groupId);
      arr(g && g.types).forEach((t) => box.appendChild(typeOption(t, '')));
    }
    // Not on the list, always last.
    const lab = el('label', 'scm-opt');
    const inp = el('input');
    inp.type = 'radio'; inp.name = 'scmType'; inp.value = 'not-on-list';
    inp.checked = st.typeId === 'not-on-list';
    const txt = el('div');
    txt.appendChild(document.createTextNode('Not on the list'));
    txt.appendChild(el('small', null, 'Describe it in a line. It is saved as a new type to add to the library.'));
    inp.addEventListener('change', () => { if (inp.checked) chooseType('not-on-list', 'Not on the list'); });
    lab.append(inp, txt);
    box.appendChild(lab);
  }

  async function chooseType(id, title) {
    st.typeId = id; st.typeTitle = title;
    $('scmTypeList').querySelectorAll('.scm-opt').forEach((o) => {
      const i = o.querySelector('input'); const s = o.querySelector('.scm-opt-sum');
      if (s) s.hidden = !(i && i.checked);
    });
    const other = id === 'not-on-list';
    setHidden($('scmOtherWrap'), !other);
    const how = $('scmTypeHow');
    clear(how); how.hidden = true;
    updateStart();
    if (other) { focusEl($('scmOtherText')); return; }
    const r = await call(lib(), 'type', id);
    if (st.typeId !== id) return;
    if (!r.ok || !r.data) return;   // the hint is optional: no error for it
    const tr = r.data.pc_traces;
    const text = tr && typeof tr === 'object' ? str(tr.text) : str(tr);
    if (text) {
      const line = el('span');
      line.appendChild(el('b', null, 'Usually leaves on a PC: '));
      line.appendChild(document.createTextNode(text));
      how.appendChild(line);
      how.hidden = false;
    }
  }

  let searchT = 0;
  function onSearch() {
    clearTimeout(searchT);
    const text = $('scmTypeSearch').value.trim();
    searchT = setTimeout(async () => {
      st.search = text;
      if (!text) { st.searchHits = null; renderGroups(); renderTypes(); return; }
      const r = await call(lib(), 'search', text);
      if (st.search !== text) return;
      if (!r.ok) { showErr($('scmTypeErr'), r); return; }
      hideErr($('scmTypeErr'));
      st.searchHits = arr(r.data).filter((t) => t && typeof t.id === 'string');
      renderGroups(); renderTypes();
    }, 200);
  }

  async function loadCaseTags() {
    const L = lib();
    const r = L ? await call(L, 'caseTags') : { ok: false, error: NOT_WIRED };
    if (r.ok && r.data) {
      st.caseTags = r.data.case_tags && typeof r.data.case_tags === 'object' ? r.data.case_tags : r.data;
      hideErr($('scmQsErr'));
    } else {
      showErr($('scmQsErr'), r, [{ label: 'Try again', fn: () => { hideErr($('scmQsErr')); loadCaseTags(); } }]);
    }
    renderQs();
  }

  // One question: pills from a list. many: tick any number; else one (pressing it again clears it).
  function pillQuestion(label, values, get, set, many) {
    const q = el('div', 'scm-q');
    const cap = el('span', null, label);
    const capId = 'scmQ' + Math.random().toString(36).slice(2, 8);
    cap.id = capId;
    q.appendChild(cap);
    const row = el('div', 'scm-row');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-labelledby', capId);
    const paint = () => row.querySelectorAll('button').forEach((b) => {
      const cur = get();
      b.setAttribute('aria-pressed', String(many ? cur.includes(b.dataset.v) : cur === b.dataset.v));
    });
    values.forEach(([id, text]) => {
      const b = el('button', 'scm-pill', text);
      b.type = 'button'; b.dataset.v = id;
      b.addEventListener('click', () => {
        if (many) {
          let cur = get().slice();
          if (cur.includes(id)) cur = cur.filter((x) => x !== id);
          else { cur.push(id); if (id === 'none') cur = ['none']; else cur = cur.filter((x) => x !== 'none'); }
          set(cur);
        } else set(get() === id ? '' : id);
        paint();
      });
      row.appendChild(b);
    });
    paint();
    q.appendChild(row);
    return q;
  }

  // A question with the sample's short first answers and the rest under "Other…".
  // Only ids the library has are shown; an answer already picked from the rest
  // keeps the rest open so it can be seen.
  function shortQuestion(label, all, first, moreKey, get, set, many) {
    const have = new Map(all);
    const firstIds = first.filter(([id]) => have.has(id)).map(([id]) => id);
    const top = first.filter(([id]) => have.has(id)).map(([id, text]) => [id, text]);
    const rest = all.filter(([id]) => !firstIds.includes(id));
    const cur = get();
    const picked = many ? cur : (cur ? [cur] : []);
    if (picked.some((id) => !firstIds.includes(id))) st[moreKey] = true;
    const q = pillQuestion(label, st[moreKey] ? top.concat(rest) : top, get, set, many);
    if (rest.length) {
      const row = q.querySelector('.scm-row');
      const b = el('button', 'scm-pill scm-pill--more', st[moreKey] ? 'Fewer' : 'Other…');
      b.type = 'button';
      b.setAttribute('aria-expanded', String(!!st[moreKey]));
      b.addEventListener('click', () => {
        st[moreKey] = !st[moreKey];
        renderQs();
        const again = $('scmQs').querySelectorAll('.scm-pill--more');
        again.forEach((x) => { if (x.dataset.k === moreKey) focusEl(x); });
      });
      b.dataset.k = moreKey;
      row.appendChild(b);
    }
    return q;
  }

  function tagValues(key) {
    const t = st.caseTags && st.caseTags[key];
    return arr(t && t.values).filter((v) => v && typeof v.id === 'string').map((v) => [v.id, str(v.label)]);
  }

  function renderQs() {
    const box = $('scmQs');
    clear(box);
    const a = st.answers;
    const who = tagValues('pretended_to_be');
    if (who.length) {
      const setWho = (v) => {
        a.pretendedToBe = v;
        setHidden($('scmOtherNameWrap'), v !== 'other');
        if (v !== 'other') { a.pretendedName = ''; $('scmOtherName').value = ''; }
      };
      box.appendChild(shortQuestion('Who did they say they were?', who, WHO_FIRST, 'whoMore', () => a.pretendedToBe, setWho, false));
    }
    box.appendChild(pillQuestion('Did anyone connect to this computer, or did you install anything they asked for?', CONNECTED, () => a.connected, (v) => { a.connected = v; }, false));
    const pay = tagValues('payment_method');
    if (pay.length) box.appendChild(shortQuestion('How did they ask to be paid? Tick all that apply.', pay, PAY_FIRST, 'payMore', () => a.paymentMethod, (v) => { a.paymentMethod = v; }, true));
    const loss = tagValues('loss_band').filter(([id]) => id !== 'not-said').map(([id, text]) => [id, LOSS_SHORT[id] || text]);
    if (loss.length) box.appendChild(pillQuestion('About how much was lost?', loss, () => a.lossBand, (v) => { a.lossBand = v; }, false));
    box.appendChild(pillQuestion('Did they see or get any of these? Tick all that apply.', SEEN, () => a.seen, (v) => { a.seen = v; }, true));
    setHidden($('scmOtherNameWrap'), a.pretendedToBe !== 'other');
    $('scmPhone').checked = a.phoneInvolved;
    $('scmWork').checked = a.workUse;
  }

  async function loadToolList() {
    const r = await call(api(), 'toolList');
    if (!r.ok || !r.data) { showErr($('scmToolErr'), r, [{ label: 'Try again', fn: () => { hideErr($('scmToolErr')); loadToolList(); } }]); return; }
    hideErr($('scmToolErr'));
    st.toolList = r.data;
    renderToolList();
  }

  function renderToolList() {
    const t = st.toolList;
    const line = $('scmToolLine');
    clear(line);
    if (!t) return;
    const names = arr(t.names).filter((n) => typeof n === 'string');
    const rc = Number(t.remoteControl) || 0;
    line.appendChild(el('b', null, plural(rc, 'remote-control program', 'remote-control programs')));
    let tail = ' ' + (rc === 1 ? 'is' : 'are') + ' on the list';
    if (t.dated) tail += ', dated ' + dayOnly(str(t.dated));
    if (Number(t.context) > 0) tail += ', plus ' + Number(t.context) + ' related tools such as tunnels and file-sync programs';
    tail += names.length ? '. Here are ' + names.length + ' of them:' : '.';
    line.appendChild(document.createTextNode(tail));
    const chips = $('scmToolChips');
    clear(chips);
    const hit = st.toolName.toLowerCase();
    names.forEach((n) => chips.appendChild(el('span', hit && n.toLowerCase() === hit ? 'scm-hit' : null, n)));
    const all = arr(t.allNames).filter((n) => typeof n === 'string');
    const more = Math.max(0, rc - names.length);
    if (more > 0 && all.length) {
      const b = el('button', 'scm-more', (st.showAll.tools ? 'Hide the list' : more + ' more · Show the list'));
      b.type = 'button';
      b.setAttribute('aria-expanded', String(!!st.showAll.tools));
      b.setAttribute('aria-controls', 'scmToolAll');
      b.addEventListener('click', () => { st.showAll.tools = !st.showAll.tools; renderToolList(); if (st.showAll.tools) focusEl($('scmToolAll')); });
      chips.appendChild(b);
    }
    const box = $('scmToolAll');
    clear(box);
    if (st.showAll.tools) all.forEach((n) => box.appendChild(el('span', hit && n.toLowerCase() === hit ? 'scm-hit' : null, n)));
    setHidden(box, !st.showAll.tools);
  }

  let toolT = 0;
  function onToolText() {
    clearTimeout(toolT);
    const text = $('scmToolText').value.trim();
    st.toolText = text;
    if (st.toolName && st.toolName !== text) st.toolName = '';
    showChosenTool();
    const box = $('scmToolSuggest');
    if (!text) { clear(box); box.hidden = true; renderToolList(); return; }
    toolT = setTimeout(async () => {
      const r = await call(api(), 'matchTool', text);
      if (st.toolText !== text) return;
      clear(box);
      if (!r.ok) { showErr($('scmToolErr'), r); box.hidden = true; return; }
      hideErr($('scmToolErr'));
      const ms = arr(r.data && r.data.matches).slice(0, 6);
      ms.forEach((m) => {
        const b = el('button');
        b.type = 'button';
        b.setAttribute('aria-pressed', String(st.toolName === str(m.name)));
        b.appendChild(el('span', null, str(m.name)));
        b.appendChild(el('small', null, [str(m.publisher), kindWords(str(m.kind))].filter(Boolean).join(' · ')));
        b.addEventListener('click', () => chooseTool(str(m.name)));
        box.appendChild(b);
      });
      const typed = el('button');
      typed.type = 'button';
      typed.setAttribute('aria-pressed', String(st.toolName === text));
      typed.appendChild(el('span', null, (ms.length ? 'Not one of these: use "' : 'Use "') + text + '" as typed'));
      typed.appendChild(el('small', null, 'checked by name'));
      typed.addEventListener('click', () => chooseTool(text));
      box.appendChild(typed);
      box.hidden = false;
    }, 250);
  }
  function kindWords(k) {
    if (!k) return '';
    if (k === 'remote-desktop') return 'remote control';
    if (k === 'malware-rat') return 'remote-access trojan';
    return k.replace(/-/g, ' ');
  }
  function chooseTool(name) {
    st.toolName = name;
    $('scmToolSuggest').querySelectorAll('button').forEach((b) => { const s = b.querySelector('span'); b.setAttribute('aria-pressed', String(!!s && (s.textContent === name || s.textContent.indexOf('"' + name + '"') !== -1))); });
    showChosenTool();
    renderToolList();
  }
  function showChosenTool() {
    $('scmToolChosen').textContent = st.toolName ? 'Looked for by name as well: ' + st.toolName + '.' : (st.toolText ? 'Pick one of the matches, or the line to use it as typed.' : '');
  }

  async function loadProfiles() {
    if (st.psMissing) { showErr($('scmProfErr'), { error: NO_PS }); return; }
    setHidden($('scmProfStatus'), false);
    hideErr($('scmProfErr'));
    const r = await call(api(), 'profiles');
    setHidden($('scmProfStatus'), true);
    if (!r.ok || !r.data) { showErr($('scmProfErr'), r, st.psMissing ? [] : [{ label: 'Try again', fn: loadProfiles }]); updateStart(); return; }
    st.profiles = arr(r.data.profiles).filter((p) => p && typeof p.key === 'string');
    if (!st.profileKey) { const likely = st.profiles.find((p) => p.likely === true) || st.profiles[0]; if (likely) st.profileKey = likely.key; }
    renderProfiles();
    updateStart();
  }
  function renderProfiles() {
    const box = $('scmProfiles');
    clear(box);
    if (!st.profiles || !st.profiles.length) {
      if (st.profiles) box.appendChild(el('p', 'scm-hint', 'No customer accounts were found on this PC. Sign in to the customer\'s account once, then try again.'));
      return;
    }
    st.profiles.forEach((p) => {
      const lab = el('label', 'scm-tick');
      const inp = el('input');
      inp.type = 'radio'; inp.name = 'scmProf'; inp.value = p.key;
      inp.checked = st.profileKey === p.key;
      inp.disabled = !!st.jobId;
      inp.addEventListener('change', () => { if (inp.checked) { st.profileKey = p.key; updateStart(); } });
      const txt = el('span', null, str(p.name) || 'An account with no name');
      const bits = [];
      if (p.lastUseUtc) bits.push('last used ' + dateTime(p.lastUseUtc));
      if (p.likely === true) bits.push('most likely the one');
      if (bits.length) txt.appendChild(el('small', null, bits.join(', ')));
      lab.append(inp, txt);
      box.appendChild(lab);
    });
  }

  function pickWhen(kind) {
    const now = Date.now();
    let t = now;
    if (kind === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); t = d.getTime(); }
    else if (kind === '2w') t = now - 14 * DAY_MS;
    else if (kind === 'month') t = now - 31 * DAY_MS;
    else if (kind === 'unsure') t = now - 30 * DAY_MS;
    st.whenPick = kind;
    st.whenValue = localInputValue(t);
    $('scmWhen').value = st.whenValue;
    paintWhen();
    updateStart();
  }
  function paintWhen() { $('scmWhenPills').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.when === st.whenPick))); }

  // The time the customer gave, less a day, as ISO UTC; '' when not set or in the future.
  function sinceUtc() {
    const v = st.whenValue;
    if (!v) return '';
    const t = new Date(v).getTime();
    if (!Number.isFinite(t) || t > Date.now() + 5 * 60000) return '';
    return new Date(t - DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function startProblems() {
    const out = [];
    if (!api()) return [NOT_WIRED];
    if (st.psMissing) return ['Needs Windows PowerShell, which this computer does not have.'];
    if (!st.typeId) out.push('choose the kind of scam');
    else if (st.typeId === 'not-on-list' && !st.otherText.trim()) out.push('describe the scam in a line');
    if (!st.jobId) {
      if (!st.whenValue) out.push('give the date and time');
      else if (!sinceUtc()) out.push('give a date and time that is not in the future');
      if (!st.profileKey) out.push('choose the Windows account');
    }
    return out;
  }
  function updateStart() {
    const b = $('scmStart');
    const why = $('scmStartWhy');
    const p = st.busy === 'scan' ? ['The checks are running.'] : startProblems();
    b.textContent = st.jobId && st.view && st.view.results ? 'Save and back to the results' : 'Start checks';
    if (p.length) {
      offBtn(b, '');
      why.textContent = p.length === 1 && /[.]$/.test(p[0]) ? ' ' + p[0] : ' To start: ' + p.join(', ') + '.';
    } else {
      b.disabled = false; b.removeAttribute('aria-disabled'); b.title = '';
      why.textContent = '';
    }
  }

  async function startChecks() {
    if (st.busy || startProblems().length) return;
    hideErr($('scmStartErr'));
    if (!st.jobId) {
      if (st.typeId === 'not-on-list' && st.otherText.trim() && lib()) {
        const s = await call(lib(), 'addSuggestion', st.otherText.trim());
        if (!s.ok) toast('The suggestion for the library could not be saved. The checks go ahead anyway.', true);
      }
      const t = window.activeTicket && typeof window.activeTicket.get === 'function' ? window.activeTicket.get() : null;
      const ticket = t && /^\d{1,10}$/.test(String(t.number || '')) ? String(t.number) : '';
      startBusy('scan', 'Scam recovery: starting the job');
      updateStart();
      const r = await call(api(), 'createJob', { profileKey: st.profileKey, sinceUtc: sinceUtc(), ticketNumber: ticket });
      endBusy('scan');
      updateStart();
      if (!r.ok || !r.data || !r.data.job) {
        const extra = r.code === 'job-already-open' ? [{ label: 'Show the open job', primary: true, fn: () => checkResume(true) }] : [{ label: 'Try again', fn: startChecks }];
        showErr($('scmStartErr'), r, extra);
        return;
      }
      st.job = r.data.job; st.jobId = r.data.job.jobId;
    }
    await saveAnswers();
    if (st.view && st.view.results) { setStep('results'); renderResults(); toast('The answers were saved with the job.'); return; }
    runScan('full');
  }

  // The set-up answers go with the job on the USB stick, so they come back when
  // the job is carried on. Not saving them only loses the answers, never the job.
  async function saveAnswers() {
    if (!st.jobId || !api() || typeof api().saveAnswers !== 'function') return;
    const r = await call(api(), 'saveAnswers', { jobId: st.jobId, typeId: typeOut(), answers: answersOut(), connectHow: st.connectHow || '' });
    if (!r.ok) toast('The answers could not be saved on the USB stick: ' + str(r.error), true);
  }
  // The answers saved with a job, put back on the set-up screen.
  function applySetup(su) {
    if (!su || typeof su !== 'object') return;
    const a = su.answers && typeof su.answers === 'object' ? su.answers : {};
    st.answers = {
      pretendedToBe: str(a.pretendedToBe), pretendedName: str(a.pretendedName), connected: str(a.connected),
      paymentMethod: Array.isArray(a.paymentMethod) ? a.paymentMethod.filter((x) => typeof x === 'string') : (a.paymentMethod ? [str(a.paymentMethod)] : []),
      lossBand: str(a.lossBand), seen: arr(a.seen).filter((x) => typeof x === 'string'),
      phoneInvolved: a.phoneInvolved === true, workUse: a.workUse === true,
    };
    if (typeof su.typeId === 'string' && su.typeId) { st.typeId = su.typeId; st.typeTitle = ''; st.groupId = groupOfType(su.typeId) || st.groupId; }
    st.connectHow = typeof su.connectHow === 'string' ? su.connectHow : '';
    $('scmOtherName').value = st.answers.pretendedName;
    $('scmHowPills').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.how === st.connectHow)));
    if (st.meta) { renderGroups(); renderTypes(); }
    if (st.caseTags) renderQs();
  }

  // ---------- step 3 / 5: checking ----------
  function resetProgress() {
    st.progress = { collector: '', n: 0, total: 0 };
    const ol = $('scmCheckList');
    clear(ol);
    COLLECTORS.forEach(([id, label]) => { const li = el('li', null, label); li.dataset.c = id; ol.appendChild(li); });
    $('scmProg').max = 100; $('scmProg').value = 0;
    $('scmCheckText').textContent = 'Starting the checks…';
    $('scmCheckCount').textContent = '';
  }
  function onProgress(p) {
    if (!p || typeof p !== 'object' || st.busy !== 'scan') return;
    const idx = COLLECTORS.findIndex((c) => c[0] === p.collector);
    if (idx < 0) return;
    const n = Number(p.n) || 0; const total = Number(p.total) || 0;
    st.progress = { collector: p.collector, n, total };
    const label = COLLECTORS[idx][1];
    // The live region is told only when a new group of checks starts; the count sits
    // beside it, hidden from screen readers, so a scan is not read out step by step (review N7).
    const live = 'Checking: ' + label;
    if ($('scmCheckText').textContent !== live) $('scmCheckText').textContent = live;
    $('scmCheckCount').textContent = total > 0 ? '(' + Math.min(n, total) + ' of ' + total + ')' : '';
    const part = total > 0 ? Math.min(1, Math.max(0, (n - 1) / total)) : 0;
    $('scmProg').value = Math.round(((idx + part) / COLLECTORS.length) * 100);
    $('scmCheckList').querySelectorAll('li').forEach((li, i) => { li.classList.toggle('done', i < idx); li.classList.toggle('scm-now', i === idx); });
    try { if (window.TMActivity) window.TMActivity.update('scam-scan', label); } catch { /* ignore */ }
  }

  async function runScan(kind) {
    if (st.busy || !st.jobId) return;
    st.lastScanKind = kind;
    hideErr($('scmCheckErr'));
    resetProgress();
    $('scmCheckHead').textContent = kind === 'again' ? 'Checking again' : 'Checking this PC';
    setStep('checking');
    focusEl($('scmCheckHead'));
    startBusy('scan', kind === 'again' ? 'Scam recovery: checking again' : 'Scam recovery: checking this PC');
    const args = { jobId: st.jobId, toolName: st.toolName || st.toolText || '' };
    if (st.answers.workUse) args.workPc = true;
    const r = await call(api(), kind === 'again' ? 'checkAgain' : 'fullScan', args);
    endBusy('scan');
    updateStart();
    if (!r.ok || !r.data) {
      $('scmCheckText').textContent = 'The checks stopped.';
      $('scmCheckCount').textContent = '';
      const back = st.view ? { label: 'Back to the results', fn: () => { setStep('results'); renderResults(); } } : { label: 'Back to set up', fn: () => enterSetup() };
      showErr($('scmCheckErr'), r, [st.psMissing ? null : { label: 'Try again', primary: true, fn: () => runScan(kind) }, back]);
      return;
    }
    $('scmProg').value = 100;
    st.view = r.data;
    if (r.data.job) { st.job = r.data.job; st.jobId = str(r.data.job.jobId) || st.jobId; }
    if (r.data.movedToNewJob) {
      toast(str(r.data.movedToNewJob.why) || 'A new job was started for what this check found.');
      saveAnswers();
    }
    if (kind === 'again') st.againDone = true;
    st.actions = {}; st.panels = null; st.pdfMade = false;
    setStep('results');
    renderResults();
    loadActions();
    loadPanels();
    focusEl($('scmResInfo'));
  }

  // ---------- step 4: results ----------
  const ownerKey = (f) => (f.owner && typeof f.owner === 'object' ? str(f.owner.owner) : str(f.owner));
  function groupOf(f) {
    const g = str(f.screenGroup) || str(f.group);
    if (GROUP_ORDER.includes(g)) return g;
    if (f.kind === 'new-program') return 'new-programs';
    return 'remote-tools';
  }
  function groupLabel(id) {
    const cg = st.status && st.status.checkGroups && typeof st.status.checkGroups === 'object' ? st.status.checkGroups : {};
    const base = str(cg[id]) || GROUP_FALLBACK[id] || id;
    if (id === 'new-programs' && st.job && st.job.sinceUtc) return 'New programs since ' + shortDay(st.job.sinceUtc);
    return base;
  }
  function statusClass(s) {
    return { 'needs-decision': 'bad', fixed: 'done', left: 'left', clear: 'ok', 'could-not-check': 'na' }[s] || 'na';
  }

  function renderResults() {
    const v = st.view || {};
    const res = v.results || {};
    const job = v.job || st.job || {};
    const info = $('scmResInfo');
    info.tabIndex = -1;
    info.textContent = 'Checked from ' + (dateTime(job.sinceUtc) || 'the chosen date') + ' (one day before the time given) for the account "' + (str(job.profileName) || 'not named') + '".' + (v.scanFinishedUtc ? ' Last check finished ' + dateTime(v.scanFinishedUtc) + '.' : '') + (job.state === 'clean' ? ' This job is marked clean.' : '');
    $('scmResHeadline').textContent = res.summary && res.summary.text ? str(res.summary.text) : '';
    // Tiles
    const sum = $('scmSum');
    clear(sum);
    const counts = res.counts && typeof res.counts === 'object' ? res.counts : {};
    TILES.forEach(([k, label, tone]) => {
      const n = Number(counts[k]) || 0;
      const t = el('div', 'scm-sum' + (tone ? ' scm-sum--' + tone : ''));
      t.appendChild(el('b', null, String(n)));
      t.appendChild(el('span', null, label));
      sum.appendChild(t);
    });
    renderGroupsList(res);
    renderReinstall(res.reinstall);
    renderPanels();
    renderFoot();
  }

  function renderGroupsList(res) {
    const host = $('scmGroups');
    // Keep the keyboard where it was: the same row's same button, or the row.
    const ae = document.activeElement;
    const keep = ae && host.contains(ae) ? (() => {
      const row = ae.closest('[data-fid],[data-fold]');
      return row ? { fid: row.dataset.fid || '', fold: row.dataset.fold || '', text: ae.textContent, tag: ae.tagName } : null;
    })() : null;
    renderGroupsListInner(res, host);
    if (keep) {
      const row = keep.fid ? host.querySelector('[data-fid="' + CSS.escape(keep.fid) + '"]') : host.querySelector('[data-fold="' + CSS.escape(keep.fold) + '"]');
      const same = row ? Array.from(row.querySelectorAll(keep.tag)).find((x) => x.textContent === keep.text && !x.disabled) : null;
      if (same) focusEl(same);
      else if (row) { row.tabIndex = -1; focusEl(row); }
    }
  }
  function renderGroupsListInner(res, host) {
    clear(host);
    const fs = arr(res.findings);
    const by = {};
    fs.forEach((f) => { if (f && typeof f.id === 'string') (by[groupOf(f)] = by[groupOf(f)] || []).push(f); });
    GROUP_ORDER.forEach((gid) => {
      const list = by[gid];
      if (!list || !list.length) return;
      const sec = el('section', 'scm-group');
      const head = el('header');
      const h = el('h3', null, groupLabel(gid));
      h.id = 'scmG-' + gid;
      sec.setAttribute('aria-labelledby', h.id);
      head.appendChild(h);
      if (gid === 'remote-tools') {
        const onPc = list.filter((f) => f.kind === 'remote-tool' && f.present !== false).length;
        const rc = st.toolList ? Number(st.toolList.remoteControl) || 0 : 0;
        head.appendChild(el('span', 'scm-n', (rc ? rc + ' on the list · ' : '') + onPc + ' on this PC'));
      } else if (gid === 'new-programs' && res.newPrograms) {
        const np = res.newPrograms;
        const hidden = np.hidden && Number(np.hidden.total) || 0;
        head.appendChild(el('span', 'scm-n', 'Not from a list · ' + plural(Number(np.listed) || 0, 'shown', 'shown') + (hidden ? ', ' + hidden + ' hidden as known' : '')));
      }
      sec.appendChild(head);
      // New programs past the first few are folded under "n others"; checks that found nothing under one line.
      const folded = (f) => f.kind === 'new-program' && f.collapsed === true && f.status !== 'clear';
      const open = list.filter((f) => (f.status !== 'clear' || (f.status === 'clear' && f.outcome === 'ours')) && !folded(f));
      const collapsedProgs = list.filter(folded);
      const isOurs = (f) => f.status === 'clear' && f.outcome === 'ours';
      const clearRows = list.filter((f) => f.status === 'clear' && !isOurs(f));
      const body = el('div');
      open.forEach((f) => body.appendChild(findingRow(f)));
      if (collapsedProgs.length) {
        const need = collapsedProgs.filter((f) => f.status === 'needs-decision').length;
        addToggle(body, gid + ':prog', collapsedProgs, plural(collapsedProgs.length, 'other', 'others') + (need ? ' (' + need + ' need a decision)' : ''), need);
      }
      if (clearRows.length) addToggle(body, gid + ':clear', clearRows, plural(clearRows.length, 'check', 'checks') + ' found nothing', 0);
      sec.appendChild(body);
      host.appendChild(sec);
    });
    if (!host.firstChild) host.appendChild(el('p', 'scm-hint', 'No findings to show.'));
  }

  function addToggle(body, key, rows, label, need) {
    const open = !!st.showAll[key];
    const item = el('div', 'scm-item ' + (need ? 'scm-item--bad scm-fold' : 'scm-item--ok'));
    item.dataset.fold = key;
    item.appendChild(el('span', 'scm-sev')).setAttribute('aria-hidden', 'true');
    const what = el('div', 'scm-what');
    const b = el('b', null, label + ' ');
    const t = el('button', 'scm-toggle', open ? 'Hide' : 'Show all');
    t.type = 'button';
    t.setAttribute('aria-expanded', String(open));
    t.addEventListener('click', () => { st.showAll[key] = !open; renderResults(); });
    b.appendChild(t);
    what.appendChild(b);
    if (!open) what.appendChild(el('span', null, rows.slice(0, 4).map((f) => str(f.title)).filter(Boolean).join(', ') + (rows.length > 4 ? '…' : '')));
    item.appendChild(what);
    const acts = el('div', 'scm-acts');
    acts.appendChild(need ? el('span', 'scm-tag scm-tag--bad', 'Needs a decision') : el('span', 'scm-tag scm-tag--ok', key.endsWith(':clear') ? 'Clear' : 'No decision needed'));
    item.appendChild(acts);
    body.appendChild(item);
    if (open) rows.forEach((f) => body.appendChild(findingRow(f)));
  }

  function whenText(f) {
    const fsn = f.firstSeen && typeof f.firstSeen === 'object' ? f.firstSeen : (f.when && typeof f.when === 'object' ? f.when : null);
    if (!fsn || !fsn.utc) return '';
    const word = f.kind === 'new-program' || f.kind === 'remote-tool' || f.kind === 'context-tool' ? 'first seen ' : 'changed ';
    return word + dateTime(fsn.utc);
  }
  function sureText(f) {
    if (f.kind === 'remote-tool' || f.kind === 'context-tool') {
      const lv = f.identity && typeof f.identity === 'object' ? str(f.identity.level) : str(f.identity);
      let s = IDENTITY_WORDS[lv] || '';
      if (f.identity && f.identity.disguised) s += (s ? '. ' : '') + 'It looks disguised as something else.';
      return s ? 'How sure: ' + s + '.' : '';
    }
    if (f.kind === 'new-program') {
      const sig = f.signature && typeof f.signature === 'object' ? f.signature : null;
      if (!sig) return '';
      if (sig.status === 'Valid' && sig.signer) return 'Signed by ' + str(sig.signer) + '. Not on any list, so what it is has not been confirmed.';
      return 'Not signed, or the signature is not valid. Not on any list.';
    }
    if (f.when && typeof f.when === 'object' && f.when.timing) {
      const tm = f.when.timing;
      if (tm === 'inside' || tm === 'after') return 'Changed since the chosen date.';
      if (tm === 'possibly-inside') return 'Changed on or after the chosen date, or set earlier: Windows only shows when it last changed.';
      if (tm === 'before') return 'This was already so before the chosen date.';
      return '';
    }
    return '';
  }

  function findingRow(f) {
    const status = str(f.status);
    const item = el('div', 'scm-item scm-item--' + statusClass(status));
    item.dataset.fid = f.id;
    item.appendChild(el('span', 'scm-sev')).setAttribute('aria-hidden', 'true');
    const what = el('div', 'scm-what');
    const b = el('b');
    b.appendChild(document.createTextNode(str(f.title) || 'A finding with no name'));
    const wt = whenText(f);
    if (wt) b.appendChild(document.createTextNode(', ' + wt));
    if (f.kind === 'remote-tool' || f.kind === 'context-tool') {
      const ow = OWNER_WORDS[ownerKey(f)] || OWNER_WORDS['not-recognised'];
      b.appendChild(el('span', 'scm-owner ' + ow[1], ow[0]));
    }
    what.appendChild(b);
    const why = arr(f.why).filter((w) => typeof w === 'string' && w);
    if (why.length) what.appendChild(el('span', 'scm-why', why.join(' ')));
    if (status === 'could-not-check' && f.reason && !why.length) what.appendChild(el('span', 'scm-why', str(f.reason)));
    const sure = sureText(f);
    if (sure) what.appendChild(el('span', null, sure));
    if (f.path && f.kind === 'new-program') what.appendChild(el('span', 'scm-path', str(f.path)));
    const ev = arr(f.evidence).filter((e) => e && (e.what || e.path));
    if (ev.length) {
      const d = el('details');
      d.appendChild(el('summary', null, 'What was found (' + ev.length + ')'));
      const ul = el('ul');
      ev.slice(0, 40).forEach((e) => {
        const li = el('li');
        if (e.what) li.appendChild(document.createTextNode(str(e.what)));
        if (e.path) { if (e.what) li.appendChild(document.createTextNode(': ')); li.appendChild(el('span', 'scm-path', str(e.path))); }
        ul.appendChild(li);
      });
      if (ev.length > 40) ul.appendChild(el('li', null, (ev.length - 40) + ' more in the report data.'));
      d.appendChild(ul);
      what.appendChild(d);
    }
    const acts = el('div', 'scm-acts');
    const hands = el('div', 'scm-hands');
    const err = el('p', 'scm-item-err');
    err.setAttribute('role', 'alert');
    if (status === 'needs-decision') decisionActions(f, hands, acts, err);
    else if (status === 'fixed') {
      acts.appendChild(el('span', 'scm-tag scm-tag--done', 'Fixed'));
      arr(f.putBack).forEach((p) => {
        const pb = btn(str(p.label) || 'Put back', 'btn--sm btn--ghost', () => putBack(p, err));
        if (fixesOff()) offBtn(pb, fixesOffMsg());
        acts.appendChild(pb);
      });
      if (arr(f.putBack).length && fixesOff()) hands.appendChild(handBox('To put it back by hand:', byHandFor(f, 'put-back'), fixesOffMsg()));
    } else if (status === 'left') {
      acts.appendChild(el('span', 'scm-tag scm-tag--warn', 'Left as it is'));
      if (f.leftReason) what.appendChild(el('span', null, 'Reason given (goes in the report): ' + str(f.leftReason)));
      if (f.outcome === 'left' && st.job && st.job.state !== 'closed') acts.appendChild(btn('Change', 'btn--sm btn--ghost', () => undoLeave(f, err)));
    } else if (status === 'clear' && f.outcome === 'ours') acts.appendChild(el('span', 'scm-tag scm-tag--ok', 'No action'));
    else if (status === 'clear') acts.appendChild(el('span', 'scm-tag scm-tag--ok', 'Clear'));
    else if (status === 'could-not-check') acts.appendChild(el('span', 'scm-tag scm-tag--na', 'Could not check'));
    acts.appendChild(err);
    item.appendChild(what);
    item.appendChild(acts);
    if (hands.firstChild) { item.appendChild(hands); item.classList.add('scm-item--hands'); }
    return item;
  }

  function decisionActions(f, what, acts, err) {
    const la = st.actions[f.id];
    const off = fixesOff();
    const fixes = la && Array.isArray(la.fixes) ? la.fixes : arr(f.actionIds).map((id) => ({ actionId: id, label: ACTION_LABELS[id] || 'Fix', available: null, byHand: null }));
    const hands = [];
    fixes.forEach((x) => {
      const label = str(x.label) || ACTION_LABELS[x.actionId] || 'Fix';
      const b = btn(label, 'btn--sm btn--primary', () => runFix(f, x.actionId, err));
      const reason = off ? fixesOffMsg() : (x.available === false ? (str(x.why) || 'This fix is not available for this row now.') : '');
      if (reason) offBtn(b, reason);
      acts.appendChild(b);
      if (reason) hands.push({ actionId: x.actionId, label, lookFor: arr(x.lookFor).filter((v) => typeof v === 'string'), steps: Array.isArray(x.byHand) && x.byHand.length ? x.byHand : byHandFor(f, x.actionId), reason });
    });
    const withheld = la && Array.isArray(la.withheld) ? la.withheld : arr(f.offersWithheld);
    if (hands.length || withheld.length) {
      // One "Do it by hand" per row, the reason said once.
      const d = el('details', 'scm-handwrap');
      d.dataset.k = f.id;
      if (st.showAll['hand:' + f.id]) d.open = true;
      d.addEventListener('toggle', () => { st.showAll['hand:' + f.id] = d.open; });
      d.appendChild(el('summary', null, 'Do it by hand'));
      const reasons = Array.from(new Set(hands.map((h) => h.reason)));
      if (reasons.length === 1) d.appendChild(el('p', 'scm-off', reasons[0]));
      hands.forEach((h) => {
        const hb = handBox(HAND_LABELS[h.actionId] || h.label, h.steps, reasons.length === 1 ? null : h.reason);
        lookForBox(hb, h.lookFor);
        d.appendChild(hb);
      });
      if (withheld.length) {
        d.appendChild(el('p', 'scm-why', 'This one has more than one copy, so it is done by hand:'));
        withheld.forEach((w) => { if (w && w.actionId) d.appendChild(handBox((HAND_LABELS[w.actionId] || ACTION_LABELS[w.actionId] || 'Fix') + (w.targets ? ' (' + w.targets + ' copies)' : ''), byHandFor(f, w.actionId), null)); });
      }
      what.appendChild(d);
    }
    const fbh = la && typeof la.fixByHand === 'string' ? la.fixByHand : str(f.fixByHand);
    if (fbh && !fixes.length) { const hb = handBox(null, null, null); hb.appendChild(el('p', 'scm-byhand-cap', 'By hand: ' + fbh)); what.appendChild(hb); }
    if (!la || la.canLeave !== false) acts.appendChild(btn('Leave…', 'btn--sm btn--ghost', () => leave(f, err)));
    if (!fixes.length && !withheld.length && !fbh) acts.appendChild(el('span', 'scm-tag scm-tag--bad', 'Needs a decision'));
  }

  // listActions for each row that needs a decision (labels, by-hand steps,
  // whether each fix is available). At most 30 calls.
  async function loadActions() {
    if (!st.jobId || !st.view || !st.view.results) return;
    const seq = ++st.actionsSeq;
    const rows = arr(st.view.results.findings).filter((f) => f && f.status === 'needs-decision').slice(0, 30);
    for (const f of rows) {
      const r = await call(api(), 'listActions', st.jobId, f.id);
      if (seq !== st.actionsSeq) return;
      if (r.ok && r.data) st.actions[f.id] = r.data;
    }
    if (seq === st.actionsSeq && st.step === 'results') renderGroupsList(st.view.results);
  }

  async function afterChange(data) {
    // A decision returns the whole view; a fix returns { outcome, results }.
    if (data && !data.results) {
      const r = await call(api(), 'results', st.jobId);
      if (r.ok && r.data) data = r.data;
    }
    if (data && data.results) {
      if (data.job) st.view = data;
      else st.view = Object.assign({}, st.view, { results: data.results });
      if (data.fixesOff !== undefined) st.view.fixesOff = data.fixesOff;
    }
    // A decision or a put back can open a clean job again: the footer and Mark clean read st.job.
    if (data && data.job) st.job = data.job;
    st.actions = {}; st.panels = null; st.pdfMade = false;
    renderResults();
    loadActions();
    loadPanels();
  }

  async function leave(f, errEl) {
    if (st.busy) return;
    errEl.textContent = '';
    let reason = window.tmPrompt ? await window.tmPrompt({ title: 'Leave it as it is', message: 'Say why it is being left (for example: the customer uses it for work). The reason goes in the report. Nothing on the PC is changed.', placeholder: 'Reason', okLabel: 'Leave it' }) : null;
    if (reason === null) return;
    reason = String(reason).trim();
    if (!reason) { errEl.textContent = 'Type a reason to leave it. Nothing was recorded.'; return; }
    if (reason.length > 300) { errEl.textContent = 'The reason is longer than 300 characters. Make it shorter and try again.'; return; }
    startBusy('action', 'Scam recovery: recording a decision');
    const r = await call(api(), 'runAction', { jobId: st.jobId, findingId: f.id, actionId: 'leave', reason });
    endBusy('action');
    if (!r.ok) { errEl.textContent = errText(r); return; }
    toast('Left as it is, with your reason.');
    afterChange(r.data);
  }
  async function undoLeave(f, errEl) {
    if (st.busy) return;
    errEl.textContent = '';
    startBusy('action', 'Scam recovery: taking back a decision');
    const r = await call(api(), 'runAction', { jobId: st.jobId, findingId: f.id, actionId: 'undo-leave' });
    endBusy('action');
    if (!r.ok) { errEl.textContent = errText(r); return; }
    toast('That row needs a decision again.');
    afterChange(r.data);
  }
  async function runFix(f, actionId, errEl) {
    if (st.busy) return;
    errEl.textContent = '';
    startBusy('action', 'Scam recovery: fixing one row');
    const r = await call(api(), 'runAction', { jobId: st.jobId, findingId: f.id, actionId });
    endBusy('action');
    if (!r.ok) { if (!r.cancelled) errEl.textContent = errText(r); else toast(str(r.error) || 'Cancelled. Nothing was changed.'); return; }
    const out = r.data && r.data.outcome;
    if (out && out.says) toast(str(out.says));
    afterChange(r.data);
  }
  async function putBack(p, errEl) {
    if (st.busy) return;
    errEl.textContent = '';
    startBusy('action', 'Scam recovery: putting one change back');
    const r = await call(api(), 'putBack', { jobId: st.jobId, entrySeq: p.entrySeq });
    endBusy('action');
    if (!r.ok) { if (!r.cancelled) errEl.textContent = errText(r); else toast(str(r.error) || 'Cancelled. Nothing was changed.'); return; }
    afterChange(r.data);
  }
  function errText(r) {
    const why = Array.isArray(r.why) ? r.why.filter((w) => typeof w === 'string') : (typeof r.why === 'string' ? [r.why] : []);
    return (str(r.error) || 'That did not work. Try again.') + (why.length ? ' ' + why.join(' ') : '');
  }

  function renderReinstall(rv) {
    const tag = $('scmReinstallTag');
    const card = $('scmReinstall');
    const list = $('scmReinstallList');
    clear(list);
    const level = rv && typeof rv === 'object' ? str(rv.level) : '';
    const words = { recommend: ['Recommended', 'scm-tag scm-tag--bad'], offer: ['Worth offering', 'scm-tag scm-tag--warn'], 'no-reason-found': ['No reason found', 'scm-tag scm-tag--ok'] }[level];
    tag.textContent = words ? words[0] : '';
    tag.className = words ? words[1] : 'scm-tag';
    card.classList.toggle('scm-card--live', level === 'recommend');
    $('scmReinstallText').textContent = rv && rv.text ? str(rv.text) : 'Not worked out yet.';
    arr(rv && rv.reasons).slice(0, 10).forEach((r) => {
      const li = el('li');
      li.appendChild(el('b', null, str(r.text)));
      const det = arr(r.details).filter((d) => typeof d === 'string' && d);
      if (det.length) li.appendChild(document.createTextNode(' ' + det.join(' ')));
      list.appendChild(li);
    });
  }

  // The report data drives the right-hand panels.
  async function loadPanels() {
    if (!st.jobId) return;
    const r = await call(api(), 'reportData', { jobId: st.jobId, answers: answersOut(), typeId: typeOut() });
    if (!r.ok || !r.data) { st.panels = null; showErr($('scmPanelsErr'), r, [{ label: 'Try again', fn: () => { hideErr($('scmPanelsErr')); loadPanels(); } }]); return; }
    hideErr($('scmPanelsErr'));
    st.panels = r.data;
    renderPanels();
    renderDraft();
  }
  function renderPanels() {
    const p = st.panels && st.panels.panels ? st.panels.panels : null;
    const fill = (id, lines) => { const ul = $(id); clear(ul); lines.forEach((t) => { if (typeof t === 'string' && t) ul.appendChild(el('li', null, t)); }); };
    const cust = p && p.customerToCheck ? arr(p.customerToCheck.items).map((i) => str(i && i.text)) : [];
    fill('scmCustList', cust.length ? cust : [p ? 'Nothing for the customer to check from the answers so far.' : 'Loading…']);
    if (p && p.customerToCheck && p.customerToCheck.intro) $('scmCustIntro').textContent = str(p.customerToCheck.intro);
    fill('scmEvList', p && p.evidence ? arr(p.evidence.lines) : ['Loading…']);
    fill('scmAfterList', p && p.afterFixes ? arr(p.afterFixes.lines) : ['Loading…']);
  }

  function renderFoot() {
    const res = (st.view && st.view.results) || {};
    const counts = res.counts || {};
    const need = Number(counts['needs-decision']) || 0;
    const cnc = Number(counts['could-not-check']) || 0;
    const state = st.job ? st.job.state : 'open';
    $('scmResFoot').textContent = need ? plural(need, 'row still needs', 'rows still need') + ' a decision. You confirm each one before it changes anything.' : (state === 'clean' ? 'Every row has a decision, and this job is marked clean.' : 'Every row has a decision.' + (cnc ? ' ' + plural(cnc, 'check', 'checks') + ' could not be completed.' : ''));
    const rv = $('scmReview');
    rv.textContent = 'Review and fix (' + need + ')…';
    setHidden(rv, need === 0);
    setHidden($('scmClean'), !(need === 0 && state === 'open'));
    const ag = $('scmAgain');
    ag.disabled = false; ag.removeAttribute('aria-disabled'); ag.title = '';
    if (st.psMissing) offBtn(ag, NO_PS);
  }

  function reviewFirst() {
    let first = $('scmGroups').querySelector('.scm-item--bad:not(.scm-fold)');
    if (!first) {
      const fold = $('scmGroups').querySelector('.scm-fold');
      if (fold) { st.showAll[fold.dataset.fold] = true; renderGroupsList(st.view.results); first = $('scmGroups').querySelector('.scm-item--bad:not(.scm-fold)'); }
    }
    if (!first) return;
    first.scrollIntoView({ block: 'center' });
    first.classList.add('scm-item--focus');
    setTimeout(() => first.classList.remove('scm-item--focus'), 2400);
    const b = first.querySelector('button:not([disabled])');
    focusEl(b || first);
  }

  async function markClean() {
    if (st.busy || !st.jobId) return;
    hideErr($('scmFootErr'));
    const counts = (st.view && st.view.results && st.view.results.counts) || {};
    const cnc = Number(counts['could-not-check']) || 0;
    const checks = [{ label: 'I have done the by-hand steps and checked again', detail: 'Check again must have run after the last change.' }];
    if (cnc) checks.push({ label: 'I accept what could not be checked', detail: plural(cnc, 'check', 'checks') + ' could not be completed. They are listed in the report.' });
    if (!window.tmConfirm) return;
    const ok = await window.tmConfirm({
      title: 'Mark this PC clean?',
      message: 'Marking clean turns Syncro posting back on for this PC and lets you send the counts-only note. A later check that finds something opens the job again.',
      checks,
      okLabel: 'Mark clean',
      okLabelFor: (bs) => (bs.every((x) => x.checked) ? 'Mark clean' : ''),
    });
    if (!ok) return;
    startBusy('action', 'Scam recovery: marking clean');
    const r = await call(api(), 'markClean', { jobId: st.jobId, confirmed: checks[0].checked === true, couldNotCheckAccepted: cnc ? checks[1].checked === true : false });
    endBusy('action');
    if (!r.ok) { showErr($('scmFootErr'), r); return; }
    if (r.data && r.data.job) { st.job = r.data.job; if (st.view) st.view.job = r.data.job; }
    toast('Marked clean.');
    // The report and its side panels change once the job is clean (no longer a draft).
    st.panels = null; st.pdfMade = false;
    renderResults();
    loadPanels();
  }

  async function openFolder(errBox) {
    hideErr(errBox);
    const r = await call(api(), 'openJobFolder', st.jobId);
    if (!r.ok) showErr(errBox, r);
  }

  // ---------- step 6: report ----------
  function answersOut() {
    const a = st.answers;
    const out = { phoneInvolved: !!a.phoneInvolved, workUse: !!a.workUse, paymentMethod: a.paymentMethod.slice(0, 8), seen: a.seen.slice(0, 6) };
    if (a.pretendedToBe) out.pretendedToBe = a.pretendedToBe;
    if (a.pretendedToBe === 'other' && a.pretendedName.trim()) out.pretendedName = a.pretendedName.trim().slice(0, 60);
    if (a.connected) out.connected = a.connected;
    if (a.lossBand) out.lossBand = a.lossBand;
    return out;
  }
  function typeOut() { return st.typeId && st.typeId !== 'not-on-list' ? st.typeId : ''; }

  async function enterReport() {
    setStep('report');
    $('scmCustName').value = st.customerName;
    setHidden($('scmOpenPdf'), !st.pdfMade);
    setHidden($('scmRepFolder'), !st.pdfMade);
    $('scmPdfNote').textContent = st.pdfMade ? 'Scam check report saved in this job\'s folder on the USB stick.' : '';
    hideErr($('scmPdfErr'));
    focusEl($('scmRepHead'));
    if (!st.panels) await loadPanels();
    renderDraft();
    loadNote();
  }
  function renderDraft() {
    const meta = st.panels && st.panels.meta;
    const d = $('scmRepDraft');
    if (meta && meta.draft) {
      const why = arr(meta.draftWhy).filter((w) => typeof w === 'string');
      d.textContent = 'This report will say "Draft". ' + why.join(' ');
      d.hidden = false;
    } else d.hidden = true;
  }

  function reportArgs() {
    return {
      jobId: st.jobId, answers: answersOut(), typeId: typeOut(),
      afterRestart: $('scmAfterRestart').checked, largePrint: $('scmLarge').checked, safePhraseCards: $('scmCards').checked,
      customerName: st.customerName.trim().slice(0, 80),
    };
  }
  async function makePdf() {
    if (st.busy || !st.jobId) return;
    hideErr($('scmPdfErr'));
    const b = $('scmMakePdf');
    offBtn(b, 'Making the report');
    $('scmPdfNote').textContent = 'Making the report…';
    startBusy('pdf', 'Scam recovery: making the report');
    const r = await call(api(), 'reportPdf', reportArgs());
    endBusy('pdf');
    b.disabled = false; b.removeAttribute('aria-disabled'); b.title = '';
    if (!r.ok) { $('scmPdfNote').textContent = ''; showErr($('scmPdfErr'), r, [{ label: 'Try again', fn: makePdf }]); return; }
    st.pdfMade = true;
    const draft = r.data && r.data.draft ? ' It is marked as a draft.' : '';
    $('scmPdfNote').textContent = 'Scam check report saved in this job\'s folder on the USB stick.' + draft;
    toast('Scam check report saved in this job\'s folder on the USB stick.');
    setHidden($('scmOpenPdf'), false);
    setHidden($('scmRepFolder'), false);
    focusEl($('scmOpenPdf'));
  }
  async function openPdf() {
    hideErr($('scmPdfErr'));
    const r = await call(api(), 'openReport', st.jobId);
    if (!r.ok) showErr($('scmPdfErr'), r);
  }

  async function loadNote() {
    hideErr($('scmNoteErr'));
    $('scmNoteDone').textContent = '';
    const r = await call(api(), 'notePreview', st.jobId);
    const pre = $('scmNoteText');
    if (!r.ok || !r.data) {
      $('scmNoteSubject').textContent = ''; pre.hidden = true; $('scmNoteWhy').textContent = '';
      setHidden($('scmSendNote'), true);
      showErr($('scmNoteErr'), r, [{ label: 'Try again', fn: loadNote }]);
      return;
    }
    $('scmNoteSubject').textContent = str(r.data.subject);
    pre.textContent = str(r.data.text);
    pre.hidden = !r.data.text;
    const allowed = r.data.allowed === true;
    $('scmNoteWhy').textContent = allowed ? '' : (r.data.text ? 'Above is how the note will read once it can be sent. ' : '') + (str(r.data.why) || 'The note can be sent once the PC is marked clean.');
    setHidden($('scmSendNote'), !allowed);
  }
  async function sendNote() {
    if (st.busy) return;
    hideErr($('scmNoteErr'));
    const b = $('scmSendNote');
    offBtn(b, 'Sending');
    startBusy('note', 'Scam recovery: adding the Syncro note');
    const r = await call(api(), 'sendNote', st.jobId);
    endBusy('note');
    b.disabled = false; b.removeAttribute('aria-disabled'); b.title = '';
    if (!r.ok) { showErr($('scmNoteErr'), r); return; }
    $('scmNoteDone').textContent = 'The note was added to the ticket as a private note.';
    toast('Syncro note added.');
    loadNote();
  }

  async function finishJob() {
    if (st.busy || !st.jobId) return;
    hideErr($('scmFinishErr'));
    const state = st.job ? st.job.state : 'open';
    const ok = window.tmConfirm ? await window.tmConfirm({
      title: 'Finish this job?',
      message: state === 'clean' ? 'The job is closed. Its folder stays on the USB stick for 90 days, then it is deleted.' : 'This job is not marked clean, so it is closed as not finished. Syncro posting comes back on for this PC. Its folder stays on the USB stick for 90 days, then it is deleted.',
      okLabel: 'Finish the job',
    }) : false;
    if (!ok) return;
    if (window.tmScamCase && typeof window.tmScamCase.offer === 'function' && st.typeId && st.typeId !== 'not-on-list') {
      try { await window.tmScamCase.offer({ typeId: st.typeId, answers: answersOut(), toolName: st.toolName || '', connectHow: st.connectHow || '' }); } catch { /* the case record is optional */ }
    }
    const r = await call(api(), 'closeJob', st.jobId);
    if (!r.ok) { showErr($('scmFinishErr'), r, [{ label: 'Try again', fn: finishJob }]); return; }
    toast('The job is finished and closed.');
    resetJob();
    resetSetup();
    setStep('make-safe');
    focusEl($('scmQuickGo'));
  }

  function resetJob() {
    st.job = null; st.jobId = ''; st.view = null; st.actions = {}; st.panels = null;
    st.againDone = false; st.lastScanKind = ''; st.pdfMade = false; st.customerName = '';
    $('scmCustName').value = '';
    clear($('scmGroups'));
  }
  function resetSetup() {
    st.typeId = ''; st.typeTitle = ''; st.otherText = ''; st.search = ''; st.searchHits = null;
    st.answers = { pretendedToBe: '', pretendedName: '', connected: '', paymentMethod: [], lossBand: '', seen: [], phoneInvolved: false, workUse: false };
    st.whenValue = ''; st.whenPick = ''; st.toolText = ''; st.toolName = ''; st.connectHow = ''; st.money = '';
    st.whoMore = false; st.payMore = false;
    $('scmTypeSearch').value = ''; $('scmOtherText').value = ''; $('scmOtherName').value = ''; $('scmWhen').value = ''; $('scmToolText').value = '';
    document.querySelectorAll('input[name="scmMoney"]').forEach((i) => { i.checked = false; });
    clear($('scmToolSuggest')); $('scmToolSuggest').hidden = true;
    setHidden($('scmOtherWrap'), true);
    clear($('scmTypeHow')); $('scmTypeHow').hidden = true;
    paintWhen();
    $('scmHowPills').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    if (st.meta) { renderGroups(); renderTypes(); }
    if (st.caseTags) renderQs();
    renderToolList(); showChosenTool();
    $('scmQuickList').textContent = '';
  }

  // ---------- library ----------
  function openLibrary() {
    if (!(window.tmScamLibrary && typeof window.tmScamLibrary.show === 'function')) return;
    if (st.step !== 'library') st.stepBeforeLib = st.step;
    setStep('library');
    try { window.tmScamLibrary.show(); } catch { /* its own errors show inside it */ }
    focusEl($('scmLibBack'));
  }
  function closeLibrary() {
    const back = st.stepBeforeLib && st.stepBeforeLib !== 'library' && st.stepBeforeLib !== 'checking' ? st.stepBeforeLib : (st.busy === 'scan' ? 'checking' : 'make-safe');
    setStep(st.busy === 'scan' ? 'checking' : back);
    focusEl($('scmLibBtn'));
  }

  // ---------- wiring ----------
  window.addEventListener('DOMContentLoaded', () => {
    const panel = $('panel-scam');
    if (!panel) return;
    setStep('make-safe');

    // Progress: subscribed once, here, never per tab opening.
    if (api() && typeof api().onProgress === 'function') { try { api().onProgress(onProgress); } catch { /* ignore */ } }

    // A tab restored at start-up only loads the screen; a click also runs the quick check.
    const tab = document.querySelector('.tab[data-tab="scam"]');
    if (!panel.hidden) init();
    new MutationObserver(() => { if (!panel.hidden) init(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    const nn = $('scmNavNew');
    let seen = false; try { seen = localStorage.getItem('tmScamSeen') === '1'; } catch { /* ignore */ }
    if (nn && !seen) nn.hidden = false;
    if (tab) tab.addEventListener('click', async () => {
      if (nn) nn.hidden = true;
      try { localStorage.setItem('tmScamSeen', '1'); } catch { /* ignore */ }
      await init();
      if (st.step === 'make-safe' && !st.busy && !st.psMissing && api() && Date.now() - st.quickAt > 60000) quickCheck();
    });

    $('scmQuickGo').addEventListener('click', quickCheck);
    document.querySelectorAll('input[name="scmMoney"]').forEach((i) => i.addEventListener('change', () => { if (i.checked) st.money = i.value; }));
    $('scmToSetup').addEventListener('click', () => enterSetup());
    $('scmResumeGo').addEventListener('click', resumeJob);
    $('scmResumeNew').addEventListener('click', closeOpenAndRestart);

    $('scmTypeSearch').addEventListener('input', onSearch);
    $('scmOtherText').addEventListener('input', () => { st.otherText = $('scmOtherText').value; updateStart(); });
    $('scmOtherName').addEventListener('input', () => { st.answers.pretendedName = $('scmOtherName').value; });
    $('scmPhone').addEventListener('change', () => { st.answers.phoneInvolved = $('scmPhone').checked; });
    $('scmWork').addEventListener('change', () => { st.answers.workUse = $('scmWork').checked; });
    $('scmWhen').addEventListener('input', () => { st.whenValue = $('scmWhen').value; st.whenPick = ''; paintWhen(); updateStart(); });
    $('scmWhenPills').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => pickWhen(b.dataset.when)));
    $('scmToolText').addEventListener('input', onToolText);
    $('scmHowPills').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      st.connectHow = st.connectHow === b.dataset.how ? '' : b.dataset.how;
      $('scmHowPills').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.how === st.connectHow)));
      if (st.connectHow === 'phone') { st.answers.phoneInvolved = true; $('scmPhone').checked = true; }
    }));
    $('scmBackSafe').addEventListener('click', () => { if (st.jobId && st.view && st.view.results) { setStep('results'); renderResults(); } else setStep('make-safe'); });
    $('scmStart').addEventListener('click', startChecks);

    $('scmReview').addEventListener('click', reviewFirst);
    $('scmAgain').addEventListener('click', () => runScan('again'));
    $('scmClean').addEventListener('click', markClean);
    $('scmToReport').addEventListener('click', enterReport);
    $('scmOpenFolder').addEventListener('click', () => openFolder($('scmFolderErr')));

    $('scmCustName').addEventListener('input', () => { st.customerName = $('scmCustName').value.slice(0, 80); });
    $('scmMakePdf').addEventListener('click', makePdf);
    $('scmOpenPdf').addEventListener('click', openPdf);
    $('scmRepFolder').addEventListener('click', () => openFolder($('scmPdfErr')));
    $('scmSendNote').addEventListener('click', sendNote);
    $('scmBackResults').addEventListener('click', () => { setStep('results'); renderResults(); });
    $('scmEditSetup').addEventListener('click', () => enterSetup());
    $('scmFinish').addEventListener('click', finishJob);

    $('scmLibBtn').addEventListener('click', openLibrary);
    $('scmLibBack').addEventListener('click', closeLibrary);
    // scam-library-ui.js may load after this file: check again once everything has run.
    setTimeout(() => setHidden($('scmLibBtn'), st.step === 'library' || !(window.tmScamLibrary && typeof window.tmScamLibrary.show === 'function')), 0);
  });
})();
