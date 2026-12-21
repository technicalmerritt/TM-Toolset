'use strict';

// Boot repair screen (approved sample, FOLLOWUPS section 30). Rebuilds a customer
// drive's Windows boot files on the bench (drive in a caddy) or from a rescue
// system (Medicat's Mini Windows 10). Talks to window.bootRepair, and reads Drive
// Health's view of the same disk through window.drives.list (read-only).
//
// The page never sends a disk number, letter or path: only the opaque key from
// the last scan and the plan id main gave it. Main asks for every confirmation
// in its own dialog and re-checks the drive before writing. Everything shown
// here that came from the drive (model names, Windows names) goes in with
// textContent only.
(function () {
  const $ = (id) => document.getElementById(id);
  const els = {};
  const st = {
    scan: null,       // the last scan (public view from main)
    key: '',          // the install the technician picked
    pick: null,       // that install's entry
    plan: null,       // the current plan (single use in main)
    cert: 'auto',
    running: false,   // a repair or format is under way
    waiting: false,   // waiting for main's confirm dialog or the engine
    sawProgress: false,
    steps: [],        // progress list: [{ id, wait, done, li, t0 }]
    current: -1,
    mode: '',         // 'repair' | 'fresh' | 'format'
    last: null,       // last finished run: { ok, data, mode }
    escalate: null,   // plan used by the format card
    scanSeq: 0,       // which scan the Drive Health reading belongs to
    smart: null,      // Drive Health's reading for this scan: { seq, done, byDisk, p }
    planHk: '',       // the reading the current plan was made with
    runHint: null,    // the reading sent with the last start
    cards: [],        // the install cards, for updating their health pill
    checking: false,  // Check this Windows is running (bench only; reads only)
    wc: null,         // the last check's answer from main (public view)
    wcSteps: [],      // the check's progress list (same shape as steps)
    wcCurrent: -1,
    drvLoading: false, // Load storage drivers is running (rescue system only)
    drvPending: null,  // its answer, shown after the scan that follows it
    drvBefore: null,   // { count, disks } of the scan before the load
    filing: false,     // Repair Windows files: from the question's OK until main answers
    wf: null,          // its last answer from main (the result card's data)
    wfSteps: [],       // its progress list
    wfCurrent: -1,
    wfStopAsked: false, // Stop was pressed during DISM: it finishes DISM, then skips SFC
    wfStopMode: 'now', // 'now' | 'after-step' | 'none' (sample frame 2)
    wfStopping: false, // a Stop request is being passed on, or was accepted before writing
  };

  // ---------- small helpers ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function toast(msg, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 3600);
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ukDate(iso) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(iso || ''));
    if (!m) return '';
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return '';
    return Number(m[3]) + ' ' + MONTHS[mo - 1] + ' ' + m[1];
  }
  function gbText(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return '';
    if (v >= 1000) { const tb = Math.round(v / 100) / 10; return (tb % 1 === 0 ? tb.toFixed(0) : tb.toFixed(1)) + ' TB'; }
    return Math.round(v) + ' GB';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function phraseOk(typed, phrase) {
    return !!phrase && String(typed == null ? '' : typed).trim().replace(/\s+/g, ' ').toUpperCase() === String(phrase);
  }
  function setHidden(n, h) { if (n) n.hidden = !!h; }
  function focusEl(n) { try { if (n && !n.hidden && !n.disabled) n.focus(); } catch { /* ignore */ } }
  // Back on the list: the install that was picked, or else the Look again button.
  function focusPick() {
    const r = els.cands && els.cands.querySelector('input.br-radio:checked:not(:disabled)');
    focusEl(r || els.scan);
  }
  function api() { return window.bootRepair || null; }

  function winName(e) {
    const w = (e && e.windows) || {};
    return (w.name || 'Windows') + (w.build ? ', build ' + w.build : '');
  }
  function winShort(e) { return ((e && e.windows && e.windows.name) || 'Windows'); }
  function letterOf(e) { return (e && e.windows && e.windows.letter) || ''; }
  function driveName(e) {
    const d = (e && e.disk) || {};
    return [d.model || 'Unnamed drive', gbText(d.sizeGB)].filter(Boolean).join(' ');
  }
  // An older (MBR) drive can have Windows on the active partition itself: then the
  // "boot partition" is the whole Windows partition and its size means nothing here.
  function onWindows(e) { return !!(e && e.boot && e.boot.onWindows); }
  function bootSizeText(e) {
    const b = (e && e.boot) || {};
    return b.sizeMB && !onWindows(e) ? b.sizeMB + ' MB' : '';
  }
  function partWord(e) { return e && e.firmware === 'BIOS' ? 'active partition' : 'EFI partition'; }

  // ---------- views ----------
  function show(view) {
    setHidden(els.pickView, view !== 'pick');
    setHidden(els.planView, view !== 'plan');
    setHidden(els.runView, view !== 'run');
    setHidden(els.wcView, view !== 'wc');
  }
  function busyButtons() {
    const b = st.running || st.waiting || st.checking || st.filing;
    els.scan.disabled = b;
    if (els.drvGo) els.drvGo.disabled = b;
    if (els.drvLink) els.drvLink.disabled = b;
    if (els.next) els.next.disabled = b || !st.key || (st.scan && st.scan.backupOk === false);
  }
  function hideError() { setHidden(els.error, true); clear(els.error); els.error.className = 'scan-error'; }
  function showError(title, msg, extra) {
    clear(els.error);
    els.error.className = 'scan-error';
    els.error.appendChild(el('h3', null, title));
    els.error.appendChild(el('p', null, msg));
    if (extra) els.error.appendChild(el('p', 'muted', extra));
    setHidden(els.error, false);
  }

  // ---------- where it is running ----------
  function renderMode(scan) {
    const rescue = scan.mode === 'rescue';
    setHidden(els.intro, true);
    setHidden(els.mode, false);
    setHidden(els.modeBench, rescue);
    setHidden(els.modeRescue, !rescue);
    els.modeTitle.textContent = rescue ? 'Running in a rescue environment (Mini Windows 10 or similar)' : 'Running on this PC\'s own Windows';
    els.modeText.textContent = rescue
      ? 'The PC\'s own drives can be repaired. The rescue stick and the TM stick are protected.'
      : 'This PC\'s drive is protected. Connect the customer\'s drive with a caddy or dock, then press Look again.';
  }

  // ---------- scan ----------
  async function doScan() {
    const b = api();
    if (!b || st.running || st.waiting || st.checking || st.filing) return;
    hideError();
    show('none');
    st.key = ''; st.pick = null; st.plan = null; st.cert = 'auto'; st.last = null; st.wc = null; st.wf = null;
    wfHideCards();
    const drv = st.drvPending; const before = st.drvBefore;
    st.drvPending = null; st.drvBefore = null;
    st.scanSeq++; st.smart = null; st.planHk = ''; st.runHint = null; st.cards = [];
    setHidden(els.status, false);
    els.statusText.textContent = 'Looking for Windows on every drive…';
    st.waiting = true; busyButtons();
    if (window.TMActivity) window.TMActivity.start('bootrepair:scan', 'Boot repair: looking for Windows', 'bootrepair');
    let r;
    try { r = await b.scan(); } catch (e) { r = { ok: false, error: 'The drives could not be checked. Press Look again.' }; }
    st.waiting = false;
    if (window.TMActivity) window.TMActivity.end('bootrepair:scan');
    setHidden(els.status, true);
    els.scan.textContent = 'Look again';
    busyButtons();
    if (!r || !r.ok) {
      // TM-BootFix.cmd runs the same engine, so it can only help by showing the manual
      // steps. The messages that need it say so themselves; others get no hint.
      const msg = (r && r.error) || 'The drives could not be checked. Press Look again.';
      showError('Boot repair can\'t look at the drives', msg);
      focusEl(els.scan);
      return;
    }
    st.scan = r.data || {};
    renderMode(st.scan);
    renderPick();
    if (drv) { renderDrvResult(drv, before); return; }
    // The button was disabled while looking, which drops the focus: put it back.
    focusEl(els.scan);
  }

  // ---------- storage drivers (rescue system only, plan 5) ----------
  function drvOffered(s) {
    const b = api();
    return !!(s && s.mode === 'rescue' && s.storageDrivers && s.storageDrivers.available && b && typeof b.loadDrivers === 'function');
  }
  function renderDrivers() {
    const s = st.scan || {};
    const n = Array.isArray(s.installs) ? s.installs.length : 0;
    const offered = drvOffered(s);
    setHidden(els.drvCard, !(offered && !n));
    setHidden(els.drvMore, !(offered && n));
    setHidden(els.drvResult, true);
    drvStatus('');
  }
  function drvStatus(text) {
    if (els.drvNote) els.drvNote.textContent = text;
    if (els.drvMoreNote) els.drvMoreNote.textContent = text;
  }
  function joinAnd(list) {
    const a = list.filter(Boolean);
    return a.length < 2 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
  }
  function uniq(a) { return [...new Set(a)]; }
  function diskSet(s) { return new Set((Array.isArray(s && s.installs) ? s.installs : []).map((e) => (e.disk ? e.disk.number : -1))); }
  // The words after a load and the look that followed it. data: main's answer;
  // before: { count, disks } from the look before the load.
  function drvResultWords(data, scan, before) {
    const d = data || {};
    const loaded = Array.isArray(d.loaded) ? d.loaded : [];
    const failed = Array.isArray(d.failed) ? d.failed : [];
    const list = Array.isArray(scan && scan.installs) ? scan.installs : [];
    const b = before || { count: 0, disks: new Set() };
    const still = 'Still no drive';
    if (!loaded.length) {
      if (failed.length) {
        return { ok: false, head: still, text: joinAnd(uniq(failed.map((x) => x.family))) + ' matched this PC, but it could not be loaded (' + uniq(failed.map((x) => x.inf)).join(', ') + '). Use Load driver in Windows Setup instead.' };
      }
      return { ok: false, head: still, text: 'None of the drivers on the stick fits this PC\'s storage. Check the drive is seated and shows in the BIOS, then look the laptop up on the Boot drive page.' };
    }
    const fams = uniq(loaded.map((x) => x.family));
    const who = joinAnd(fams);
    const infs = uniq(loaded.map((x) => x.inf)).join(', ');
    if (list.length > b.count) {
      const e = list.find((x) => x.disk && !b.disks.has(x.disk.number)) || list[0];
      const dk = e.disk || {};
      const what = [dk.model, gbText(dk.sizeGB)].filter(Boolean).join(', ');
      return { ok: true, head: 'Drive found', text: who + ' matched this PC (' + infs + '). Found ' + winShort(e) + (Number.isInteger(dk.number) ? ' on disk ' + dk.number : '') + (what ? ' (' + what + ')' : '') + '.' };
    }
    return { ok: false, head: still, text: who + (fams.length > 1 ? ' were' : ' was') + ' loaded, but Windows still can\'t see ' + (b.count ? 'another' : 'a') + ' drive with Windows on it. Check the drive is seated and shows in the BIOS, and that VMD or RAID is set as the PC had it.' };
  }
  function renderDrvResult(data, before) {
    const w = drvResultWords(data, st.scan, before);
    els.drvResult.className = 'br-result ' + (w.ok ? 'br-result--ok' : 'br-result--warn');
    els.drvResultHead.textContent = w.head;
    els.drvResultText.textContent = w.text;
    setHidden(els.drvResult, false);
    focusEl(els.drvResult);
  }
  async function loadDrivers() {
    const b = api();
    if (!b || typeof b.loadDrivers !== 'function' || st.running || st.waiting || st.checking || st.filing) return;
    const fromLink = !els.drvMore.hidden;
    hideError();
    setHidden(els.drvResult, true);
    st.drvLoading = true; st.waiting = true; busyButtons();
    drvStatus('Loading storage drivers…');
    if (window.TMActivity) window.TMActivity.start('bootrepair:drivers', 'Boot repair: loading storage drivers', 'bootrepair');
    let r;
    try { r = await b.loadDrivers(); } catch { r = { ok: false, error: 'The storage drivers could not be loaded. Press Look again, then try once more.' }; }
    st.drvLoading = false; st.waiting = false;
    if (window.TMActivity) window.TMActivity.end('bootrepair:drivers');
    drvStatus('');
    busyButtons();
    if (!r || !r.ok) {
      if (!(r && r.cancelled)) showError('The storage drivers weren\'t loaded', (r && r.error) || 'The storage drivers could not be loaded. Press Look again, then try once more.');
      focusEl(fromLink ? els.drvLink : els.drvGo);
      return;
    }
    const s = st.scan || {};
    st.drvPending = r.data || {};
    st.drvBefore = { count: Array.isArray(s.installs) ? s.installs.length : 0, disks: diskSet(s) };
    await doScan();
  }

  // ---------- pick ----------
  function bootFacts(e, sharesAbove) {
    const b = e.boot || {};
    if (sharesAbove) return 'Shares the EFI partition above';
    const size = bootSizeText(e);
    if (b.kind === 'esp') {
      let state = '';
      if (b.status === 'ok') {
        const f = b.files;
        if (!f) state = 'contents not read';
        else if (!f.bootmgfw) state = 'boot files missing';
        else if (!f.bcd) state = 'boot menu (BCD) missing';
        else state = 'boot files present';
        return ['EFI', size, 'FAT32'].filter(Boolean).join(', ') + ' · ' + state;
      }
      if (b.status === 'raw') state = 'can\'t be read (not formatted)';
      else if (b.status === 'not-fat') state = 'not FAT32, so it can\'t hold boot files';
      else state = 'contents are checked when the repair starts';
      return ['EFI', size].filter(Boolean).join(', ') + ' · ' + state;
    }
    if (b.kind === 'mbr-active' && onWindows(e)) return 'Boot files at the top of ' + (letterOf(e) ? letterOf(e) + ':' : 'the Windows partition') + ' (older BIOS layout, no separate boot partition)';
    if (b.kind === 'mbr-active') return ['Active partition (older BIOS layout)', size].filter(Boolean).join(', ');
    if (b.kind === 'missing') return 'None found on this drive';
    if (b.kind === 'multiple') return 'More than one on this drive';
    if (b.kind === 'other-disk') return 'Probably on another drive';
    if (b.kind === 'no-active') return 'No active partition on this drive';
    return 'Not known';
  }
  function bootPill(e) {
    const b = e.boot || {};
    if (e.windows && e.windows.bitlocker === 'locked') return null;
    if (b.kind === 'esp' || b.kind === 'mbr-active') {
      if (b.status === 'raw' || b.status === 'not-fat') return ['Boot partition unreadable', 'bad'];
      if (b.status === 'ok' && b.files) {
        if (!b.files.bootmgfw || !b.files.bcd) return ['Boot files missing', 'bad'];
        return ['Boot files present', 'flat'];
      }
      return null;
    }
    return ['No usable boot partition', 'bad'];
  }
  function lockPill(e) {
    const s = e.windows ? e.windows.bitlocker : '';
    if (s === 'locked') return ['Locked by BitLocker', 'bad'];
    if (s === 'on') return ['BitLocker on', 'warn'];
    if (s === 'none' || s === 'off') return ['Not locked', 'ok'];
    return null;
  }
  function pill(p) { return el('span', 'br-pill br-pill--' + p[1], p[0]); }
  // Drive health ({ state, pct }, the Drives tab's bands): a pill only when it matters.
  function pctOf(h) { const n = Number(h && h.pct); return Number.isInteger(n) && n >= 0 && n <= 100 ? n : -1; }
  function healthPill(h) {
    h = h || {};
    const p = pctOf(h);
    if (h.state === 'failing') return [p >= 0 ? 'Drive failing (' + p + '% health)' : 'Drive failing', 'bad'];
    if (h.state === 'worn' && p >= 0) return ['Drive worn (' + p + '% health)', 'warn'];
    return null;
  }
  function healthNote(h) {
    h = h || {};
    const p = pctOf(h);
    if (h.state === 'failing') return (p >= 0 ? 'failing, ' + p + '% health left' : 'Windows reports it as failing') + '. Advise the customer to copy their data off and replace the drive.';
    if (h.state === 'worn' && p >= 0) return 'worn, ' + p + '% health left.';
    if (h.state === 'ok' && p >= 0) return p + '%.';
    return '';
  }

  // ---------- Drive Health's reading of the same disk ----------
  // The scan's health is Windows' own check only. Drive Health also reads full
  // SMART (reallocated and pending sectors, NVMe spare and media errors), so a
  // drive it shows as failing can look fine to Windows. When a plan is shown,
  // Drive Health's reading of every disk in this scan is fetched once (the same
  // read-only drives:list it uses) and worked out with the same sums
  // (drive-verdict.js, plus any surface read test Drive Health has of that very
  // drive). The worse of the two counts. The plan shows at once; the reading is
  // added when it arrives. Only a state and a percentage are kept: the records
  // (which carry serial numbers) are dropped straight away, and nothing about
  // them is shown or logged here.
  // Start waits for a reading still on its way for as long as drives:list itself
  // may take (drives.js stops drives.ps1 after 60 seconds), plus a margin. A
  // failing drive is often the one that makes the SMART read slow, so giving up
  // sooner would start the repair without the warning on exactly that drive.
  const START_WAIT_MS = 65000;
  function verdictApi() { return window.TMDriveVerdict || null; }
  function listOf(v) { return Array.isArray(v) ? v : (v == null ? [] : [v]); }
  // The same disk: same disk number, and the same size (Drive Health gives GiB,
  // the scan GB). Only when a size is missing does the model have to match.
  function sameDrive(d, dr) {
    if (!d || !dr || Number(dr.number) !== Number(d.number)) return false;
    const gb = Number(d.sizeGB), gib = Number(dr.sizeGB);
    if (gb > 0 && gib > 0) return Math.abs(gib * 1.073741824 - gb) <= 1.5;
    const a = String(d.model || '').trim().toLowerCase(), b = String(dr.model || '').trim().toLowerCase();
    return !!a && a === b;
  }
  function readingOf(dr) {
    const V = verdictApi();
    let pct = null;
    try {
      // Drive Health's own verdict when it is loaded: SMART plus a surface read
      // test of this same drive (it checks number, size and its own drive hash).
      if (typeof window.tmDriveAssess === 'function') pct = window.tmDriveAssess(dr).pct;
      else pct = V.smart(dr).pct;
    } catch { pct = null; }
    return V.stateOf(pct == null ? null : Number(pct));
  }
  function startReading() {
    if (st.smart && st.smart.seq === st.scanSeq) return st.smart;
    const s = { seq: st.scanSeq, done: false, byDisk: {}, p: null };
    st.smart = s;
    const dl = window.drives;
    if (!dl || typeof dl.list !== 'function' || !verdictApi()) { s.done = true; s.p = Promise.resolve(); return s; }
    const disks = [];
    for (const e of listOf(st.scan && st.scan.installs)) if (e && e.disk && !disks.some((d) => d.number === e.disk.number)) disks.push(e.disk);
    s.p = Promise.resolve().then(() => dl.list()).then((res) => {
      if (st.smart !== s) return;
      const recs = res && res.ok ? listOf(res.data && res.data.drives) : [];
      for (const d of disks) {
        const m = recs.filter((dr) => dr && Number(dr.number) === Number(d.number));
        s.byDisk[d.number] = m.length === 1 && sameDrive(d, m[0]) ? readingOf(m[0]) : { state: 'unknown', pct: -1 };
      }
    }).catch(() => { /* no reading: Windows' own check stands */ }).then(() => {
      if (st.smart !== s) return;
      s.done = true;
      onReading();
    });
    return s;
  }
  // The reading for one disk of this scan, or null (not read yet, or unknown).
  function readingFor(n) {
    const s = st.smart;
    if (!s || s.seq !== st.scanSeq || !s.done) return null;
    const h = s.byDisk[n];
    return h && h.state !== 'unknown' ? { state: h.state, pct: h.pct } : null;
  }
  function currentHint() { return st.pick && st.pick.disk ? readingFor(st.pick.disk.number) : null; }
  function hintKey(h) { return h ? h.state + ':' + h.pct : ''; }
  // An install's health: the scan's, made worse by Drive Health's reading.
  function effHealth(e) {
    const V = verdictApi();
    const h = (e && e.health) || {};
    return V && e && e.disk ? V.worse(h, readingFor(e.disk.number)) : h;
  }
  function waitReading(ms) {
    const s = st.smart;
    if (!s || s.done) return Promise.resolve();
    return Promise.race([s.p, new Promise((r) => setTimeout(r, ms))]);
  }
  function onReading() {
    st.cards.forEach(fillPills);
    replanForReading();
  }
  // A plan on screen made before the reading came: made again with it, so the
  // warning shows (main words it and keeps the worse of the two).
  async function replanForReading() {
    if (!st.plan || !st.key || st.running || st.waiting || !els.planView || els.planView.hidden) return;
    if (hintKey(currentHint()) === st.planHk) return;
    const key = st.key, plan = st.plan;
    st.waiting = true; busyButtons();
    const r = await getPlan(st.cert);
    st.waiting = false; busyButtons();
    if (st.key !== key || st.plan !== plan || st.running) return;
    if (r.ok) { st.plan = r.data; st.planHk = r.hk; renderPlan(); }
  }

  // A card's pills; filled again when Drive Health's reading arrives.
  function fillPills(ref) {
    const e = ref.e;
    clear(ref.pills);
    const bp = bootPill(e); if (bp && !ref.shares) ref.pills.appendChild(pill(bp));
    const lp = lockPill(e); if (lp) ref.pills.appendChild(pill(lp));
    const hp = healthPill(effHealth(e)); if (hp && !ref.sameDisk) ref.pills.appendChild(pill(hp));
    if (ref.older) ref.pills.appendChild(pill(['Older install', 'flat']));
  }

  function renderPick() {
    const s = st.scan;
    const list = Array.isArray(s.installs) ? s.installs : [];
    clear(els.cands);
    const offered = list.filter((e) => e.offered);
    const disks = new Set(list.map((e) => (e.disk ? e.disk.number : -1)));
    if (!list.length) {
      els.lead.textContent = 'No Windows install was found to repair.';
      // In a rescue system with storage drivers on the stick, the drivers card says it instead.
      if (!drvOffered(s)) {
        const box = el('div', 'br-state');
        box.appendChild(el('span', null, s.hint || 'No Windows was found. Connect the drive and press Look again.'));
        els.cands.appendChild(box);
      }
    } else if (!offered.length) {
      els.lead.textContent = 'Found ' + plural(list.length, 'Windows install', 'Windows installs') + ', but ' + (list.length === 1 ? 'it' : 'none of them') + ' can be repaired here. The card says why.';
    } else {
      els.lead.textContent = 'Found ' + plural(list.length, 'Windows install', 'Windows installs') + ' on ' + plural(disks.size, 'drive', 'drives') + '. Pick the one that won\'t start.';
    }
    if (s.backupOk === false) {
      const w = el('div', 'br-state br-state--warn');
      w.appendChild(el('b', null, 'Nowhere safe to keep a copy of the old boot files'));
      w.appendChild(el('span', null, s.backupProblem || 'Run TM Toolset from its own folder on the stick.'));
      els.cands.appendChild(w);
    }
    // The newest last-used date, to mark the others as older installs.
    const dates = list.map((e) => (e.windows && e.windows.lastUsed) || '').filter(Boolean).sort();
    const newest = dates.length > 1 ? dates[dates.length - 1] : '';
    const seenDisk = new Set();
    const seenEsp = new Set();
    st.cards = [];
    list.forEach((e, i) => {
      const dn = e.disk ? e.disk.number : -1;
      const sameDisk = seenDisk.has(dn);
      const shares = sameDisk && e.boot && e.boot.kind === 'esp' && seenEsp.has(dn);
      seenDisk.add(dn);
      if (e.boot && e.boot.kind === 'esp') seenEsp.add(dn);
      const locked = e.windows && e.windows.bitlocker === 'locked';
      const card = el('label', 'br-cand' + (e.offered ? '' : ' br-cand--off'));
      const radio = el('input', 'br-radio');
      radio.type = 'radio'; radio.name = 'brPick'; radio.value = e.key || '';
      radio.disabled = !e.offered || s.backupOk === false;
      const titleId = 'brCandT' + i;
      const factsId = 'brCandF' + i;
      radio.setAttribute('aria-labelledby', titleId);
      radio.setAttribute('aria-describedby', factsId);
      radio.addEventListener('change', () => { if (radio.checked) { st.key = e.key; st.pick = e; busyButtons(); } });
      card.appendChild(radio);
      const mid = el('div');
      const L = letterOf(e);
      const title = locked ? 'Windows drive ' + (L ? L + ': ' : '') + '(locked by BitLocker)' : winName(e) + (L ? ' on ' + L + ':' : '');
      const t = el('div', 'br-cand__title', title); t.id = titleId;
      mid.appendChild(t);
      const dl = el('dl', 'br-facts'); dl.id = factsId;
      const d = e.disk || {};
      const bus = d.bus === 'USB' && st.scan.mode !== 'rescue' ? 'USB caddy or dock' : d.bus;
      const style = d.style === 'MBR' ? 'MBR (legacy BIOS)' : 'GPT (UEFI)';
      const add = (k, v) => { if (!v) return; dl.appendChild(el('dt', null, k)); dl.appendChild(el('dd', null, v)); };
      add('Drive', sameDisk ? 'Same drive as above' : [driveName(e), bus, style].filter(Boolean).join(' · '));
      if (!locked) {
        const w = e.windows || {};
        const size = w.sizeGB ? gbText(w.sizeGB) + (w.usedGB >= 0 ? ', ' + gbText(w.usedGB) + ' used' : '') : '';
        add('Windows', [L ? L + ':' : '', size, w.lastUsed ? 'last used ' + ukDate(w.lastUsed) : ''].filter(Boolean).join(' · '));
        add('Boot partition', bootFacts(e, shares));
      }
      mid.appendChild(dl);
      card.appendChild(mid);
      const pills = el('div', 'br-cand__pills');
      const ref = { e, pills, sameDisk, shares, older: !!(newest && e.windows && e.windows.lastUsed && e.windows.lastUsed < newest) };
      fillPills(ref);
      st.cards.push(ref);
      card.appendChild(pills);
      if (!e.offered) {
        const why = el('div', 'br-state br-state--warn br-cand__why');
        if (locked) why.appendChild(el('b', null, 'This Windows drive is locked by BitLocker'));
        why.appendChild(el('span', null, e.whyText || 'This drive cannot be repaired here.'));
        card.appendChild(why);
      }
      els.cands.appendChild(card);
    });
    // Protected drives
    const prot = Array.isArray(s.protectedDisks) ? s.protectedDisks : [];
    clear(els.prot);
    prot.forEach((p) => {
      const row = el('div');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'br-lock'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', '5'); r.setAttribute('y', '11'); r.setAttribute('width', '14'); r.setAttribute('height', '10'); r.setAttribute('rx', '2');
      const pa = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      pa.setAttribute('d', 'M8 11V7a4 4 0 018 0v4');
      svg.append(r, pa);
      row.appendChild(svg);
      const name = [p.model || 'Unnamed drive', gbText(p.sizeGB)].filter(Boolean).join(' ');
      const letters = (p.letters || []).map((l) => l + ':').join(', ');
      row.appendChild(el('span', 'br-prot__what', name + ' · ' + p.what + (letters ? ' (' + letters + ')' : '')));
      row.appendChild(pill([p.pill || 'Protected', 'flat']));
      els.prot.appendChild(row);
    });
    const hiddenProt = Math.max(0, (Number(s.protectedCount) || 0) - prot.length);
    setHidden(els.protCap, !prot.length && !hiddenProt);
    setHidden(els.prot, !prot.length);
    const notes = [];
    if (hiddenProt) notes.push(plural(hiddenProt, 'more drive is', 'more drives are') + ' protected.');
    (Array.isArray(s.skipped) ? s.skipped : []).forEach((x) => { if (x && x.count) notes.push(x.count + ' ' + x.text + '.'); });
    els.skipped.textContent = notes.join(' ');
    setHidden(els.skipped, !notes.length);
    setHidden(els.candsLabel, !list.length);
    if (els.next && els.next.parentNode) setHidden(els.next.parentNode, !list.length);
    renderDrivers();
    show('pick');
    busyButtons();
  }

  // ---------- plan ----------
  const SMALL = {
    recheck: () => 'If a drive has been unplugged or letters have moved, it stops and asks you to look again.',
    letter: () => 'It is removed again at the end, even if a step fails.',
    backup: () => 'Saved in TM-Toolset-Data\\boot-repair-backups, so the change can be undone.',
    fresh: () => 'The old boot menu is kept in the copy on the stick.',
    format: () => 'Only this one partition. A copy of anything readable is taken first.',
    bcdboot: () => (st.scan && st.scan.mode === 'rescue' ? 'No new entry is added to the PC\'s firmware boot menu.' : 'On the bench, this PC\'s own boot menu is left alone.'),
    verify: (e) => 'Checks that the boot manager and boot menu are there and point at ' + (letterOf(e) ? letterOf(e) + ':\\Windows' : 'this Windows') + '.',
  };
  function stepsFor(plan, mode) {
    return (Array.isArray(plan.steps) ? plan.steps : []).filter((s) => (s.id !== 'fresh' || mode === 'fresh') && (s.id !== 'format' || mode === 'format'));
  }

  async function getPlan(cert) {
    const b = api();
    const hint = currentHint();
    let r;
    try { r = await b.plan(st.key, { cert: cert || 'auto', health: hint }); } catch { r = { ok: false, error: 'The plan could not be made. Press Look again.' }; }
    r = r || { ok: false, error: 'The plan could not be made. Press Look again.' };
    r.hk = hintKey(hint);
    return r;
  }

  async function doPlan() {
    if (!st.key || st.running || st.waiting || st.checking || st.filing) return;
    hideError();
    st.waiting = true; busyButtons();
    // Drive Health's reading of the drives, once per scan; the plan does not wait for it.
    startReading();
    const r = await getPlan(st.cert);
    st.waiting = false; busyButtons();
    if (!r.ok) { showError('No plan yet', r.error || 'The plan could not be made. Press Look again.'); return; }
    st.plan = r.data; st.planHk = r.hk;
    st.last = null;
    renderPlan();
    show('plan');
    try { els.planTitle.focus(); } catch { /* ignore */ }
    replanForReading();   // the reading may have come in while the plan was made
  }

  function renderPlan() {
    const p = st.plan; const e = st.pick;
    const L = letterOf(e);
    els.planTitle.textContent = 'Repair the boot files for ' + winShort(e) + (L ? ' on ' + L + ':' : '');
    const sub = [driveName(e)];
    const bs = bootSizeText(e);
    sub.push(onWindows(e) ? 'Boot files on ' + (L ? L + ':' : 'the Windows partition') + ' itself' : (p.firmware === 'BIOS' ? 'Active partition' : 'EFI partition') + (bs ? ', ' + bs : ''));
    els.planSub.textContent = sub.join(' · ');
    // Check this Windows: offered on the bench only (it reads hives the bench PC loads).
    setHidden(els.wcOffer, !(st.scan && st.scan.mode === 'bench'));
    els.wcGo.disabled = false;
    clear(els.steps);
    const steps = stepsFor(p, 'repair');
    steps.forEach((s) => {
      const li = el('li');
      const div = el('div', null, s.text);
      const sm = SMALL[s.id] ? SMALL[s.id](e) : '';
      if (sm) div.appendChild(el('small', null, sm));
      li.appendChild(div);
      els.steps.appendChild(li);
    });
    clear(els.planWarn);
    (Array.isArray(p.warnings) ? p.warnings : []).forEach((w) => {
      if (!w || !w.text) return;
      const box = el('div', 'br-state br-state--warn');
      box.appendChild(el('span', null, w.text));
      els.planWarn.appendChild(box);
    });
    els.cmds.textContent = steps.filter((s) => s.command).map((s) => s.command).join('\n');
    // Secure Boot certificate: the same family as the current boot manager unless changed here.
    const c = e && e.cert;
    if (p.firmware === 'UEFI' && c) {
      clear(els.cert);
      const opt = (v, t) => { const o = el('option', null, t); o.value = v; els.cert.appendChild(o); };
      opt('auto', 'Automatic (Microsoft ' + c.auto + (e.boot && e.boot.signer && e.boot.signer !== 'unknown' ? ', the same as now)' : ')'));
      opt('2011', 'Microsoft 2011');
      if (c.can2023) opt('2023', 'Microsoft 2023');
      els.cert.value = [...els.cert.options].some((o) => o.value === st.cert) ? st.cert : 'auto';
      els.certNote.textContent = c.can2023 ? 'Change it only if the PC shows a Secure Boot error after a repair.' : 'The 2023 boot manager can\'t be written from this system.';
      setHidden(els.certRow, false);
    } else setHidden(els.certRow, true);
    const o = p.options || {};
    const sizeTxt = onWindows(e) ? 'the boot files at the top of ' + (L ? L + ':' : 'the Windows partition') : (bs ? 'the ' + bs + ' boot partition' : 'the boot partition');
    if (o.canRepair) els.planNote.textContent = 'Takes about a minute. Only ' + sizeTxt + (onWindows(e) ? ' change' : ' changes') + '. Nothing is formatted or deleted.';
    else if (o.canFormat) els.planNote.textContent = 'The boot partition can\'t be read, so it has to be formatted before boot files can be written to it.';
    else els.planNote.textContent = 'This drive can\'t be repaired from here.';
    setHidden(els.fresh, !o.canFresh);
    if (o.canRepair) {
      els.go.textContent = 'Repair boot files';
      els.go.className = 'btn btn--primary';
      els.go.disabled = false;
    } else if (o.canFormat) {
      els.go.textContent = 'Format the EFI partition and rebuild…';
      els.go.className = 'btn br-btn--danger';
      els.go.disabled = false;
    } else { els.go.textContent = 'Repair boot files'; els.go.className = 'btn btn--primary'; els.go.disabled = true; }
  }

  function setCmdOpen(open, remember) {
    els.cmdToggle.setAttribute('aria-expanded', String(open));
    els.cmdArrow.textContent = open ? '▾' : '▸';
    els.cmdWord.textContent = open ? 'Hide the commands' : 'Show the commands';
    setHidden(els.cmdBox, !open);
    // Only remembered when the user presses the toggle, never written on start-up.
    if (remember) { try { localStorage.setItem('tmBootRepairCmds', open ? '1' : '0'); } catch { /* ignore */ } }
  }

  async function changeCert() {
    if (st.running || st.waiting || st.checking || st.filing) return;
    st.cert = els.cert.value;
    st.waiting = true; busyButtons(); els.go.disabled = true;
    const r = await getPlan(st.cert);
    st.waiting = false; busyButtons();
    if (!r.ok) { showError('No plan yet', r.error || 'The plan could not be made. Press Look again.'); els.go.disabled = false; return; }
    hideError();
    st.plan = r.data; st.planHk = r.hk;
    renderPlan();
    replanForReading();
  }

  // ---------- run ----------
  const DONE = {
    recheck: 'Drive checked: still the same one', letter: 'Temporary letter given', backup: 'Old boot files copied to the stick',
    fresh: 'Old boot menu set aside', format: 'Boot partition formatted', bcdboot: 'Fresh boot files written',
    verify: 'New boot files checked', unletter: 'Temporary letter removed',
  };
  function buildProgress(plan, mode) {
    clear(els.prog);
    st.steps = stepsFor(plan, mode).map((s) => {
      const li = el('li', 'br-wait');
      const dot = el('span', 'br-st br-st--wait'); dot.setAttribute('aria-hidden', 'true');
      const txt = el('span', null, s.text);
      li.append(dot, txt);
      els.prog.appendChild(li);
      return { id: s.id, wait: s.text, li, dot, txt, t0: 0, time: null, started: false, settled: false };
    });
    st.current = -1;
  }
  // state: 'done' | 'now' | 'fail' | 'held' (started, outcome not known yet) | 'stop' | 'wait' (never started)
  function markStep(i, state, text) { markIn(st.steps, i, state, text); }
  function markIn(list, i, state, text) {
    const s = list[i]; if (!s) return;
    if (state === 'done' || state === 'fail' || state === 'stop') s.settled = true;
    s.li.className = state === 'wait' ? 'br-wait' : '';
    if (state === 'held' || state === 'stop') state = 'wait';
    s.dot.className = 'br-st br-st--' + state;
    s.dot.textContent = state === 'done' ? '✓' : (state === 'fail' ? '✗' : '');
    if (text) s.txt.textContent = text;
    if (state === 'done' || state === 'fail') {
      if (s.time) s.time.remove();
      if (s.t0) { s.time = el('small', null, Math.max(1, Math.round((Date.now() - s.t0) / 1000)) + ' s'); s.li.appendChild(s.time); }
    }
  }
  function onProgress(p) {
    if (!p) return;
    if (st.filing) { wfProgress(p); return; }
    if (st.checking) { wcProgress(p); return; }
    if (!st.running) {
      // The scan reports what it is doing too.
      if (st.waiting && p.step === 'scan' && p.msg) els.statusText.textContent = p.msg + '…';
      return;
    }
    const i = st.steps.findIndex((s) => s.id === p.step);
    if (i < 0) return;
    if (!st.sawProgress) {
      st.sawProgress = true;
      setHidden(els.fmt, true);
      setHidden(els.result, true);
      setHidden(els.progCard, false);
      show('run');
      // The plan (and the button that started this) is hidden now: keep the focus on the screen.
      focusEl(els.prog);
    }
    // Only a step the engine actually started can be done. The engine removes the
    // temporary letter in its clean-up even after a failed step, so moving on to
    // 'unletter' says nothing about the step before it: that waits for the result.
    const cleanup = st.steps[i].id === 'unletter';
    for (let k = 0; k < i; k++) {
      const s = st.steps[k];
      if (!s.started || s.settled) continue;
      if (cleanup) markStep(k, 'held', s.wait); else markStep(k, 'done', DONE[s.id]);
    }
    if (st.current !== i) {
      st.current = i;
      st.steps[i].started = true;
      st.steps[i].t0 = Date.now();
      markStep(i, 'now', (p.msg || st.steps[i].wait) + '…');
      els.live.textContent = p.msg || st.steps[i].wait;
      if (window.TMActivity) window.TMActivity.update('bootrepair:run', p.msg || '');
    }
    els.cancel.disabled = !p.canCancel;
    els.cancelNote.textContent = p.canCancel ? '' : 'Writing has started: it can\'t be stopped safely now.';
  }

  // Is a customer view on screen? (present.js: Show customer on the Overview or the
  // report, and PC Builder's Customer view.)
  function customerView() {
    try { return window.tmPresent ? !!window.tmPresent.on() : !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]'); }
    catch { return false; }
  }
  const NOT_IN_CUSTOMER_VIEW = 'A customer view was on screen when the drive\'s health had been read, so the repair was not started. Nothing was changed. Come back to Boot repair and start it again.';

  async function startRun(kind) {
    // kind: 'repair' | 'fresh' | 'format'
    const b = api(); const p = kind === 'format' ? st.escalate : st.plan;
    if (!b || !p || st.running || st.waiting || st.checking || st.filing) return;
    let typed = '';
    if (kind === 'format') {
      typed = els.fmtInput.value;
      if (!phraseOk(typed, p.formatPhrase)) { els.fmtInput.focus(); return; }
    }
    // Drive Health's reading still on its way: wait for it, so the start
    // confirmation has the latest drive health.
    if (st.smart && !st.smart.done) {
      st.waiting = true; busyButtons();
      els.go.disabled = true; els.fresh.disabled = true; els.back.disabled = true;
      if (kind === 'format') { els.fmtGo.disabled = true; els.fmtCancel.disabled = true; }
      const box = kind === 'format' ? els.fmtErr : els.planNote;
      const was = box.textContent; const wasHidden = box.hidden;
      box.textContent = 'Reading the drive\'s health first. This can take up to a minute…'; box.hidden = false;
      await waitReading(START_WAIT_MS);
      box.textContent = was; box.hidden = wasHidden;
      st.waiting = false;
      if (kind === 'format') els.fmtCancel.disabled = false;
      // The wait can outlast this screen: Show customer (the Overview, the report)
      // or PC Builder's Customer view may be up by now. Main's confirmation is for
      // the technician, so nothing is sent to main and the plan is kept.
      if (customerView()) {
        { const o = (st.plan && st.plan.options) || {}; els.go.disabled = !(o.canRepair || o.canFormat); }
        els.fresh.disabled = false; els.back.disabled = false;
        busyButtons();
        if (kind === 'format') { fmtPrepare(); els.fmtErr.textContent = NOT_IN_CUSTOMER_VIEW; setHidden(els.fmtErr, false); return; }
        showError('The repair did not start', NOT_IN_CUSTOMER_VIEW);
        replanForReading();   // the reading came in during the wait: show its warning on the plan
        return;
      }
    }
    const hint = currentHint();
    st.runHint = hint;
    hideError();
    st.mode = kind; st.sawProgress = false; st.running = true; st.waiting = true;
    buildProgress(p, kind);
    els.cancel.disabled = true; els.cancel.hidden = false; els.cancelNote.textContent = '';
    if (kind === 'format') { els.fmtGo.disabled = true; els.fmtCancel.disabled = true; }
    els.go.disabled = true; els.fresh.disabled = true; els.back.disabled = true;
    els.planNote.dataset.was = els.planNote.textContent;
    if (kind !== 'format') els.planNote.textContent = 'Confirm in TM Toolset\'s own window to start.';
    busyButtons();
    if (window.TMActivity) window.TMActivity.start('bootrepair:run', kind === 'format' ? 'Boot repair: formatting and rebuilding' : 'Boot repair', 'bootrepair');
    let r;
    try { r = kind === 'format' ? await b.formatEsp(p.planId, typed, { health: hint }) : await b.run(p.planId, { fresh: kind === 'fresh', health: hint }); }
    catch { r = { ok: false, code: 'engine-error', error: 'The boot repair stopped unexpectedly. Press Look again to check the drive before trying again.' }; }
    if (window.TMActivity) window.TMActivity.end('bootrepair:run');
    st.running = false; st.waiting = false;
    { const o = (st.plan && st.plan.options) || {}; els.go.disabled = !(o.canRepair || o.canFormat); }
    els.fresh.disabled = false; els.back.disabled = false;
    els.fmtCancel.disabled = false;
    if (els.planNote.dataset.was != null) { els.planNote.textContent = els.planNote.dataset.was; delete els.planNote.dataset.was; }
    busyButtons();
    r = r || { ok: false, error: 'No answer from the repair.' };
    if (!st.sawProgress) {
      // Nothing was written: refused before starting, or the confirm dialog was cancelled.
      // The plan may have been used up, so get a fresh one for the same choice.
      const fresh = await getPlan(st.cert);
      if (fresh.ok) { if (kind === 'format') st.escalate = fresh.data; else { st.plan = fresh.data; st.planHk = fresh.hk; renderPlan(); } }
      if (kind === 'format') { fmtPrepare(); }
      if (r.cancelled) { toast('Cancelled. Nothing was changed.'); return; }
      if (kind === 'format') { els.fmtErr.textContent = r.error || 'The format could not start.'; setHidden(els.fmtErr, false); return; }
      showError('The repair did not start', r.error || 'The repair could not start.');
      return;
    }
    finishRun(kind, r);
  }

  // Which step a failed run stopped at. The engine's code says it for most failures;
  // otherwise it is the last step it started (not counting the letter clean-up).
  const CODE_STEP = { 'letter-not-removed': 'unletter', 'verify-failed': 'verify', 'backup-failed': 'backup', 'format-failed': 'format', 'bcdboot-failed': 'bcdboot', 'no-free-letter': 'letter', 'letter-mismatch': 'letter' };
  function failedStep(code) {
    const idx = (id) => st.steps.findIndex((s) => s.id === id);
    let i = CODE_STEP[code] ? idx(CODE_STEP[code]) : -1;
    if (i >= 0 && !st.steps[i].started) {
      // A fresh boot menu is set aside just before bcdboot, without a step of its own.
      i = code === 'bcdboot-failed' && idx('fresh') >= 0 ? idx('fresh') : -1;
    }
    if (i < 0) for (let k = st.steps.length - 1; k >= 0; k--) if (st.steps[k].started && st.steps[k].id !== 'unletter') { i = k; break; }
    return i < 0 ? st.current : i;
  }
  function settleSteps(ok, r, data) {
    if (ok) { st.steps.forEach((s, k) => { if (!s.settled) markStep(k, 'done', DONE[s.id]); }); return; }
    const cancelled = !!(r && r.cancelled);
    const code = String((r && r.code) || data.code || '');
    const f = failedStep(code);
    const checks = Array.isArray(data.checks) ? data.checks : [];
    const letterCheck = checks.find((c) => c && c.id === 'letter-removed');
    st.steps.forEach((s, k) => {
      if (k === f) { markStep(k, cancelled ? 'stop' : 'fail', cancelled ? s.wait + ': stopped here' : s.wait); return; }
      if (s.settled) return;
      if (k === f) markStep(k, cancelled ? 'stop' : 'fail', cancelled ? s.wait + ': stopped here' : s.wait);
      else if (s.id === 'unletter' && s.started) {
        if (code === 'letter-not-removed' || (letterCheck && !letterCheck.ok)) markStep(k, 'fail', s.wait);
        else if (letterCheck) markStep(k, 'done', DONE.unletter);
        else markStep(k, 'held', s.wait);   // no answer from the engine: not known
      } else if (s.started && k < f) markStep(k, 'done', DONE[s.id]);
      // The letter is checked again after the backup: a failure there is shown on the
      // letter step, but the backup itself finished (the engine only reports it once checked).
      else if (s.started && s.id === 'backup' && data.backup) markStep(k, 'done', DONE[s.id]);
      else markStep(k, 'wait', s.wait);    // never reached
    });
  }

  function finishRun(kind, r) {
    const data = (r && r.data) || {};
    const ok = !!(r && r.ok && data.verified);
    st.last = { ok, data, kind };
    settleSteps(ok, r, data);
    els.cancel.disabled = true;
    els.cancel.hidden = true;
    els.cancelNote.textContent = '';
    setHidden(els.fmt, true);
    setHidden(els.progCard, false);
    renderResult(ok, r, data);
  }

  function checksList(data) {
    // Notes (info) are shown on the card itself, not as passed checks.
    const checks = (Array.isArray(data.checks) ? data.checks : []).filter((c) => c && !c.info);
    if (!checks.length) return null;
    const ul = el('ul', 'br-checks');
    checks.forEach((c) => {
      const li = el('li', c.ok ? 'br-ck--ok' : 'br-ck--bad');
      const mark = el('span', null, c.ok ? '✓' : '✗'); mark.setAttribute('aria-hidden', 'true');
      li.append(mark, el('span', null, (c.ok ? '' : 'Problem: ') + c.text));
      ul.appendChild(li);
    });
    return ul;
  }
  function disclosure(label, body, id) {
    const wrap = el('div', 'br-col');
    const btn = el('button', 'br-disclose');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    body.id = id;
    btn.setAttribute('aria-controls', id);
    const arrow = el('span', null, '▸'); arrow.setAttribute('aria-hidden', 'true');
    btn.append(arrow, el('span', null, label));
    body.hidden = true;
    btn.addEventListener('click', () => { const open = btn.getAttribute('aria-expanded') !== 'true'; btn.setAttribute('aria-expanded', String(open)); arrow.textContent = open ? '▾' : '▸'; body.hidden = !open; });
    wrap.append(btn, body);
    return wrap;
  }

  function renderResult(ok, r, data) {
    const e = st.pick || {};
    const L = letterOf(e);
    const box = els.result;
    clear(box);
    const rescue = st.scan && st.scan.mode === 'rescue';
    const cancelled = !!(r && r.cancelled);
    box.className = 'br-result' + (ok ? ' br-result--ok' : (cancelled ? '' : ' br-result--bad'));
    const head = (t) => { const h = el('h3', null, t); h.id = 'brResultTitle'; box.appendChild(h); box.setAttribute('aria-labelledby', 'brResultTitle'); box.removeAttribute('aria-label'); };
    if (ok) {
      head(data.formatted ? 'Boot partition formatted, boot files rebuilt and checked' : 'Boot files rebuilt and checked');
      box.appendChild(el('p', null, winShort(e) + (L ? ' on ' + L + ':' : '') + ' now has working boot files. ' + (rescue ? 'Take the rescue stick out and restart the PC.' : 'Put the drive back in the PC and start it.')));
      box.appendChild(el('p', 'br-note', 'If the PC still doesn\'t start, check the BIOS is set to ' + (e.firmware === 'BIOS' ? 'legacy BIOS (CSM)' : 'UEFI') + ' and the drive is first in the boot order. The old boot files are saved on the stick.'));
      box.appendChild(el('p', 'br-note', 'If Windows begins to start and then stops with a blue screen, the boot files are probably not the fault. Press F8 on the error screen for Startup Settings, then try Safe Mode, then "Disable driver signature enforcement". If Windows starts that way, a driver is the fault.'));
      // Rebuilding the boot menu can unlink Windows recovery (bcdboot replaces this Windows' entry).
      if (data.recovery !== 'recovery-linked') box.appendChild(el('p', 'br-note', RECOVERY_NEXT));
    } else if (cancelled) {
      head('Stopped');
      box.appendChild(el('p', null, (r && r.error) || 'Stopped. Nothing was changed.'));
    } else {
      head('The boot files could not be rebuilt');
      box.appendChild(el('p', null, (r && r.error) || 'The repair did not finish.'));
      if (data.backup) box.appendChild(el('p', 'br-note', 'Windows and the customer\'s files on ' + (L ? L + ':' : 'the Windows partition') + ' were only read. A copy of the old boot files is on the stick.'));
    }
    (Array.isArray(data.warnings) ? data.warnings : []).forEach((w) => { if (w && w.text) { const s = el('div', 'br-state br-state--warn'); s.appendChild(el('span', null, w.text)); box.appendChild(s); } });
    if (r && r.warning) { const s = el('div', 'br-state br-state--warn'); s.appendChild(el('span', null, r.warning)); box.appendChild(s); }
    // Notes from the checks (for example, no firmware boot menu entry from a rescue system).
    (Array.isArray(data.checks) ? data.checks : []).forEach((c) => { if (c && c.info && c.text) { const s = el('div', 'br-state'); s.appendChild(el('span', null, c.text)); box.appendChild(s); } });
    const ck = checksList(data);
    if (ck) box.appendChild(disclosure('Show the checks', ck, 'brChecksBody'));
    if (!ok && data.output) { const pre = el('pre', 'br-cmds br-out', data.output); pre.tabIndex = 0; box.appendChild(disclosure('Show what Windows said', pre, 'brOutBody')); }
    const row = el('div', 'br-row');
    const next = Array.isArray(data.next) ? data.next : [];
    if (ok) {
      const note = el('button', 'btn btn--sm', 'Add a note to the ticket'); note.type = 'button';
      note.addEventListener('click', () => postNote(note));
      row.appendChild(note);
    }
    if (!ok && !cancelled && next.includes('format') && e.firmware !== 'BIOS') {
      const f = el('button', 'btn btn--sm br-btn--danger', 'Format the EFI partition and rebuild…'); f.type = 'button';
      f.addEventListener('click', () => openFormat());
      row.appendChild(f);
    }
    if (!ok && !cancelled && next.includes('fresh')) {
      const fr = el('button', 'btn btn--sm', 'Try again with a fresh boot menu'); fr.type = 'button';
      fr.addEventListener('click', () => retryFresh());
      row.appendChild(fr);
    }
    if (data.backup) {
      const sb = el('button', 'btn btn--sm btn--ghost', 'Show the backup'); sb.type = 'button';
      sb.addEventListener('click', showBackup);
      row.appendChild(sb);
    }
    if (!ok) {
      const leave = el('button', 'btn btn--sm btn--ghost', cancelled ? 'Back to the list' : 'Leave it'); leave.type = 'button';
      leave.addEventListener('click', () => { show('pick'); focusPick(); });
      row.appendChild(leave);
    }
    box.appendChild(row);
    setHidden(box, false);
    show('run');
    try { box.focus(); } catch { /* ignore */ }
  }

  async function showBackup() {
    const b = api(); if (!b) return;
    let r; try { r = await b.openBackup(); } catch { r = { ok: false, error: 'The folder could not be opened.' }; }
    if (!r || !r.ok) toast((r && r.error) || 'The folder could not be opened.', true);
  }

  async function retryFresh() {
    if (st.running || st.waiting) return;
    const r = await getPlan(st.cert);
    if (!r.ok) { showError('No plan yet', r.error || 'Press Look again.'); return; }
    st.plan = r.data; st.planHk = r.hk;
    if (!r.data.options || !r.data.options.canFresh) { renderPlan(); show('plan'); return; }
    startRun('fresh');
  }

  // ---------- format escalation ----------
  function fmtPrepare() {
    const p = st.escalate; const e = st.pick || {};
    const L = letterOf(e);
    const disk = e.disk ? e.disk.number : '';
    const bs = bootSizeText(e);
    els.fmtText.textContent = 'This wipes the ' + (bs ? bs + ' ' : '') + 'EFI partition on the ' + driveName(e) + (disk !== '' ? ' (disk ' + disk + ')' : '') + ', then rebuilds the boot files for ' + winShort(e) + (L ? ' on ' + L + ':' : '') + '. Nothing else on the drive changes.';
    const phrase = (p && p.formatPhrase) || '';
    els.fmtLabel.textContent = phrase ? 'Type ' + phrase + ' to confirm.' : 'Formatting is not offered for this drive.';
    els.fmtGo.disabled = !phraseOk(els.fmtInput.value, phrase);
  }
  async function openFormat() {
    if (st.running || st.waiting || st.checking || st.filing) return;
    hideError();
    const r = await getPlan(st.cert);
    if (!r.ok) { showError('Formatting can\'t start', r.error || 'Press Look again.'); return; }
    if (!r.data.options || !r.data.options.canFormat) { showError('Formatting isn\'t offered', 'Formatting is only offered when the boot partition cannot be read, or after a repair failed.'); return; }
    st.escalate = r.data;
    els.fmtInput.value = '';
    setHidden(els.fmtErr, true);
    fmtPrepare();
    // Before any run (the partition can't be read): explain why, as drawn.
    if (!st.last || st.last.ok) {
      clear(els.result);
      els.result.className = 'br-result br-result--bad';
      els.result.appendChild(el('h3', null, 'The boot partition can\'t be read'));
      const e = st.pick || {};
      els.result.appendChild(el('p', null, 'The EFI partition on the ' + driveName(e) + ' can\'t be read as FAT32, so boot files can\'t be written to it. Formatting it and rebuilding usually fixes this. Windows and the customer\'s files on ' + (letterOf(e) ? letterOf(e) + ':' : 'the Windows partition') + ' are not touched.'));
      const row = el('div', 'br-row');
      const leave = el('button', 'btn btn--sm btn--ghost', 'Leave it'); leave.type = 'button';
      leave.addEventListener('click', () => { setHidden(els.fmt, true); show('plan'); focusEl(els.go); });
      row.appendChild(leave);
      els.result.appendChild(row);
      setHidden(els.result, false);
    }
    setHidden(els.progCard, true);
    setHidden(els.fmt, false);
    show('run');
    try { els.fmtInput.focus(); } catch { /* ignore */ }
  }
  function closeFormat() {
    setHidden(els.fmt, true);
    if (st.last) { setHidden(els.progCard, false); try { els.result.focus(); } catch { /* ignore */ } }
    else { show('plan'); focusEl(els.go); }
  }

  const RECOVERY_NEXT = 'When Windows starts, open Command Prompt as administrator and type reagentc /disable, then reagentc /enable. That switches Windows recovery back on: reagentc /info should then say Enabled.';

  // ---------- Check this Windows (bench; reads the disk only) ----------
  // Step labels: plan 5.2 (waiting, now, done). Main sends the step id; the words are the page's.
  const WC_STEPS = [
    { id: 'boot', wait: 'Boot files', now: 'Reading the boot files', done: 'Boot files read' },
    { id: 'start', wait: 'Last start and shutdown', now: 'Reading the last start and shutdown', done: 'Last start and shutdown read' },
    { id: 'updates', wait: 'Windows updates', now: 'Reading Windows updates', done: 'Windows updates read' },
    { id: 'files', wait: 'Windows\' own repair log', now: 'Reading Windows\' own repair log', done: 'Windows\' own repair log read' },
    { id: 'drivers', wait: 'Start-up drivers', now: 'Reading the start-up drivers', done: 'Start-up drivers read' },
    { id: 'blocked', wait: 'Blocked-driver log', now: 'Reading the blocked-driver log', done: 'Blocked-driver log read' },
    { id: 'version', wait: 'Version match', now: 'Comparing the Windows versions', done: 'Version match read' },
  ];
  const WC_PILL = { ok: ['OK', 'ok'], check: ['Worth checking', 'warn'], problem: ['Problem', 'bad'], unread: ['Could not read', 'flat'] };
  const WC_SEEN = 'tmWinCheckSeen';

  function wcBuild() {
    clear(els.wcProg);
    st.wcSteps = WC_STEPS.map((w) => {
      const li = el('li', 'br-wait');
      const dot = el('span', 'br-st br-st--wait'); dot.setAttribute('aria-hidden', 'true');
      const txt = el('span', null, w.wait);
      li.append(dot, txt);
      els.wcProg.appendChild(li);
      return { id: w.id, wait: w.wait, now: w.now, done: w.done, li, dot, txt, t0: 0, time: null, started: false, settled: false };
    });
    st.wcCurrent = -1;
  }
  function wcProgress(p) {
    const i = st.wcSteps.findIndex((s) => s.id === p.step);
    if (i < 0 || i === st.wcCurrent) return;
    // A step is ticked, with its seconds, when the next one starts.
    for (let k = 0; k < i; k++) { const s = st.wcSteps[k]; if (s.started && !s.settled) markIn(st.wcSteps, k, 'done', s.done); }
    st.wcCurrent = i;
    const s = st.wcSteps[i];
    s.started = true; s.t0 = Date.now();
    markIn(st.wcSteps, i, 'now', s.now + '…');
    els.wcLive.textContent = s.now;
    if (window.TMActivity) window.TMActivity.update('bootrepair:check', s.now);
  }
  // The answer is in: the last step started is ticked too, unless the check was stopped first.
  function wcSettle(stopped) {
    st.wcSteps.forEach((s, k) => {
      if (!s.started || s.settled) return;
      if (stopped && k === st.wcCurrent) markIn(st.wcSteps, k, 'stop', s.wait);
      else markIn(st.wcSteps, k, 'done', s.done);
    });
  }
  function wcSeen() {
    setHidden(els.wcNew, true);
    try { localStorage.setItem(WC_SEEN, '1'); } catch { /* ignore */ }
  }

  async function startCheck() {
    const b = api(); const p = st.plan;
    if (!b || typeof b.check !== 'function' || !p || st.running || st.waiting || st.checking || st.filing) return;
    if (!(st.scan && st.scan.mode === 'bench')) return;
    wcSeen();
    hideError();
    const e = st.pick;
    const L = letterOf(e);
    st.checking = true; st.wc = null;
    busyButtons();
    els.wcGo.disabled = true; els.go.disabled = true; els.fresh.disabled = true; els.back.disabled = true;
    els.wcTitle.textContent = 'Checking ' + winShort(e) + (L ? ' on ' + L + ':' : '');
    els.wcStopNote.textContent = 'You can stop at any time. Nothing needs undoing.';
    els.wcStop.disabled = false;
    wcBuild();
    els.wcView.classList.remove('br-wc--narrow');
    setHidden(els.wcProgCard, false);
    setHidden(els.wcVerdict, true); setHidden(els.wcFinds, true); setHidden(els.wcNext, true); setHidden(els.wcActions, true);
    wfHideCards();
    show('wc');
    focusEl(els.wcTitle);
    if (window.TMActivity) window.TMActivity.start('bootrepair:check', 'Boot repair: checking Windows', 'bootrepair');
    let r;
    try { r = await b.check(p.planId, { health: currentHint() }); }
    catch { r = { ok: false, code: 'check-failed', error: 'The check stopped unexpectedly. Nothing was changed on the disk. Press Look again, then try again.' }; }
    if (window.TMActivity) window.TMActivity.end('bootrepair:check');
    st.checking = false;
    { const o = (st.plan && st.plan.options) || {}; els.go.disabled = !(o.canRepair || o.canFormat); }
    els.fresh.disabled = false; els.back.disabled = false; els.wcGo.disabled = false;
    busyButtons();
    r = r || { ok: false, error: 'No answer from the check. Press Look again, then try again.' };
    if (!r.ok || !r.data) {
      // Nothing to show: back to the plan, with what went wrong and what to do.
      show('plan');
      showError('The check did not finish', r.error || 'The check could not run. Press Look again, then try again.');
      focusEl(els.wcGo);
      return;
    }
    const d = r.data;
    // Main renews the plan with every finished check (the old id is used up).
    if (st.plan && typeof d.planId === 'string' && /^[0-9a-f]{32}$/.test(d.planId)) { st.plan.planId = d.planId; if (d.expiresAt) st.plan.expiresAt = d.expiresAt; }
    st.wc = d;
    wcSettle(!!d.stopped);
    renderCheck(d);
  }

  async function stopCheck() {
    const b = api(); if (!b || !st.checking) return;
    els.wcStop.disabled = true;
    let r; try { r = await b.cancel(); } catch { r = { ok: false, error: 'The stop request could not be passed on. Wait for the check to finish.' }; }
    if (!r || !r.ok) { toast((r && r.error) || 'The stop request could not be passed on.', true); els.wcStop.disabled = false; return; }
    els.wcStopNote.textContent = 'Stopping…';
  }

  function wcRow(row) {
    const item = el('div', 'br-find'); item.setAttribute('role', 'listitem');
    item.appendChild(el('span', 'br-find__name', row.name));
    const txt = el('span', 'br-find__text' + (row.state === 'note' ? ' br-find__text--muted' : ''), row.text);
    if (row.small) txt.appendChild(el('small', null, row.small));
    (Array.isArray(row.names) ? row.names : []).forEach((n) => {
      if (!n || (!n.file && !n.inf)) return;
      const sm = el('small');
      if (n.file) sm.appendChild(el('code', null, n.file));
      if (n.file && n.inf) sm.appendChild(document.createTextNode(', from '));
      if (n.inf) sm.appendChild(el('code', null, n.inf));
      txt.appendChild(sm);
    });
    item.appendChild(txt);
    const pl = WC_PILL[row.state];
    if (pl) { const cell = el('span', 'br-find__pill'); cell.appendChild(pill(pl)); item.appendChild(cell); }
    return item;
  }

  function renderCheck(d) {
    const v = d.verdict || {};
    els.wcVerdict.className = 'br-result' + (v.tone === 'ok' ? ' br-result--ok' : (v.tone === 'warn' ? ' br-result--warn' : ''));
    els.wcHead.textContent = v.headline || 'Check result';
    els.wcHeadSub.textContent = v.sub || '';
    els.wcSub.textContent = d.sub || '';
    els.wcStopped.textContent = d.stoppedText || '';
    setHidden(els.wcStopped, !d.stopped);
    clear(els.wcList);
    (Array.isArray(d.rows) ? d.rows : []).forEach((row) => els.wcList.appendChild(wcRow(row)));
    clear(els.wcSteps);
    const next = Array.isArray(d.next) ? d.next : [];
    next.forEach((n) => {
      const li = el('li'); const div = el('div', null, n.text);
      if (n.small) div.appendChild(el('small', null, n.small));
      li.appendChild(div); els.wcSteps.appendChild(li);
    });
    // Buttons, as drawn: frame 3 (Try next shown) puts them under the steps; frame 4
    // (boot files damaged, nothing else) under the findings, on the right.
    const o = (st.plan && st.plan.options) || {};
    const likely = v.kind === 'likely';
    if (likely && o.canRepair) { els.wcRepair.textContent = 'Repair boot files'; els.wcRepair.className = 'btn btn--primary'; setHidden(els.wcRepair, false); }
    else if (likely && o.canFormat) { els.wcRepair.textContent = 'Format the EFI partition and rebuild…'; els.wcRepair.className = 'btn br-btn--danger'; setHidden(els.wcRepair, false); }
    else setHidden(els.wcRepair, true);
    setHidden(els.wcAnyway, likely || !(o.canRepair || o.canFormat));
    wfButton(d);
    const frame4 = next.length === 0;
    setHidden(els.wcFindsHead, frame4);
    setHidden(els.wcLegend, frame4);
    els.wcView.classList.toggle('br-wc--narrow', frame4);
    if (frame4) { els.wcActions.className = 'br-row br-row--end'; els.wcFinds.appendChild(els.wcActions); }
    else { els.wcActions.className = 'br-row br-row--top'; els.wcNext.appendChild(els.wcActions); }
    setHidden(els.wcActions, false);
    setHidden(els.wcProgCard, true);
    setHidden(els.wcVerdict, false);
    setHidden(els.wcFinds, false);
    setHidden(els.wcNext, frame4);
    try { els.wcVerdict.focus(); } catch { /* ignore */ }
  }

  // Repair from the check's result: the plan's own button, so main asks in its own dialog as usual.
  function repairFromCheck() {
    if (st.running || st.waiting || st.checking || st.filing) return;
    hideError();
    show('plan');
    const o = (st.plan && st.plan.options) || {};
    if (o.canRepair) startRun('repair'); else if (o.canFormat) openFormat();
  }

  // The ticket note: main's sentences, every value escaped, sent only on the button.
  function wcNoteHtml() {
    const d = st.wc;
    if (!d || !d.noteLines) return '';
    const esc = window.tmEsc || ((s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const n = d.noteLines;
    const when = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    const out = ['<p><strong>TM Toolset — Check this Windows</strong><br>' + esc(when) + '</p>'];
    out.push('<p>' + esc(n.opening) + '</p>');
    out.push('<p><strong>' + esc(n.verdict) + '</strong> ' + esc(n.verdictSub) + '</p>');
    const rows = (Array.isArray(d.rows) ? d.rows : []).filter((r) => r && r.note);
    if (rows.length) out.push('<p>' + rows.map((r) => esc(r.note)).join('<br>') + '</p>');
    out.push('<p>' + esc(n.closing) + '</p>');
    return out.join('');
  }
  function wcPostNote(btn) {
    if (!window.tmSyncroPost) { toast('Syncro notes are not available in this copy of TM Toolset.', true); return; }
    const html = wcNoteHtml();
    if (!html) return;
    window.tmSyncroPost(btn, 'TM Toolset — Check this Windows', html);
  }

  // ---------- Repair Windows files (bench; CHANGES the customer's disk) ----------
  // Approved sample (scratchpad rwfsample) and FOLLOWUPS section 42. The page sends
  // only the check id; main works out the disk, the ISO and every path itself, asks
  // in its own dialog with its own tick (that is the one that counts), and sends
  // step ids and a stop state while it runs. Everything from main is shown with
  // textContent. The tools' own words appear only under "Show what Windows said".
  const WF_STEPS = [
    { id: 'recheck', wait: 'Check the drive is still the same one', now: 'Checking the drive is still the same one', done: 'Checking the drive is still the same one' },
    { id: 'iso', wait: 'Open the Windows ISO', now: 'Opening the Windows ISO', done: 'Opening the Windows ISO' },
    { id: 'dism', wait: 'Mend the store of Windows parts (DISM)', now: 'Mending the store of Windows parts', done: 'Mending the store of Windows parts' },
    { id: 'sfc', wait: 'Put back damaged system files (SFC)', now: 'Putting back damaged system files', done: 'Putting back damaged system files' },
    { id: 'tidy', wait: 'Close the ISO and tidy up', now: 'Closing the ISO and tidying up', done: 'Closing the ISO and tidying up' },
  ];
  const WF_STOP = {
    now: { label: 'Stop', off: false, note: 'You can still stop. Nothing has been changed yet.' },
    'after-step': { label: 'Stop after this step', off: false, note: 'Stopping DISM part-way could leave Windows worse off, so it finishes this step first and then skips the next one.' },
    none: { label: 'Stop', off: true, note: 'It\'s too late to stop safely. Leave it to finish.' },
  };
  const WF_STOP_ASKED = 'It will stop when this step finishes.';
  const WF_USED = 'Not available. Press Look again, then check this Windows, before trying again.';
  const WF_NOT_STARTED = 'Windows file repair was not started';
  const WF_STOPPED = 'Windows file repair was stopped';
  const WF_LOST_TITLE = 'Windows file repair stopped unexpectedly';
  const WF_LOST = 'The repair stopped unexpectedly. Press Look again, then check this Windows before trying anything else on this disk.';
  const NOT_IN_CUSTOMER_VIEW_FILES = 'A customer view is on screen, so Windows file repair was not started. Nothing was changed. Close the customer view, then try again.';
  const WF_TONES = ['ok', 'warn', 'bad', 'flat'];
  const str = (v) => (typeof v === 'string' ? v : '');

  function wfHideCards() {
    setHidden(els.wfProgCard, true);
    setHidden(els.wfResult, true);
  }

  // The button under the check's result: hidden when "Try next" has no file-repair
  // line, greyed with main's reason when it can't run, or ready. A check id is
  // single use: once used (or refused after it was used), Look again first.
  function wfButton(d) {
    if (!els.wcFilesWrap) return;
    const fr = (d && d.fileRepair) || {};
    setHidden(els.wcFilesWrap, fr.shown !== true);
    const ready = fr.available === true && !!(d && d.checkId) && !!fr.ask;
    els.wcFiles.disabled = !ready;
    const note = ready ? '' : (fr.available === true ? WF_USED : str(fr.note));
    els.wcFilesNote.textContent = note;
    setHidden(els.wcFilesNote, !note);
  }

  // ----- the question (sample frame 1) -----
  function openFilesAsk() {
    if (st.running || st.waiting || st.checking || st.filing || !st.wc) return;
    const fr = st.wc.fileRepair || {};
    if (fr.available !== true || !fr.ask || !st.wc.checkId || els.wcFiles.disabled) return;
    if (customerView()) { toast(NOT_IN_CUSTOMER_VIEW_FILES, true); return; }
    const a = fr.ask;
    if (str(a.title)) els.wfAskTitle.textContent = a.title;
    els.wfAskMsg.textContent = str(a.message);
    if (str(a.tick)) els.wfAskTickText.textContent = a.tick;
    if (str(a.tickSmall)) els.wfAskTickSmall.textContent = a.tickSmall;
    els.wfAskIso.textContent = str(a.isoLine);
    setHidden(els.wfAskIso, !str(a.isoLine));
    els.wfAskWarnText.textContent = str(a.warn);
    setHidden(els.wfAskWarn, !str(a.warn));
    els.wfAskBlText.textContent = str(a.bitlocker);
    setHidden(els.wfAskBl, !str(a.bitlocker));
    if (str(a.cancel)) els.wfAskCancel.textContent = a.cancel;
    if (str(a.ok)) els.wfAskGo.textContent = a.ok;
    els.wfAskTick.checked = false;
    els.wfAskGo.disabled = true;
    setHidden(els.wfAsk, false);
    // Cancel has the focus (the box must be ticked on purpose).
    focusEl(els.wfAskCancel);
  }
  function closeFilesAsk() {
    if (els.wfAsk.hidden) return;
    setHidden(els.wfAsk, true);
    focusEl(els.wcFiles);
  }
  function filesAskGo() {
    if (els.wfAsk.hidden || !els.wfAskTick.checked || els.wfAskGo.disabled) return;
    setHidden(els.wfAsk, true);
    if (customerView()) { toast(NOT_IN_CUSTOMER_VIEW_FILES, true); focusEl(els.wcFiles); return; }
    startFiles();
  }

  // ----- progress (sample frame 2) -----
  function wfBuild() {
    clear(els.wfProg);
    st.wfSteps = WF_STEPS.map((w) => {
      const li = el('li', 'br-wait');
      const dot = el('span', 'br-st br-st--wait'); dot.setAttribute('aria-hidden', 'true');
      const txt = el('span', null, w.wait);
      const small = el('small', 'br-wf-still');
      small.hidden = true;
      li.append(dot, txt, small);
      els.wfProg.appendChild(li);
      return { id: w.id, wait: w.wait, now: w.now, done: w.done, li, dot, txt, small, t0: 0, started: false, settled: false };
    });
    st.wfCurrent = -1;
  }
  function wfSmall(s, text) {
    s.small.textContent = text || '';
    s.small.hidden = !text;
  }
  function wfTime(s) {
    const secs = Math.max(1, Math.round((Date.now() - s.t0) / 1000));
    return secs < 120 ? secs + ' s' : Math.round(secs / 60) + ' min';
  }
  // state: 'now' | 'done' | 'wait'
  function wfMark(i, state) {
    const s = st.wfSteps[i]; if (!s) return;
    s.li.className = state === 'wait' ? 'br-wait' : '';
    s.dot.className = 'br-st br-st--' + state;
    s.dot.textContent = state === 'done' ? '✓' : '';
    s.txt.textContent = state === 'now' ? s.now + '…' : (state === 'done' ? s.done : s.wait);
    if (state === 'done') { s.settled = true; wfSmall(s, s.t0 ? wfTime(s) : ''); }
    if (state === 'wait') wfSmall(s, '');
  }
  // Stop is about to be disabled: if it has the keyboard focus, the focus moves to
  // the line beside it (and that line is read out), so a keyboard or screen-reader
  // user is not dropped to the top of the page (review E2E-3).
  function wfFocusOffStop(note) {
    if (document.activeElement !== els.wfStop) return;
    els.wfStopNote.setAttribute('tabindex', '-1');
    try { els.wfStopNote.focus(); } catch { /* ignore */ }
    if (note) els.wfLive.textContent = note;
  }
  function setStop(mode) {
    const m = WF_STOP[mode];
    if (!m) return;
    if (m.off) wfFocusOffStop(m.note);
    st.wfStopMode = mode;
    els.wfStop.textContent = m.label;
    els.wfStop.disabled = m.off;
    els.wfStopNote.textContent = m.note;
    const long = mode === 'after-step';
    els.wfStopRow.className = 'br-row' + (long ? ' br-row--top' : '');
    els.wfStopNote.className = 'br-note' + (long ? ' br-grow' : '');
  }
  function wfStopAskedView() {
    wfFocusOffStop(WF_STOP_ASKED);
    els.wfStop.textContent = WF_STOP['after-step'].label;
    els.wfStop.disabled = true;
    els.wfStopNote.textContent = WF_STOP_ASKED;
    els.wfStopRow.className = 'br-row';
    els.wfStopNote.className = 'br-note';
  }
  function wfProgress(p) {
    const i = st.wfSteps.findIndex((s) => s.id === p.step);
    if (i < 0) return;
    if (i !== st.wfCurrent) {
      // A step is ticked, with its time, when the next one starts.
      for (let k = 0; k < i; k++) { const s = st.wfSteps[k]; if (s.started && !s.settled) wfMark(k, 'done'); }
      st.wfCurrent = i;
      const s = st.wfSteps[i];
      s.started = true; s.t0 = Date.now();
      wfMark(i, 'now');
      els.wfLive.textContent = s.now;
      // The tidy-up came after DISM without SFC starting: SFC was skipped.
      const sfc = st.wfSteps.find((x) => x.id === 'sfc'); const dism = st.wfSteps.find((x) => x.id === 'dism');
      if (s.id === 'tidy' && sfc && !sfc.started && dism && dism.started) wfSmall(sfc, 'Skipped');
      if (window.TMActivity) window.TMActivity.update('bootrepair:files', s.now);
    }
    // "Still working: 23 min, 41%" under the step that is running (every 30 seconds).
    const mins = Number(p.mins); const pct = Number(p.pct);
    if (Number.isInteger(mins) && mins >= 0 && mins <= 999) {
      wfSmall(st.wfSteps[i], 'Still working: ' + mins + ' min' + (Number.isInteger(pct) && pct >= 0 && pct <= 100 ? ', ' + pct + '%' : ''));
    }
    // During SFC and the tidy-up it is too late, whatever was asked before (review E2E-5).
    if (p.stop === 'none') { st.wfStopping = false; setStop('none'); }
    else if (st.wfStopAsked) wfStopAskedView();
    // Stop reached main just before the disk started to change: the engine still
    // finishes DISM and skips SFC, so this is the stop-after-this-step state (review N2).
    else if (st.wfStopping && p.stop === 'after-step') { st.wfStopAsked = true; wfStopAskedView(); }
    else if (!st.wfStopping) setStop(p.stop);
  }

  async function startFiles() {
    const b = api(); const wc = st.wc;
    if (!b || typeof b.repairFiles !== 'function' || !wc || !wc.checkId) return;
    if (st.running || st.waiting || st.checking || st.filing) return;
    st.filing = true; st.wfStopAsked = false; st.wfStopping = false; st.wf = null;
    busyButtons();
    hideError();
    const L = letterOf(st.pick);
    els.wfTitle.textContent = 'Repairing Windows files for ' + (str(wc.versions && wc.versions.customer) || winShort(st.pick)) + (L ? ' on ' + L + ':' : '');
    wfBuild();
    setStop('now');
    els.wfLive.textContent = '';
    setHidden(els.wcProgCard, true); setHidden(els.wcVerdict, true); setHidden(els.wcFinds, true);
    setHidden(els.wcNext, true); setHidden(els.wcActions, true); setHidden(els.wfResult, true);
    setHidden(els.wfProgCard, false);
    show('wc');
    focusEl(els.wfTitle);
    if (window.TMActivity) window.TMActivity.start('bootrepair:files', 'Boot repair: repairing Windows files', 'bootrepair');
    let r;
    try { r = await b.repairFiles(wc.checkId); } catch { r = null; }
    if (!r || typeof r !== 'object') r = { ok: false, code: 'files-lost', error: WF_LOST, checkUsed: true };
    if (window.TMActivity) window.TMActivity.end('bootrepair:files');
    st.filing = false; st.wfStopping = false;
    busyButtons();
    if (r.ok && r.data && r.data.card) {
      wc.checkId = '';
      st.wf = r.data;
      renderFiles(r.data);
      return;
    }
    // Refused, cancelled, or nothing came back: the check's result again.
    setHidden(els.wfProgCard, true);
    // A used or out-of-date check id can't be used again: Look again first.
    if (r.checkUsed || r.code === 'no-check' || (r.ok && !(r.data && r.data.card))) wc.checkId = '';
    renderCheck(wc);
    if (r.cancelled && !r.checkUsed && !r.stopped) {
      // Cancelled in main's own dialog: nothing was started.
      toast('Nothing was changed.');
      focusEl(els.wcFiles.disabled ? els.wcNote : els.wcFiles);
      return;
    }
    const lost = r.code === 'files-lost' || !r.error;
    // Stop pressed before anything was changed (review E2E-6): it was stopped, not refused.
    showWarn(lost ? WF_LOST_TITLE : (r.code === 'cancelled' ? WF_STOPPED : WF_NOT_STARTED), str(r.error) || WF_LOST);
    focusEl(els.error);
  }

  async function stopFiles() {
    const b = api(); if (!b || !st.filing || els.wfStop.disabled) return;
    wfFocusOffStop('');
    els.wfStop.disabled = true;
    st.wfStopping = true;
    let r; try { r = await b.cancel(); } catch { r = { ok: false, error: 'The stop request could not be passed on. Wait for the repair to finish.' }; }
    if (!st.filing) return;
    if (!r || !r.ok) {
      st.wfStopping = false;
      toast(str(r && r.error) || 'The stop request could not be passed on.', true);
      setStop(st.wfStopMode);
      return;
    }
    const d = r.data || {};
    // The final result always comes from the repair itself, never from this reply.
    if (d.afterStep) { st.wfStopAsked = true; wfStopAskedView(); els.wfLive.textContent = WF_STOP_ASKED; }
    else if (d.tooLate) { st.wfStopping = false; setStop('none'); els.wfLive.textContent = WF_STOP.none.note; }
    else if (d.cancelled) { els.wfStop.disabled = true; els.wfStopNote.textContent = 'Stopping…'; els.wfLive.textContent = 'Stopping…'; }
    else { st.wfStopping = false; setStop(st.wfStopMode); }
  }

  // The refusal in the screen's message line (sample frame 3, last box).
  function showWarn(title, msg) {
    clear(els.error);
    els.error.className = 'br-state br-state--warn br-wf-refused';
    els.error.appendChild(el('b', null, title));
    els.error.appendChild(el('span', null, msg));
    setHidden(els.error, false);
  }

  // ----- the result card (sample frames 3 and 4) -----
  function wfRow(row) {
    const r = row && typeof row === 'object' ? row : {};
    const item = el('div', 'br-find'); item.setAttribute('role', 'listitem');
    item.appendChild(el('span', 'br-find__name', str(r.name)));
    const txt = el('span', 'br-find__text', str(r.text));
    if (str(r.small)) txt.appendChild(el('small', null, r.small));
    item.appendChild(txt);
    const pl = Array.isArray(r.pill) ? r.pill : [];
    if (str(pl[0])) {
      const cell = el('span', 'br-find__pill');
      cell.appendChild(pill([pl[0], WF_TONES.includes(pl[1]) ? pl[1] : 'flat']));
      item.appendChild(cell);
    }
    return item;
  }
  function renderFiles(d) {
    const c = d.card || {};
    setHidden(els.wfProgCard, true);
    els.wfVerdict.className = 'br-result br-result--' + (c.tone === 'ok' ? 'ok' : 'warn');
    els.wfHead.textContent = str(c.headline) || 'Windows file repair did not finish';
    els.wfSub.textContent = str(c.sub);
    setHidden(els.wfSub, !str(c.sub));
    clear(els.wfList);
    (Array.isArray(c.rows) ? c.rows : []).forEach((row) => els.wfList.appendChild(wfRow(row)));
    els.wfIso.textContent = str(c.isoLine);
    setHidden(els.wfIso, !str(c.isoLine));
    els.wfNextText.textContent = str(c.next);
    setHidden(els.wfNext, !str(c.next));
    setHidden(els.wfAgain, c.again !== true);
    const t = d.tail || {};
    const said = [str(t.dism), str(t.sfc)].filter(Boolean).join('\n\n');
    els.wfSaidBox.textContent = said;
    setHidden(els.wfSaidBox, true);
    els.wfSaid.setAttribute('aria-expanded', 'false');
    setHidden(els.wfSaid, !said);
    els.wfNote.disabled = !d.noteLines;
    setHidden(els.wfResult, false);
    show('wc');
    try { els.wfVerdict.focus(); } catch { /* ignore */ }
  }
  function toggleSaid() {
    const open = els.wfSaidBox.hidden;
    setHidden(els.wfSaidBox, !open);
    els.wfSaid.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // The ticket note (sample frame 5): main's sentences, every value escaped, sent
  // only on the button. The tools' own words are never part of it.
  function wfNoteHtml() {
    const d = st.wf;
    if (!d || !d.noteLines) return '';
    const esc = window.tmEsc || ((s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
    const n = d.noteLines;
    const when = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    const out = ['<p><strong>TM Toolset — Windows file repair</strong><br>' + esc(when) + '</p>'];
    out.push('<p>' + esc(str(n.opening)) + '</p>');
    const rows = (Array.isArray(n.rows) ? n.rows : []).filter((r) => r && str(r.label) && str(r.text));
    if (rows.length) out.push('<ul>' + rows.map((r) => '<li>' + esc(r.label) + ': ' + esc(r.text) + '</li>').join('') + '</ul>');
    out.push('<p>' + esc(str(n.closing)) + '</p>');
    return out.join('');
  }
  function wfPostNote(btn) {
    if (!window.tmSyncroPost) { toast('Syncro notes are not available in this copy of TM Toolset.', true); return; }
    const html = wfNoteHtml();
    if (!html) return;
    window.tmSyncroPost(btn, 'TM Toolset — Windows file repair', html);
  }

  // ---------- Syncro note (only when the technician presses the button) ----------
  function noteHtml() {
    const l = st.last; const e = st.pick;
    if (!l || !l.ok || !e) return '';
    const esc = window.tmEsc || ((s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const d = l.data || {};
    const when = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    const where = st.scan && st.scan.mode === 'rescue' ? 'from a rescue system on the customer\'s PC' : 'on the bench, with the drive connected to a bench PC';
    const out = ['<p><strong>TM Toolset — Boot repair</strong><br>' + esc(when) + '</p>'];
    out.push('<p>' + (d.formatted ? 'Formatted the boot partition and rebuilt' : 'Rebuilt') + ' the Windows boot files for ' + esc(winName(e)) + ' on ' + esc(driveName(e)) + ' (' + esc(st.mode === 'fresh' ? 'with a fresh boot menu, ' : '') + esc(where) + '). Boot partition: ' + esc(onWindows(e) ? 'none separate (boot files on the Windows partition)' : (e.firmware === 'BIOS' ? 'active partition' : 'EFI') + (bootSizeText(e) ? ', ' + bootSizeText(e) : '')) + '.</p>');
    const checks = Array.isArray(d.checks) ? d.checks : [];
    if (checks.length) out.push('<p>Checks:<br>' + checks.map((c) => (c.ok ? '✓ ' : '✗ ') + esc(c.text)).join('<br>') + '</p>');
    if (d.backup) out.push('<p>The old boot files were copied to the TM Toolset stick first (' + esc(plural(Number(d.backup.files) || 0, 'file', 'files')) + ').</p>');
    // The health the start confirmation used (main sends it back), else the install's.
    const hn = healthNote(d.health && typeof d.health === 'object' ? d.health : effHealth(e));
    const smartUsed = !!(st.runHint && st.runHint.state !== 'unknown');
    if (hn) out.push('<p>Drive health (' + (smartUsed ? 'Drive Health and Windows\' own check' : 'as Windows reads it') + '): ' + esc(hn) + '</p>');
    out.push('<p>Windows recovery: ' + esc(d.recovery === 'recovery-linked' ? 'still linked to this Windows.' : 'may not be linked any more. ' + RECOVERY_NEXT) + '</p>');
    const warns = (Array.isArray(d.warnings) ? d.warnings : []).filter((w) => w && w.text);
    if (warns.length) out.push('<p>Notes:<br>' + warns.map((w) => esc(w.text)).join('<br>') + '</p>');
    return out.join('');
  }
  function postNote(btn) {
    if (!window.tmSyncroPost) { toast('Syncro notes are not available in this copy of TM Toolset.', true); return; }
    window.tmSyncroPost(btn, 'TM Toolset — Boot repair', noteHtml());
  }

  // ---------- start-up ----------
  window.addEventListener('DOMContentLoaded', () => {
    const ids = {
      scan: 'brScan', lead: 'brLead', intro: 'brIntro', mode: 'brMode', modeBench: 'brModeBench', modeRescue: 'brModeRescue', modeTitle: 'brModeTitle', modeText: 'brModeText',
      status: 'brStatus', statusText: 'brStatusText', error: 'brError',
      drvResult: 'brDrvResult', drvResultHead: 'brDrvResultHead', drvResultText: 'brDrvResultText', drvCard: 'brDrvCard', drvGo: 'brDrvGo', drvNote: 'brDrvNote', drvMore: 'brDrvMore', drvLink: 'brDrvLink', drvMoreNote: 'brDrvMoreNote',
      pickView: 'brPick', cands: 'brCands', candsLabel: 'brCandsLabel', protCap: 'brProtCap', prot: 'brProt', skipped: 'brSkipped', next: 'brNext',
      planView: 'brPlan', planTitle: 'brPlanTitle', planSub: 'brPlanSub', steps: 'brSteps', planWarn: 'brPlanWarn', cmdToggle: 'brCmdToggle', cmdArrow: 'brCmdArrow', cmdWord: 'brCmdWord', cmdBox: 'brCmdBox', cmds: 'brCmds',
      certRow: 'brCertRow', cert: 'brCert', certNote: 'brCertNote', planNote: 'brPlanNote', back: 'brBack', fresh: 'brFresh', go: 'brGo',
      runView: 'brRun', progCard: 'brProgCard', prog: 'brProg', live: 'brLive', cancel: 'brCancel', cancelNote: 'brCancelNote', result: 'brResult',
      fmt: 'brFormat', fmtText: 'brFmtText', fmtLabel: 'brFmtLabel', fmtInput: 'brFmtInput', fmtCancel: 'brFmtCancel', fmtGo: 'brFmtGo',
      wcOffer: 'brWcOffer', wcNew: 'brWcNew', wcGo: 'brWcGo', wcView: 'brWc', wcProgCard: 'brWcProgCard', wcTitle: 'brWcTitle', wcProg: 'brWcProg', wcLive: 'brWcLive',
      wcStopNote: 'brWcStopNote', wcStop: 'brWcStop', wcVerdict: 'brWcVerdict', wcHead: 'brWcHead', wcHeadSub: 'brWcHeadSub', wcFinds: 'brWcFinds', wcFindsHead: 'brWcFindsHead',
      wcSub: 'brWcSub', wcLegend: 'brWcLegend', wcStopped: 'brWcStopped', wcList: 'brWcList', wcNext: 'brWcNext', wcSteps: 'brWcSteps', wcActions: 'brWcActions', wcNote: 'brWcNote', wcRepair: 'brWcRepair', wcAnyway: 'brWcAnyway',
      wcFilesWrap: 'brWcFilesWrap', wcFiles: 'brWcFiles', wcFilesNote: 'brWcFilesNote',
      wfProgCard: 'brWfProgCard', wfTitle: 'brWfTitle', wfProg: 'brWfProg', wfLive: 'brWfLive', wfStopRow: 'brWfStopRow', wfStop: 'brWfStop', wfStopNote: 'brWfStopNote',
      wfResult: 'brWfResult', wfVerdict: 'brWfVerdict', wfHead: 'brWfHead', wfSub: 'brWfSub', wfList: 'brWfList', wfIso: 'brWfIso', wfNext: 'brWfNext', wfNextText: 'brWfNextText',
      wfNote: 'brWfNote', wfSaid: 'brWfSaid', wfSaidBox: 'brWfSaidBox', wfAgain: 'brWfAgain',
      wfAsk: 'brWfAsk', wfAskTitle: 'brWfAskTitle', wfAskMsg: 'brWfAskMsg', wfAskTick: 'brWfAskTick', wfAskTickText: 'brWfAskTickText', wfAskTickSmall: 'brWfAskTickSmall', wfAskIso: 'brWfAskIso',
      wfAskWarn: 'brWfAskWarn', wfAskWarnText: 'brWfAskWarnText', wfAskBl: 'brWfAskBl', wfAskBlText: 'brWfAskBlText', wfAskCancel: 'brWfAskCancel', wfAskGo: 'brWfAskGo',
    };
    for (const k of Object.keys(ids)) els[k] = $(ids[k]);
    if (!els.scan || !els.cands) return;
    // A line under the typed box for a refused phrase (added here so the HTML stays as drawn).
    els.fmtErr = el('p', 'br-note'); els.fmtErr.setAttribute('role', 'alert'); els.fmtErr.hidden = true;
    els.fmtInput.parentNode.insertAdjacentElement('afterend', els.fmtErr);
    // Focus goes to the progress list when a run starts; the lead line is read out after each look.
    els.prog.tabIndex = -1;
    els.lead.setAttribute('aria-live', 'polite');
    // The line beside Repair is read out too: Start can wait up to a minute for the
    // drive's health with the buttons disabled, and that line says why.
    els.planNote.setAttribute('aria-live', 'polite');

    els.scan.addEventListener('click', doScan);
    if (els.drvGo) els.drvGo.addEventListener('click', loadDrivers);
    if (els.drvLink) els.drvLink.addEventListener('click', loadDrivers);
    els.next.addEventListener('click', doPlan);
    els.back.addEventListener('click', () => { if (!st.running) { hideError(); show('pick'); focusPick(); } });
    els.go.addEventListener('click', () => { const o = (st.plan && st.plan.options) || {}; if (o.canRepair) startRun('repair'); else if (o.canFormat) openFormat(); });
    els.fresh.addEventListener('click', () => startRun('fresh'));
    els.cert.addEventListener('change', changeCert);
    els.cmdToggle.addEventListener('click', () => setCmdOpen(els.cmdToggle.getAttribute('aria-expanded') !== 'true', true));
    let open = true; try { open = localStorage.getItem('tmBootRepairCmds') !== '0'; } catch { /* ignore */ }
    setCmdOpen(open);
    els.cancel.addEventListener('click', async () => {
      const b = api(); if (!b || !st.running) return;
      els.cancel.disabled = true;
      let r; try { r = await b.cancel(); } catch { r = { ok: false, error: 'The stop request could not be passed on. Wait for the repair to finish.' }; }
      if (!r || !r.ok) { toast((r && r.error) || 'The stop request could not be passed on.', true); els.cancel.disabled = false; return; }
      const d = r.data || {};
      // The final result always comes from the repair itself, never from this reply.
      if (d.tooLate) els.cancelNote.textContent = d.message || 'Too late to stop safely. Wait a few seconds.';
      else if (d.cancelled) els.cancelNote.textContent = 'Stopping at the next safe point…';
    });
    els.fmtInput.addEventListener('input', () => { setHidden(els.fmtErr, true); els.fmtGo.disabled = st.running || !phraseOk(els.fmtInput.value, st.escalate && st.escalate.formatPhrase); });
    els.fmtInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !els.fmtGo.disabled) startRun('format'); });
    els.fmt.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !st.running) { ev.preventDefault(); closeFormat(); } });
    els.fmtGo.addEventListener('click', () => startRun('format'));
    els.fmtCancel.addEventListener('click', () => { if (!st.running) closeFormat(); });
    if (els.wcGo) {
      els.wcGo.addEventListener('click', startCheck);
      els.wcStop.addEventListener('click', stopCheck);
      els.wcNote.addEventListener('click', () => wcPostNote(els.wcNote));
      els.wcRepair.addEventListener('click', repairFromCheck);
      els.wcAnyway.addEventListener('click', repairFromCheck);
      // NEW beside the offer until the check has been run once.
      let wcSeenOnce = false; try { wcSeenOnce = localStorage.getItem(WC_SEEN) === '1'; } catch { /* ignore */ }
      setHidden(els.wcNew, wcSeenOnce);
    }
    if (els.wcFiles && els.wfAsk) {
      // Repair Windows files: the button under the check, the question, Stop and the result card.
      els.error.tabIndex = -1;   // focus goes to a refusal in the message line
      els.wcFiles.addEventListener('click', openFilesAsk);
      els.wfAskTick.addEventListener('change', () => { els.wfAskGo.disabled = !els.wfAskTick.checked; });
      els.wfAskGo.addEventListener('click', filesAskGo);
      els.wfAskCancel.addEventListener('click', closeFilesAsk);
      // A held Enter (from the button that opened the question) never answers it.
      els.wfAsk.addEventListener('keydown', (ev) => { if (ev.repeat && (ev.key === 'Enter' || ev.key === ' ')) ev.preventDefault(); }, true);
      if (window.tmModal) window.tmModal.attach(els.wfAsk, closeFilesAsk);
      els.wfStop.addEventListener('click', stopFiles);
      els.wfNote.addEventListener('click', () => wfPostNote(els.wfNote));
      els.wfSaid.addEventListener('click', toggleSaid);
    }
    if (window.bootRepair && typeof window.bootRepair.onProgress === 'function') window.bootRepair.onProgress(onProgress);

    // NEW in the menu until the screen has been opened once.
    const nn = $('brNavNew');
    const tab = document.querySelector('.tab[data-tab="bootrepair"]');
    let seen = false; try { seen = localStorage.getItem('tmBootRepairSeen') === '1'; } catch { /* ignore */ }
    if (nn && !seen) nn.hidden = false;
    if (tab) tab.addEventListener('click', () => { if (nn) nn.hidden = true; try { localStorage.setItem('tmBootRepairSeen', '1'); } catch { /* ignore */ } });
  });
})();
