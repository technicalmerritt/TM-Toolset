'use strict';

// Backup tab, Restore files: copies a file backup from the workshop NAS back
// onto this PC in four steps: pick the backup, choose the accounts and
// folders, check this PC (nothing copied), then copy and count.
//
// The page only says which backup (an id from main's list), which folders
// (labels from the backup's own manifest) and which account on this PC each
// old account goes to. Main builds every path. Nothing on this PC is deleted
// and a file that is newer on this PC is never replaced.
//
// PRIVACY: account names, folder names and file names are shown on screen
// only, always as text. The ticket note gives counts.
(function () {
  const els = {};
  const S = {
    step: 1,
    ticket: '',        // the ticket number the list is for
    rows: [],          // file backups (and images) for that ticket
    preset: null,      // a row picked from Stored backups
    picked: '',        // id of the chosen backup
    thisPc: '',
    loading: false,
    listError: '',
    accounts: null,    // { accounts, freeBytes }
    map: {},           // old account -> account on this PC
    ticks: new Set(),  // manifest labels ticked
    touched: false,    // the ticks were set for this backup
    scan: false,
    check: null,       // last check result
    checking: false,
    keepOlder: false,
    copying: false,
    result: null,
    log: [],
    progress: { done: 0, current: '' },
  };
  const MAIN = ['Desktop', 'Documents', 'Pictures', 'Downloads', 'Videos', 'Music', 'Favorites', 'Links', 'Contacts', 'Saved Games'];
  const BROWSER = ['Chrome profile', 'Edge profile', 'Firefox profiles'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  function toast(msg) {
    const t = $('#toast'); if (!t) return;
    t.textContent = msg; t.classList.add('toast--show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('toast--show'), 3600);
  }
  function fmt(bytes) {
    const b = Number(bytes);
    if (!isFinite(b) || b <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
  }
  function n0(v) { return Number(v || 0).toLocaleString('en-GB'); }
  function plural(n, one, many) { return n0(n) + ' ' + (Number(n) === 1 ? one : (many || one + 's')); }
  function ukDay(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : ''; }
  function shortDay(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] : ''; }
  function hm(iso) { const m = /T(\d{2}):(\d{2})/.exec(String(iso || '')); return m ? m[1] + ':' + m[2] : ''; }
  function currentTicket() { return (window.activeTicket && window.activeTicket.get) ? window.activeTicket.get() : null; }
  function picked() { return S.rows.find((r) => r.id === S.picked) || null; }
  function split(label) { const i = String(label).indexOf(' \\ '); return i > 0 ? { prof: label.slice(0, i), name: label.slice(i + 3) } : null; }
  // A newer file comes back as "alex\Documents → alexr\Documents\Budget.xlsx"
  // (the folder pair, then the file). The screen shows where it is on this PC.
  function onThisPc(name) { const s = String(name); const i = s.indexOf(' \u2192 '); return i >= 0 ? s.slice(i + 3) : s; }
  function focusHead() { setTimeout(() => { const h = els.host && els.host.querySelector('h3'); if (h) { h.tabIndex = -1; h.focus(); } }, 20); }

  // ---------- step 1: the backups for the ticket ----------
  async function loadFor(number) {
    S.ticket = String(number || '');
    S.rows = []; S.listError = ''; S.preset = null;
    if (!S.ticket) { render(); return; }
    S.loading = true; render();
    try {
      const res = await window.backup.navStoredFor({ ticketNumber: S.ticket });
      const d = res && res.ok ? res.data : null;
      if (!d) S.listError = (res && res.error) || 'The backups could not be read from the NAS.';
      else if (!d.configured) S.listError = 'No NAS is set up yet. Open One-Click Backup and choose “Edit target…”.';
      else if (!d.reachable) S.listError = 'The NAS couldn’t be reached. ' + (d.error || '') + ' Check the NAS is on and this PC is on the workshop network, then try again.';
      else { S.rows = d.rows; S.thisPc = d.thisPc || ''; }
    } catch (e) { S.listError = (e && e.message) || String(e); }
    S.loading = false;
    const files = S.rows.filter((r) => r.kind === 'Files' && r.hasManifest);
    if (!files.some((r) => r.id === S.picked)) {
      const sorted = files.slice().sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
      const first = sorted.find((r) => r.complete) || sorted[0];
      S.picked = first ? first.id : '';
      S.touched = false;
    }
    render();
  }
  function runsText(r) {
    const runs = r.runs || [];
    const word = (x) => (x.status === 'complete' || x.status === 'finished') ? 'finished' : 'stopped';
    const dur = (x) => {
      const a = Date.parse(x.startedAt), b = Date.parse(x.finishedAt);
      if (!isFinite(a) || !isFinite(b) || b <= a) return '';
      const mins = Math.round((b - a) / 60000);
      return ' after ' + (mins >= 60 ? Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min' : mins + ' min');
    };
    const failed = Number(r.failedFiles) || 0;
    const tail = failed ? ' · ' + plural(failed, 'file') + ' couldn’t be read' : '';
    if (runs.length <= 1) return '1, ' + (runs[0] && word(runs[0]) === 'finished' ? 'finished' : 'stopped part-way') + tail;
    const ord = ['first', 'second', 'third', 'fourth', 'fifth'];
    return runs.length + ': ' + runs.map((x, i) => (i < ord.length ? 'the ' + ord[i] : 'run ' + (i + 1)) + ' ' + word(x) + (word(x) === 'stopped' ? dur(x) : '')).join(', ') + tail;
  }
  function accountsOf(r) { return Array.from(new Set((r.items || []).map((it) => (split(it.item) || {}).prof).filter(Boolean))); }
  function badges(r) {
    const w = el('div', 'bk-marks bk-cardmarks');
    if (r.marks.includes('infected')) w.appendChild(el('span', 'bk-badge bk-badge--bad', 'May be infected'));
    if (r.complete) w.appendChild(el('span', 'bk-badge bk-badge--ok', 'Complete'));
    else w.appendChild(el('span', 'bk-badge bk-badge--amber', 'Not complete'));
    if (r.runCount > 1) w.appendChild(el('span', 'bk-badge bk-badge--sys', plural(r.runCount, 'run')));
    return w;
  }
  function dlRow(dl, k, v, mono) { dl.appendChild(el('dt', null, k)); dl.appendChild(el('dd', mono ? 'bk-pathtext' : null, v)); }
  function renderStep1(host) {
    const head = el('div', 'bk-stored__head');
    const txt = el('div', 'bk-stored__text');
    txt.appendChild(el('h3', null, 'Restore files from a NAS backup'));
    txt.appendChild(el('p', 'muted', S.ticket ? 'File backups for ticket #' + S.ticket + '. The backup on the NAS isn’t changed: files are only copied from it.'
      : (S.preset ? 'The backup you picked in Stored backups. The backup on the NAS isn’t changed: files are only copied from it.' : 'Load a ticket in the top bar to see its file backups, or use another ticket number.')));
    head.appendChild(txt);
    const other = btn('btn btn--ghost', 'Use another ticket…');
    other.id = 'rfOtherTicket';
    other.addEventListener('click', async () => {
      const v = await window.tmPrompt({ title: 'Use another ticket', message: 'Type the ticket number the backup was taken under.', placeholder: 'Ticket number' });
      if (v == null) return;
      const num = String(v).replace(/^#/, '').trim();
      if (!/^\d{1,12}$/.test(num)) { toast('Type a ticket number (digits only).'); return; }
      loadFor(num);
    });
    head.appendChild(other);
    host.appendChild(head);
    if (S.loading) {
      const st = el('div', 'scan-status'); st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
      const sp = el('div', 'spinner'); sp.setAttribute('aria-hidden', 'true');
      st.append(sp, el('p', 'muted', 'Reading the backups on the NAS…'));
      host.appendChild(st);
      return;
    }
    if (S.listError) { const e = el('div', 'scan-error'); e.setAttribute('role', 'alert'); e.appendChild(el('p', null, S.listError)); host.appendChild(e); return; }
    const files = S.rows.filter((r) => r.kind === 'Files').sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
    const images = S.rows.filter((r) => r.kind === 'Image');
    if ((S.ticket || S.preset) && !files.length) host.appendChild(el('p', 'muted', S.ticket ? 'There are no file backups for ticket #' + S.ticket + ' on the NAS.' : 'That backup isn’t on the NAS any more.'));
    const group = el('div', 'bk-cards');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'File backups');
    for (const r of files) {
      const lab = el('label', 'bk-mode bk-card' + (r.id === S.picked ? ' bk-card--on' : '') + (!r.hasManifest ? ' bk-card--off' : ''));
      const radio = el('input'); radio.type = 'radio'; radio.name = 'rfBackup'; radio.value = r.id; radio.checked = r.id === S.picked; radio.disabled = !r.hasManifest;
      radio.addEventListener('change', () => { if (radio.checked) { S.picked = r.id; S.touched = false; S.check = null; S.result = null; render(); const x = els.host.querySelector('input[name="rfBackup"]:checked'); if (x) x.focus(); } });
      lab.appendChild(radio);
      const body = el('div', 'bk-mode__body');
      const top = el('div', 'bk-card__top');
      top.appendChild(el('h4', null, 'Files from ' + r.pc + ', started ' + ukDay(r.takenAt) + (hm(r.startedAt) ? ' at ' + hm(r.startedAt) : '')));
      top.appendChild(badges(r));
      body.appendChild(top);
      const dl = el('dl', 'bk-dl');
      if (r.id === S.picked) dlRow(dl, 'Folder', r.jobFolder + '\\' + r.pc + '\\Files\\' + r.stamp, true);
      if (r.hasManifest) dlRow(dl, 'In the backup', plural(r.files, 'file') + ', ' + fmt(r.bytes) + ' · accounts: ' + accountsOf(r).join(', '));
      else dlRow(dl, 'In the backup', 'Not known: this backup has no manifest, so Restore files can’t tell what is in it. Copy the folders by hand from the NAS.');
      dlRow(dl, 'Runs', runsText(r));
      if (r.id === S.picked) dlRow(dl, 'Delete by', ukDay(r.deleteAfter));
      body.appendChild(dl);
      lab.appendChild(body);
      group.appendChild(lab);
    }
    host.appendChild(group);
    const p = picked();
    if (p && (p.runs || []).length) {
      const det = el('details', 'bk-runs');
      det.open = S.runsOpen !== false; // open as drawn, until it is closed
      det.addEventListener('toggle', () => { S.runsOpen = det.open; });
      det.appendChild(el('summary', null, 'Runs of the backup you picked'));
      const box = el('div', 'bk-runs__list');
      p.runs.forEach((x, i) => {
        const line = el('div');
        line.appendChild(el('b', null, 'Run ' + (i + 1)));
        const when = shortDay(x.startedAt) + (hm(x.startedAt) ? ', ' + hm(x.startedAt) : '') + (hm(x.finishedAt) ? ' to ' + hm(x.finishedAt) : '');
        line.appendChild(el('span', null, [when, x.gentle ? 'gentle mode' : '', (x.status === 'complete' || x.status === 'finished') ? 'finished' : 'stopped'].filter(Boolean).join(' · ')));
        const counts = [];
        if (x.copiedFiles != null) counts.push(n0(x.copiedFiles) + ' copied');
        if (x.skippedFiles) counts.push(n0(x.skippedFiles) + ' already there');
        line.appendChild(el('span', 'r', counts.join(', ')));
        box.appendChild(line);
      });
      det.appendChild(box);
      host.appendChild(det);
    }
    if (images.length) {
      host.appendChild(el('h4', 'job-group', 'Not offered here'));
      for (const im of images) {
        host.appendChild(el('p', 'bk-notoffered', 'Full image, ' + ukDay(im.takenAt) + (im.bytes != null ? ' (' + fmt(im.bytes) + ')' : '') + '. An image is restored from the Windows recovery screen: see Restore & Clone.'));
      }
    }
    const foot = el('div', 'bk-foot');
    foot.appendChild(el('span', 'muted', 'A backup that isn’t complete can still be restored. It says so here and on the result.'));
    const next = btn('btn btn--primary', 'Next: choose what to restore');
    next.id = 'rfNext1';
    next.disabled = !p || !p.hasManifest;
    next.addEventListener('click', () => go(2));
    foot.appendChild(next);
    host.appendChild(foot);
  }

  // ---------- step 2: accounts and folders ----------
  function folderKind(name) {
    if (MAIN.includes(name)) return 'main';
    if (/^OneDrive/.test(name)) return 'onedrive';
    if (name === 'Outlook (local store)') return 'outlook';
    if (name === 'Outlook Files') return 'outlookfiles';
    if (BROWSER.includes(name)) return 'browser';
    return 'other';
  }
  function defaultTicks(r) {
    S.ticks = new Set();
    for (const it of r.items) {
      const p = split(it.item); if (!p) continue;
      const k = folderKind(p.name);
      if (k === 'main' || k === 'outlookfiles') {
        if (r.infected && p.name === 'Downloads') continue;
        S.ticks.add(it.item);
      }
    }
    S.scan = !!r.infected;
    S.touched = true;
  }
  function defaultMap(r) {
    const acc = (S.accounts && S.accounts.accounts) || [];
    const signed = acc.find((a) => a.signedIn);
    for (const prof of accountsOf(r)) {
      if (prof === 'Public') { S.map[prof] = 'Public'; continue; }
      if (S.map[prof] && acc.some((a) => a.name === S.map[prof])) continue;
      const same = acc.find((a) => a.name.toLowerCase() === prof.toLowerCase());
      S.map[prof] = (same || signed || acc[0] || { name: '' }).name;
    }
  }
  // Outlook Files comes back inside Documents when that is ticked.
  function insideDocs(prof) { return S.ticks.has(prof + ' \\ Documents'); }
  function tickedTotals(r) {
    let files = 0, bytes = 0;
    for (const it of r.items) {
      if (!S.ticks.has(it.item)) continue;
      const p = split(it.item);
      if (p && p.name === 'Outlook Files' && insideDocs(p.prof)) continue;
      files += Number(it.files) || 0; bytes += Number(it.bytes) || 0;
    }
    return { files, bytes };
  }
  const NOTES = {
    outlookfiles: 'Inside Documents, so it comes back with Documents. Open the .pst files in Outlook afterwards (File, Open & Export, Open Outlook Data File).',
    onedrive: 'OneDrive brings these back itself once they sign in. If ticked, they go to Desktop\\Restored OneDrive files, not into the OneDrive folder.',
    outlook: 'Mostly .ost cache files that Outlook rebuilds. If ticked, only .pst files are copied, to Documents\\Outlook Files.',
    browser: 'Bookmarks and saved passwords. If ticked, it goes to Desktop\\Restored browser data for you to import, never into the live browser.',
    other: 'Not restored here. Copy it by hand from the NAS if it is needed.',
  };
  async function ensureAccounts() {
    if (S.accounts) return true;
    try {
      const res = await window.backup.restoreAccounts();
      if (res && res.ok) { S.accounts = res.data; return true; }
      toast((res && res.error) || 'The accounts on this PC could not be read.');
    } catch (e) { toast('The accounts on this PC could not be read: ' + ((e && e.message) || e)); }
    return false;
  }
  function renderStep2(host) {
    const r = picked();
    if (!r) { go(1); return; }
    const box = el('div', 'bk-panel');
    box.appendChild(el('h3', null, 'What to restore'));
    box.appendChild(el('p', 'muted', 'From ' + r.pc + ' · ' + ukDay(r.takenAt) + ' · ' + plural(r.files, 'file') + ', ' + fmt(r.bytes)));
    if (!S.accounts) { box.appendChild(el('p', 'muted', 'Reading the accounts on this PC…')); host.appendChild(box); return; }
    const acc = S.accounts.accounts || [];
    box.appendChild(el('h4', 'job-group', 'Accounts'));
    const profs = accountsOf(r).sort((a, b) => (a === 'Public') - (b === 'Public'));
    for (const prof of profs) {
      const row = el('div', 'bk-maprow');
      const who = el('div');
      who.appendChild(el('strong', null, prof));
      who.appendChild(el('span', 'bk-sub', prof === 'Public' ? 'shared files' : 'on the old PC'));
      row.appendChild(who);
      const arrow = el('span', 'bk-arrow', '→'); arrow.setAttribute('aria-hidden', 'true');
      row.appendChild(arrow);
      const sel = el('select', 'select');
      sel.setAttribute('aria-label', 'Where the files of ' + prof + ' go on this PC');
      if (prof === 'Public') { const o = el('option', null, 'Public (shared files)'); o.value = 'Public'; sel.appendChild(o); }
      else for (const a of acc) { const o = el('option', null, a.name + (a.signedIn ? ' (signed in now)' : '')); o.value = a.name; sel.appendChild(o); }
      sel.value = S.map[prof] || '';
      sel.addEventListener('change', () => { S.map[prof] = sel.value; S.check = null; render(); const x = els.host.querySelector('select[aria-label="' + sel.getAttribute('aria-label').replace(/"/g, '\\"') + '"]'); if (x) x.focus(); });
      row.appendChild(sel);
      box.appendChild(row);
    }
    if (!acc.length && profs.some((p) => p !== 'Public')) box.appendChild(el('p', 'scan-error', 'No Windows account was found on this PC to restore into. Sign in to the customer’s account once, then try again.'));
    for (const prof of profs) {
      const list = el('div', 'bk-folders');
      const to = S.map[prof] || '';
      list.appendChild(el('div', 'bk-fhead', prof + ' → C:\\Users\\' + to));
      for (const it of r.items) {
        const p = split(it.item); if (!p || p.prof !== prof) continue;
        const kind = folderKind(p.name);
        const fixed = kind === 'outlookfiles' && insideDocs(prof);
        const row = el('label', 'bk-frow' + (fixed ? ' bk-frow--fixed' : '') + (S.ticks.has(it.item) || fixed ? '' : ' bk-frow--off'));
        const box2 = el('input'); box2.type = 'checkbox';
        box2.checked = fixed || S.ticks.has(it.item);
        box2.disabled = fixed || kind === 'other' || (prof !== 'Public' && !to);
        box2.addEventListener('change', () => { if (box2.checked) S.ticks.add(it.item); else S.ticks.delete(it.item); S.check = null; render(); const x = els.host.querySelector('input[data-item="' + CSS.escape(it.item) + '"]'); if (x) x.focus(); });
        box2.dataset.item = it.item;
        row.appendChild(box2);
        row.appendChild(el('span', null, p.name));
        row.appendChild(el('span', null, it.files != null ? plural(it.files, 'file') : ''));
        row.appendChild(el('span', null, it.bytes != null ? fmt(it.bytes) : ''));
        if (kind !== 'main' && (kind !== 'outlookfiles' || fixed)) row.appendChild(el('small', null, NOTES[kind]));
        list.appendChild(row);
      }
      box.appendChild(list);
    }
    const scan = el('label', 'drv-auto');
    const sb = el('input'); sb.type = 'checkbox'; sb.id = 'rfScan'; sb.checked = S.scan;
    sb.addEventListener('change', () => { S.scan = sb.checked; });
    scan.append(sb, el('span', null, 'Scan what was restored with Microsoft Defender when the copy finishes'));
    box.appendChild(scan);
    const tot = tickedTotals(r);
    const foot = el('div', 'bk-foot');
    const sum = el('span', 'muted');
    sum.appendChild(el('strong', null, 'Ticked: ' + plural(tot.files, 'file') + ', ' + fmt(tot.bytes) + '.'));
    sum.appendChild(document.createTextNode((S.accounts.freeBytes != null ? ' C: on this PC has ' + fmt(S.accounts.freeBytes) + ' free.' : '') + ' Nothing on this PC is deleted.'));
    foot.appendChild(sum);
    const back = btn('btn btn--ghost', 'Back'); back.addEventListener('click', () => go(1));
    const next = btn('btn btn--primary', 'Next: check this PC'); next.id = 'rfNext2';
    next.disabled = !tot.files && !Array.from(S.ticks).length;
    next.addEventListener('click', () => go(3));
    foot.append(back, next);
    box.appendChild(foot);
    host.appendChild(box);
    if (r.infected) {
      const w = el('div', 'bk-panel bk-result bk-result--warn');
      w.appendChild(el('h4', null, 'This backup is marked “May be infected”'));
      w.appendChild(el('p', null, 'It was taken from a PC that may be infected. Downloads and the browser profiles start unticked, and “Scan what was restored with Microsoft Defender” is ticked. You can change both.'));
      host.appendChild(w);
    }
  }
  function request() {
    const r = picked();
    const items = Array.from(S.ticks).filter((x) => r.items.some((it) => it.item === x));
    const profs = Array.from(new Set(items.map((x) => (split(x) || {}).prof).filter(Boolean)));
    return { id: r.id, map: profs.map((p) => ({ from: p, to: S.map[p] || '' })), items, keepOlder: S.keepOlder, scan: S.scan };
  }

  // ---------- step 3: check this PC ----------
  async function runCheck() {
    if (S.checking) return;
    if (window.TMBackup && window.TMBackup.isBusy()) { toast('A backup is running. Wait for it to finish.'); return; }
    S.checking = true; S.check = null; render();
    const t0 = Date.now();
    let res = null;
    try { res = await window.backup.restoreCheck(request()); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    S.checking = false;
    S.check = res && res.ok ? Object.assign({ secs: Math.max(1, Math.round((Date.now() - t0) / 1000)) }, res.data) : { error: (res && res.error) || 'This PC could not be checked against the backup.' };
    render();
    focusHead();
  }
  function biggestTicked(r) {
    return r.items.filter((it) => S.ticks.has(it.item)).sort((a, b) => (Number(b.bytes) || 0) - (Number(a.bytes) || 0)).slice(0, 2).map((it) => (split(it.item) || {}).name);
  }
  function renderStep3(host) {
    const r = picked();
    if (!r) { go(1); return; }
    if (S.checking) {
      const st = el('div', 'scan-status'); st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
      const sp = el('div', 'spinner'); sp.setAttribute('aria-hidden', 'true');
      st.append(sp, el('p', 'muted', 'Checking this PC against the backup… Nothing is copied.'));
      host.appendChild(st);
      return;
    }
    const c = S.check;
    if (!c) { host.appendChild(el('p', 'muted', 'Not checked yet.')); return; }
    if (c.error) {
      const e = el('div', 'scan-error'); e.setAttribute('role', 'alert');
      e.appendChild(el('h3', null, 'This PC couldn’t be checked'));
      e.appendChild(el('p', null, c.error));
      host.appendChild(e);
      const f = el('div', 'bk-foot');
      const back = btn('btn btn--ghost', 'Back'); back.addEventListener('click', () => go(2));
      const again = btn('btn btn--primary', 'Check again'); again.addEventListener('click', runCheck);
      f.append(back, again); host.appendChild(f);
      return;
    }
    const grid = el('div', 'bk-two');
    const left = el('div', 'bk-panel');
    left.appendChild(el('h3', null, 'Checked this PC against the backup'));
    const counts = el('div', 'bk-counts');
    const line = (n, text, cls) => { const d = el('div'); d.appendChild(el('b', cls || null, n0(n))); d.appendChild(el('span', null, text)); counts.appendChild(d); };
    line(c.newC, 'files to copy: not on this PC yet');
    line(c.same, 'already here and the same: skipped');
    line(c.newerPc, 'newer on this PC than in the backup: kept as they are', c.newerPc ? 'bk-warn' : '');
    line(c.olderPc, 'older on this PC: replaced by the backup’s copy');
    left.appendChild(counts);
    left.appendChild(el('p', 'muted bk-small', 'Took ' + plural(c.secs, 'second') + '. Nothing has been copied yet.'));
    if (!c.known) left.appendChild(el('p', 'bk-warn bk-small', 'Robocopy’s answer couldn’t be read on this PC (it may not be in English), so these counts may be wrong. The copy still never replaces a newer file.'));
    grid.appendChild(left);
    const right = el('div', 'bk-panel');
    const toCopy = c.newC + c.olderPc;
    if (c.newerPc) {
      right.appendChild(el('h3', null, plural(c.newerPc, 'file') + ' on this PC ' + (c.newerPc === 1 ? 'is' : 'are') + ' newer than the backup'));
      const p = el('p');
      p.appendChild(document.createTextNode((c.newerPc === 1 ? 'It has' : 'These have') + ' been changed on this PC since the backup was taken'));
      if (c.newerNames && c.newerNames[0]) { p.appendChild(document.createTextNode(', for example ')); p.appendChild(el('span', 'bk-pathtext', onThisPc(c.newerNames[0]))); }
      p.appendChild(document.createTextNode('. The newer copy on this PC is kept. The backup won’t overwrite it.'));
      right.appendChild(p);
      if (c.newerNames && c.newerNames.length) {
        const det = el('details', 'bk-runs');
        det.appendChild(el('summary', null, 'Show the ' + plural(c.newerPc, 'file')));
        const ul = el('ul', 'bk-namelist');
        for (const n of c.newerNames) ul.appendChild(el('li', null, onThisPc(n)));
        if (c.newerPc > c.newerNames.length) ul.appendChild(el('li', 'muted', 'and ' + n0(c.newerPc - c.newerNames.length) + ' more'));
        det.appendChild(ul);
        right.appendChild(det);
      }
      const ko = el('label', 'drv-auto');
      const kb = el('input'); kb.type = 'checkbox'; kb.id = 'rfKeepOlder'; kb.checked = S.keepOlder;
      kb.addEventListener('change', () => { S.keepOlder = kb.checked; });
      const ticketPart = /^\d+$/.test(r.ticket) ? r.ticket : r.stamp;
      const span = el('span');
      span.appendChild(document.createTextNode('Also save the backup’s older copies of ' + (c.newerPc === 1 ? 'this file' : 'these ' + n0(c.newerPc) + ' files') + ' in '));
      span.appendChild(el('span', 'bk-pathtext', 'Desktop\\Older copies from backup ' + ticketPart));
      span.appendChild(document.createTextNode(', so they can be compared'));
      ko.append(kb, span);
      right.appendChild(ko);
    } else {
      right.appendChild(el('h3', null, 'Ready to copy'));
      right.appendChild(el('p', null, 'No file on this PC is newer than its copy in the backup.'));
    }
    const noRoom = c.freeBytes != null && c.needBytes > c.freeBytes;
    const f = el('div', 'bk-foot bk-foot--end');
    const back = btn('btn btn--ghost', 'Back'); back.addEventListener('click', () => go(2));
    const copy = btn('btn btn--primary', toCopy ? 'Copy ' + plural(toCopy, 'file') : 'Copy and count');
    copy.id = 'rfCopy';
    copy.disabled = noRoom;
    copy.addEventListener('click', () => go(4));
    f.append(back, copy);
    right.appendChild(f);
    grid.appendChild(right);
    host.appendChild(grid);
    if (noRoom) {
      const e = el('div', 'bk-panel bk-result bk-result--bad'); e.setAttribute('role', 'alert');
      e.appendChild(el('h4', null, 'Not enough space on C:'));
      const big = biggestTicked(r);
      e.appendChild(el('p', null, 'The files you ticked need ' + fmt(c.needBytes) + ', and C: has ' + fmt(c.freeBytes) + ' free. Free some space on C:' + (big.length ? ', or untick ' + big.join(' or ') : '') + ' and check again.'));
      host.appendChild(e);
    }
  }

  // ---------- step 4: copy and count ----------
  async function runCopy() {
    if (S.copying) return;
    if (window.TMBackup && window.TMBackup.isBusy()) { toast('A backup is running. Wait for it to finish.'); go(3); return; }
    const r = picked();
    S.copying = true; S.result = null;
    S.log = ['Restoring from ' + r.jobFolder + '\\' + r.pc + '\\Files\\' + r.stamp];
    S.progress = { done: 0, current: '' };
    render();
    let res = null;
    try { res = await window.backup.restoreCopy(request()); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    S.copying = false;
    S.result = res && res.ok ? res.data : { error: (res && res.error) || 'The files could not be restored.' };
    if (S.result && S.result.allThere && window.TMJobs) window.TMJobs.signal('restore', { text: n0(S.result.total) + ' files restored', kind: 'ok' });
    render();
    focusHead();
  }
  function onProgress(msg) {
    if (!S.copying) return;
    const line = String(msg || '');
    if (line === 'Connecting to NAS') return;
    S.log.push(line);
    const m = /^(.+?): (\d+) files/.exec(line);
    if (m) S.progress.done += Number(m[2]) || 0;
    const c = /^(.+?) \u2192 .+?: copying$/.exec(line);
    if (c) S.progress.current = (c[1].split('\\').pop() || '');
    if (els.log) { els.log.textContent = S.log.join('\n'); els.log.scrollTop = els.log.scrollHeight; }
    if (els.meter) renderMeter();
  }
  function expected() { const r = picked(); return r ? tickedTotals(r).files : 0; }
  function renderMeter() {
    const total = expected();
    const pct = total ? Math.min(100, Math.round((S.progress.done / total) * 100)) : 0;
    els.meterText.textContent = (S.progress.current || 'Starting') + ' ';
    els.meterNum.textContent = n0(S.progress.done) + ' of ' + n0(total);
    els.meterFill.style.width = pct + '%';
  }
  function noteText(r, res) {
    const t = tickedTotals(r);
    let s = 'Files restored from the NAS backup of ' + ukDay(r.takenAt) + ': ' + plural(res.total, 'file') + ', ' + fmt(t.bytes) + '.';
    s += res.allThere ? ' Count matches the backup.' : ' Count doesn’t match the backup: ' + n0(res.total) + ' of ' + n0(res.expected) + ' files.';
    if (!res.complete) s += ' The backup wasn’t complete.';
    if (res.scan && res.scan.ran) s += res.scan.threats ? ' Microsoft Defender found something in the restored files.' : ' Microsoft Defender scanned them and found nothing.';
    return s;
  }
  // The note goes on the ticket the backup was taken under, after Syncro is
  // asked again that the number is still a ticket. Counts only.
  async function addNote(r, res, button) {
    const number = /^\d{1,12}$/.test(String(r.ticket || '')) ? String(r.ticket) : '';
    if (!number) { toast('This backup has no ticket number, so no note can be added.'); return; }
    if (!(window.syncro && window.syncro.postNote && window.syncro.lookup)) { toast('Syncro is not set up. Add it in Settings.'); return; }
    button.disabled = true;
    try {
      const cur = currentTicket();
      if (cur && String(cur.number) === number && window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Send this to the ticket'))) { button.disabled = false; return; }
      const look = await window.syncro.lookup({ number });
      const tk = look && look.ok && look.ticket;
      if (!tk || !tk.id) { toast('Ticket #' + number + ' could not be found in Syncro. No note was added.'); button.disabled = false; return; }
      const esc = window.tmEsc || ((x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
      const ok = await window.syncro.postNote({ ticketId: tk.id, subject: 'TM Toolset — Files restored from the NAS', body: '<p>' + esc(noteText(r, res)) + '</p>', hidden: true });
      if (ok && ok.ok) { toast('A private note was added to ticket #' + number + '.'); button.textContent = 'Note added'; }
      else { toast('Syncro did not accept the note. Try again, or add one by hand.'); button.disabled = false; }
    } catch { toast('The note was not added. Try again, or add one by hand.'); button.disabled = false; }
  }
  function renderStep4(host) {
    const r = picked();
    if (!r) { go(1); return; }
    if (S.copying || !S.result) {
      const run = el('div', 'repairs-runner');
      const head = el('div', 'repairs-runner__head');
      head.appendChild(el('h3', null, 'Restoring files…'));
      const st = el('span', 'repairs-state repairs-state--run', 'Running'); st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
      head.appendChild(st);
      run.appendChild(head);
      const meter = el('div', 'job-prog bk-meter');
      els.meterText = el('span', 'job-prog__text');
      const bar = el('span', 'job-prog__bar'); bar.setAttribute('aria-hidden', 'true');
      els.meterFill = el('i'); bar.appendChild(els.meterFill);
      els.meterNum = el('span', 'job-prog__text');
      meter.append(els.meterText, bar, els.meterNum);
      els.meter = meter;
      run.appendChild(meter);
      els.log = el('pre', 'repairs-log'); els.log.textContent = S.log.join('\n');
      run.appendChild(els.log);
      host.appendChild(run);
      renderMeter();
      return;
    }
    els.meter = null; els.log = null;
    const res = S.result;
    if (res.error) {
      const e = el('div', 'scan-error'); e.setAttribute('role', 'alert');
      e.appendChild(el('h3', null, 'The restore stopped'));
      e.appendChild(el('p', null, res.error + ' Files already copied stay on this PC. Run the restore again: files already here are skipped.'));
      host.appendChild(e);
      const f = el('div', 'bk-foot'); const back = btn('btn btn--ghost', 'Back'); back.addEventListener('click', () => go(3)); f.appendChild(back); host.appendChild(f);
      return;
    }
    const firstAcct = Object.keys(S.map).map((k) => S.map[k]).find((v) => v && v !== 'Public') || '';
    const noteBtn = () => { const b = btn('btn btn--sm', 'Add a note to the ticket'); b.addEventListener('click', () => addNote(r, res, b)); return b; };
    const label = (it) => { const p = split(it.item); return p ? p.prof + '\\' + p.name : it.item; };
    const activeJob = window.TMJobs && window.TMJobs.active && window.TMJobs.active();
    if (res.allThere) {
      const box = el('div', 'bk-panel bk-result bk-result--ok');
      box.appendChild(el('h3', null, 'All there: ' + plural(res.total, 'file') + ' ' + (res.total === 1 ? 'is' : 'are') + ' on this PC'));
      box.appendChild(el('p', null, 'Every folder matches the backup’s manifest.' + (res.keptNewer ? ' ' + n0(res.keptNewer) + ' of the files are this PC’s newer copies, kept as they were.' : '')
        + (res.olderSaved ? ' The backup’s older copies of ' + plural(res.olderSaved, 'file') + ' are on the Desktop to compare.' : '')
        + (res.complete ? '' : ' The backup itself wasn’t complete, so files it never copied aren’t here.')));
      if (activeJob && (activeJob.id === 'data' || activeJob.id === 'newpc')) box.appendChild(el('p', 'muted', 'The job step “Restore files from the NAS backup” has been ticked.'));
      const acts = el('div', 'bk-actions');
      acts.appendChild(noteBtn());
      if (firstAcct) { const o = btn('btn btn--sm btn--ghost', 'Open ' + firstAcct + '’s folder'); o.addEventListener('click', () => window.backup.restoreOpenAccount({ name: firstAcct })); acts.appendChild(o); }
      box.appendChild(acts);
      host.appendChild(box);
    } else {
      const wrap = el('div', 'bk-panel bk-tablewrap');
      const table = el('table', 'bk-ptable');
      table.setAttribute('aria-label', 'Files counted in each folder');
      const tr = el('tr');
      for (const [t, cls] of [['Folder'], ['In the manifest', 'r'], ['On the NAS now', 'r'], ['On this PC', 'r'], ['Result']]) { const th = el('th', cls || null, t); th.scope = 'col'; tr.appendChild(th); }
      const thead = el('thead'); thead.appendChild(tr); table.appendChild(thead);
      const tb = el('tbody');
      for (const it of res.perItem) {
        const row = el('tr');
        row.appendChild(el('td', null, label(it)));
        row.appendChild(el('td', 'r', it.manifest != null ? n0(it.manifest) : '—'));
        row.appendChild(el('td', 'r' + (it.manifest != null && it.nas != null && it.nas < it.manifest ? ' bk-bad' : ''), it.nas != null ? n0(it.nas) : '—'));
        row.appendChild(el('td', 'r' + (it.nas != null && it.pc != null && it.pc < it.nas ? ' bk-bad' : ''), it.pc != null ? n0(it.pc) : '—'));
        let txt;
        if (it.ok) txt = '✓ All there' + (it.keptNewer ? ' (' + n0(it.keptNewer) + ' newer kept)' : '');
        else if (it.nas == null) txt = '✗ Not in the backup on the NAS';
        else if (it.manifest != null && it.nas < it.manifest) txt = '✗ ' + n0(it.manifest - it.nas) + ' missing on the NAS';
        else if (it.pc == null) txt = '✗ Not counted on this PC';
        else txt = '✗ ' + n0(it.nas - it.pc) + ' not copied';
        row.appendChild(el('td', it.ok ? 'bk-ok' : 'bk-bad', txt));
        tb.appendChild(row);
      }
      table.appendChild(tb); wrap.appendChild(table); host.appendChild(wrap);
      const box = el('div', 'bk-panel bk-result bk-result--warn');
      box.setAttribute('role', 'alert');
      box.appendChild(el('h3', null, n0(res.total) + ' of ' + plural(res.expected, 'file') + ' are on this PC'));
      const bad = res.perItem.find((x) => !x.ok);
      if (bad) {
        const name = (split(bad.item) || {}).name || bad.item;
        let why;
        if (bad.nas == null) why = name + ': this folder isn’t in the backup on the NAS any more. Check the folder on the NAS before you tell the customer everything is back.';
        else if (bad.manifest != null && bad.nas < bad.manifest) why = name + ': the backup’s manifest lists ' + plural(bad.manifest, 'file') + ', but only ' + n0(bad.nas) + ' are in the folder on the NAS. Files may have been deleted from the NAS folder, or the last run was cut off while it was writing. Check the folder on the NAS before you tell the customer everything is back.';
        else why = name + ': ' + plural(bad.nas, 'file') + ' are on the NAS, but only ' + n0(bad.pc || 0) + ' are on this PC. Some files couldn’t be copied (in use, or no room). Run the restore again: files already here are skipped.';
        box.appendChild(el('p', null, why));
      }
      box.appendChild(el('p', 'muted', 'The job step isn’t ticked. Run the restore again after checking: files already here are skipped.'));
      const acts = el('div', 'bk-actions');
      if (bad) {
        const o = btn('btn btn--sm', 'Open the ' + ((split(bad.item) || {}).name || 'backup') + ' folder on the NAS');
        o.addEventListener('click', async () => { const x = await window.backup.navOpenStored({ id: r.id, item: bad.item }); if (!x || !x.ok) toast((x && x.error) || 'The folder could not be opened.'); });
        acts.appendChild(o);
      }
      acts.appendChild(noteBtn());
      const again = btn('btn btn--sm btn--ghost', 'Run the restore again'); again.addEventListener('click', () => go(3)); acts.appendChild(again);
      box.appendChild(acts);
      host.appendChild(box);
    }
    if (res.scan && (res.scan.ran || S.scan)) {
      const sc = res.scan;
      const p = el('p', sc.ran && sc.threats ? 'bk-bad' : 'muted');
      p.textContent = !sc.available ? 'Microsoft Defender isn’t available on this PC, so the restored files weren’t scanned. Scan them with the antivirus this PC has.'
        : sc.threats ? 'Microsoft Defender found something in the restored files and dealt with it as it is set to. Open Windows Security, Protection history, to see what.'
          : 'Microsoft Defender scanned the restored files and found nothing.';
      host.appendChild(p);
    }
  }

  // ---------- frame ----------
  async function go(step) {
    if (S.copying) return;
    if (step === 2) {
      const r = picked();
      if (!r || !r.hasManifest) return;
      S.step = 2; render();
      if (!(await ensureAccounts())) { S.step = 1; render(); return; }
      defaultMap(r);
      if (!S.touched) defaultTicks(r);
      render(); focusHead();
      return;
    }
    S.step = step;
    if (step === 3) { runCheck(); return; }
    if (step === 4) { runCopy(); return; }
    render(); focusHead();
  }
  function renderSteps() {
    for (const li of document.querySelectorAll('#rfSteps li')) {
      const n = Number(li.dataset.rfstep);
      li.className = (n === S.step ? 'bk-on' : '') + (n < S.step ? ' bk-done' : '');
      if (n === S.step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    }
  }
  function render() {
    if (!els.host) return;
    renderSteps();
    els.host.textContent = '';
    if (S.step === 1) renderStep1(els.host);
    else if (S.step === 2) renderStep2(els.host);
    else if (S.step === 3) renderStep3(els.host);
    else renderStep4(els.host);
  }

  function preselect(row) {
    if (S.copying || !row || typeof row.id !== 'string') return;
    S.preset = row;
    S.ticket = row.ticket || '';
    S.rows = [row];
    S.picked = row.id; S.touched = false; S.check = null; S.result = null; S.listError = '';
    S.step = 1;
    S.shown = true;
    render();
    if (S.ticket) loadFor(S.ticket).then(() => { if (S.rows.some((r) => r.id === row.id)) { S.picked = row.id; render(); } });
  }

  function wire() {
    els.host = $('#rfHost');
    if (!els.host) return;
    // Progress lines arrive through One-Click Backup's own listener
    // (backup-ui.js), which passes them on while a restore is copying.
    window.addEventListener('tm-backup-sub', (e) => {
      if (e.detail !== 'restorefiles') return;
      if (!S.shown) {
        S.shown = true;
        const t = currentTicket();
        if (!S.preset) loadFor(t && t.number ? String(t.number) : '');
        else render();
      } else render();
    });
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange(() => {
        if (!S.shown || S.copying || S.step !== 1 || S.preset) return;
        const t = currentTicket();
        loadFor(t && t.number ? String(t.number) : '');
      });
    }
    render();
  }

  window.TMRestore = { isBusy: () => S.copying || S.checking, preselect, progress: onProgress };
  window.addEventListener('DOMContentLoaded', wire);
})();
