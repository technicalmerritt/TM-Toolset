'use strict';

// TM Rescue home: what TM Toolset shows when it runs inside WinPE (TM Rescue).
//
// Outside WinPE this file does nothing at all: no sidebar entry, no strip, the
// panel stays hidden and the app opens on the Overview as usual.
//
// Inside WinPE:
//   - a "TM Rescue" entry goes at the top of the sidebar and opens first;
//   - the sidebar shows only the tabs that work without the PC's own Windows
//     running (the others are hidden, not removed);
//   - the blue strip under the header says where TM Rescue started from, that
//     customer drives stay offline until one is chosen, and when there is no
//     network.
//
// Everything from outside (the ticket from Syncro, labels, models, serials,
// error messages) is set with textContent, never as HTML. The renderer sends
// main ids only: a ticket number, a job folder id, a slot id, a disk number.
(function () {
  const $ = (id) => document.getElementById(id);
  const RESCUE_TABS = ['rescue', 'diagnose', 'crash', 'information', 'storage', 'battery', 'thermal', 'bootrepair', 'repairs', 'report', 'logs', 'settings'];
  const JOB_LABELS = { files: 'Get files off', hardware: 'Test the hardware', drive: 'Check a drive', boot: 'Repair Windows start-up', virus: 'Remove viruses', wipe: 'Wipe drives', password: 'Reset a password' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    home: [['path', { d: 'M3 10.5 12 3l9 7.5' }], ['path', { d: 'M5 10v10h14V10' }], ['path', { d: 'M10 20v-6h4v6' }]],
    internal: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }], ['rect', { x: 9, y: 9, width: 6, height: 6 }], ['path', { d: 'M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2' }]],
    usb: [['line', { x1: 22, y1: 12, x2: 2, y2: 12 }], ['path', { d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' }], ['line', { x1: 6, y1: 16, x2: 6.01, y2: 16 }]],
    stick: [['rect', { x: 7, y: 9, width: 10, height: 13, rx: 2 }], ['path', { d: 'M9 9V3h6v6' }], ['line', { x1: 11, y1: 5.5, x2: 11, y2: 6.5 }], ['line', { x1: 13, y1: 5.5, x2: 13, y2: 6.5 }]],
  };

  const st = {
    ctx: null,          // rescue:context
    tools: {},          // slot id -> { found, product }
    job: null,          // the current job folder (view from main)
    recent: [],
    running: [],
    disks: null,
    busyTiles: false,
    closedQueue: [],    // tools that closed and need a word (from rescue:jobs)
    asking: false,
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function icon(name) {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    for (const [tag, attrs] of ICONS[name] || []) {
      const n = document.createElementNS(SVG_NS, tag);
      for (const k of Object.keys(attrs)) n.setAttribute(k, String(attrs[k]));
      s.appendChild(n);
    }
    return s;
  }
  function toast(msg, kind) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 4200);
  }
  const pad = (n) => String(n).padStart(2, '0');
  // The ticket number in a job folder id (T<ticket>-<serial>-<date>).
  function ticketOf(id) { const m = /^T(\d{1,12})-/.exec(String(id || '')); return m ? m[1] : ''; }
  function hhmm(iso) { const d = new Date(iso); return isNaN(d) ? '' : pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function whenText(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Today ' + hhmm(iso);
    return d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  const online = () => !!(st.ctx && st.ctx.network);
  const ticketNow = () => (window.activeTicket && window.activeTicket.get()) || null;
  const typedTicket = () => String(($('rscTicket') && $('rscTicket').value) || '').trim().replace(/^#/, '');

  // ---------- sidebar and strip ----------
  function enterRescueMode() {
    document.body.classList.add('tm-rescue');
    const nav = document.querySelector('#appNav .tabs');
    if (nav && !nav.querySelector('.tab[data-tab="rescue"]')) {
      const b = el('button', 'tab');
      b.type = 'button';
      b.dataset.tab = 'rescue';
      const ico = el('span', 'nav-ico');
      ico.appendChild(icon('home'));
      b.append(ico, document.createTextNode('TM Rescue'));
      b.addEventListener('click', () => { if (window.tmSelectTab) window.tmSelectTab('rescue'); });
      nav.insertBefore(b, nav.firstChild);
    }
    // Only the tabs that work without the PC's own Windows; the rest are hidden, not removed.
    document.querySelectorAll('#appNav .tab').forEach((t) => t.classList.toggle('tab--rsc-off', !RESCUE_TABS.includes(t.dataset.tab)));
    // Boot repair before Repairs, as the approved drawing has it.
    const br = nav && nav.querySelector('.tab[data-tab="bootrepair"]');
    const rp = nav && nav.querySelector('.tab[data-tab="repairs"]');
    if (br && rp && rp.compareDocumentPosition(br) & Node.DOCUMENT_POSITION_FOLLOWING) rp.parentNode.insertBefore(br, rp);
    // A group heading with nothing left under it goes too.
    document.querySelectorAll('#appNav .nav-label').forEach((label) => {
      let n = label.nextElementSibling;
      let any = false;
      while (n && !n.classList.contains('nav-label')) { if (n.classList.contains('tab') && !n.classList.contains('tab--rsc-off')) any = true; n = n.nextElementSibling; }
      label.classList.toggle('nav-label--rsc-off', !any);
    });
    if (window.tmSelectTab) window.tmSelectTab('rescue');
  }

  function renderStrip() {
    const c = st.ctx;
    $('rscStrip').hidden = false;
    $('rscStripFrom').textContent = 'started from ' + ((c.stick && c.stick.label) || 'the TM stick');
    $('rscStripNet').hidden = online();
    $('rscStripFake').hidden = !c.fake;
  }

  // ---------- ticket and this PC ----------
  function renderPc() {
    const c = st.ctx;
    const serial = c.serial && c.serialName !== 'NOSERIAL' ? c.serial : '';
    $('rscSerial').textContent = serial || 'Not readable on this PC';
    $('rscSerialAuto').hidden = !serial;
    $('rscModel').textContent = c.model || 'Not readable on this PC';
  }

  async function loadTech() {
    try {
      const r = window.report && await window.report.branding();
      const name = r && r.ok && r.data && r.data.technician;
      $('rscTech').textContent = name || 'Not set (Settings, Customer report)';
    } catch { /* leave as it is */ }
  }

  function renderTicket() {
    const t = ticketNow();
    const off = !online();
    $('rscLookup').disabled = off;
    $('rscOffline').hidden = !off;
    const found = !off && t && st.job && String(t.number) === st.job.ticket;
    $('rscFound').hidden = !found;
    if (found) {
      $('rscFoundName').textContent = t.customerName || 'Customer';
      $('rscFoundSubj').textContent = t.subject ? ' · ' + t.subject : '';
    }
  }

  function ticketMsg(text) {
    const m = $('rscTicketMsg');
    m.textContent = text || '';
    m.hidden = !text;
  }

  // Make or open today's folder for this ticket and PC.
  async function openJob(num) {
    const r = await window.rescue.openJob(num);
    if (!r || !r.ok) { ticketMsg((r && r.error) || 'The job folder could not be made. Try again.'); return false; }
    ticketMsg('');
    st.job = r.data;
    // With no network the top bar can't look the ticket up; show the number there too.
    const top = $('ticketInput');
    if (top && !online() && !ticketNow() && !top.value) top.value = r.data.ticket;
    renderJob();
    renderTiles();
    renderTicket();
    await loadJobs();
    return true;
  }

  async function lookUp() {
    const num = typedTicket();
    if (!/^\d{1,12}$/.test(num)) { ticketMsg('Type the ticket number (digits only), then press Look up.'); $('rscTicket').focus(); return; }
    if (!online()) { await openJob(num); return; }
    const btn = $('rscLookup');
    btn.disabled = true;
    ticketMsg('Looking up ticket ' + num + '…');
    try {
      if (window.activeTicket) await window.activeTicket.load(num);
      const t = ticketNow();
      if (!t || String(t.number) !== num) { ticketMsg('Ticket ' + num + ' was not found on Syncro. Check the number, or carry on: results are saved on the stick.'); return; }
      await openJob(num);
    } finally {
      btn.disabled = !online();
    }
  }

  // ---------- job tiles ----------
  async function loadTools() {
    try {
      const r = await window.rescue.tools();
      st.tools = {};
      if (r && r.ok) for (const t of r.data.tools) st.tools[t.id] = t;
    } catch { st.tools = {}; }
    renderTiles();
  }

  function renderTiles() {
    const done = {};
    for (const j of (st.job && st.job.jobsDone) || []) done[j.job] = j.at;
    const t = ticketNow();
    const sugg = window.TMRescueSuggest && t && st.job && String(t.number) === st.job.ticket ? window.TMRescueSuggest.suggest(t.subject) : '';
    document.querySelectorAll('#rscTiles .job-card').forEach((card) => {
      const job = card.dataset.rscJob;
      const slot = card.dataset.rscSlot;
      const tag = card.querySelector('[data-rsc-tag]');
      const meta = card.querySelector('[data-rsc-meta]');
      const tool = slot ? st.tools[slot] : null;
      const missing = !!slot && (!tool || !tool.found);
      card.disabled = missing;
      if (slot) {
        const product = (tool && tool.product) || 'This tool';
        meta.textContent = !missing ? 'Opens ' + tool.product
          : tool && tool.wrongType ? 'The copy of ' + product + ' on this stick is not the 64-bit version. Add the 64-bit version to TM-Tools.'
            : product + " isn't on this stick. Add it to TM-Tools to use this.";
      }
      const blurb = card.querySelector('[data-rsc-blurb]');
      if (blurb && job === 'virus') blurb.textContent = online() ? "Scan Windows while it isn't running." : "Scan Windows while it isn't running. Uses the last virus list on the stick.";
      if (done[job]) {
        tag.textContent = 'Done ' + hhmm(done[job]);
        tag.className = 'drv-tag drv-tag--ok';
        tag.hidden = false;
      } else if (sugg === job && !missing) {
        tag.textContent = 'Suggested first';
        tag.className = 'drv-tag drv-tag--acc';
        tag.hidden = false;
      } else {
        tag.hidden = true;
      }
    });
  }

  // The job folder for the ticket in the box, made if needed. null when there is no ticket yet.
  async function ensureJob() {
    const num = typedTicket();
    if (st.job && st.job.ticket === num) return st.job;
    if (!/^\d{1,12}$/.test(num)) {
      ticketMsg('Type the ticket number first, so the results go in the right job folder.');
      $('rscTicket').focus();
      return null;
    }
    return (await openJob(num)) ? st.job : null;
  }

  async function tileClick(card) {
    if (st.busyTiles || card.disabled) return;
    st.busyTiles = true;
    try {
      const job = await ensureJob();
      if (!job) return;
      const slot = card.dataset.rscSlot;
      if (slot) {
        const r = await window.rescue.launch(slot, job.id);
        if (!r || !r.ok) { toast((r && r.error) || 'The tool could not be started. Try again.', 'error'); return; }
        const product = (st.tools[slot] && st.tools[slot].product) || 'The tool';
        toast(r.data && r.data.fake ? 'Made-up data: the tool was found but not started.'
          : r.data && r.data.startOnly ? 'Started. ' + product + ' opens in its own window. TM Rescue asks you when the job has finished.'
            : 'Started. When you close it, TM Rescue records this job.');
        await loadJobs();
        return;
      }
      const r = await window.rescue.markDone(job.id, card.dataset.rscJob);
      if (r && r.ok) { st.job = r.data; renderTiles(); loadJobs(); }
      const tab = document.querySelector('.tab[data-tab="' + card.dataset.rscTab + '"]');
      if (tab) tab.click();
      if (card.dataset.rscSub && window.tmStorage) window.tmStorage.show(card.dataset.rscSub);
    } finally {
      st.busyTiles = false;
    }
  }

  // ---------- job folder and recent jobs ----------
  function renderJob() {
    const j = st.job;
    $('rscFolder').textContent = j ? j.folder : 'No job folder yet';
    $('rscOpenFolder').disabled = !j;
    $('rscFolderHint').hidden = !!j;
  }

  async function loadJobs() {
    try {
      const r = await window.rescue.jobs();
      if (r && r.ok) {
        st.recent = r.data.recent || [];
        st.running = r.data.running || [];
        if (st.job) {
          const fresh = st.recent.find((x) => x.id === st.job.id);
          if (fresh) st.job = fresh;
        }
        for (const c of r.data.closed || []) st.closedQueue.push(c);
      }
    } catch { /* keep the last list */ }
    renderJobs();
    renderTiles();
    askClosed();
  }

  // A tool started from a tile has closed and main could not tell whether the
  // job finished: it closed straight away (tell the technician), or ask.
  async function askClosed() {
    if (st.asking || !st.closedQueue.length) return;
    st.asking = true;
    let marked = false;
    try {
      while (st.closedQueue.length) {
        const c = st.closedQueue.shift();
        const label = JOB_LABELS[c.job] || 'This job';
        const ticket = ticketOf(c.id);
        if (c.how === 'early') {
          toast(c.product + ' closed straight away, so "' + label + '" was not marked done. Check the copy in ' + c.folder + ' opens on its own, then try again.', 'error');
          continue;
        }
        const yes = await window.tmConfirm({
          title: 'Did the job finish?',
          message: (c.startOnly
            ? c.product + ' runs its scan in its own window. When the scan has finished, press Mark done.'
            : c.product + ' has closed. Press Mark done if the job finished.') + ' Only jobs marked done go on the ticket.',
          items: [{ title: label, detail: ticket ? 'Ticket ' + ticket : c.id }],
          okLabel: 'Mark done',
          cancelLabel: 'Not done',
        });
        if (!yes) continue;
        const r = await window.rescue.markDone(c.id, c.job);
        if (r && r.ok) { marked = true; if (st.job && st.job.id === c.id) st.job = r.data; renderTiles(); }
        else toast((r && r.error) || 'The job could not be marked done. Try again.', 'error');
      }
    } finally {
      st.asking = false;
    }
    // A job was marked done: show it in the list (this asks again only if
    // another tool has closed meanwhile).
    if (marked) loadJobs();
  }

  function pill(text, kind) { return el('span', 'stk-pill stk-pill--' + kind, text); }

  function renderJobs() {
    const body = $('rscJobs');
    body.textContent = '';
    if (!st.recent.length) {
      const tr = el('tr');
      const td = el('td', 'muted', 'No jobs on this stick yet.');
      td.colSpan = 5;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    let waiting = 0;
    for (const j of st.recent) {
      const tr = el('tr');
      tr.append(el('td', null, j.ticket), el('td', null, j.serial === 'NOSERIAL' ? 'No serial' : j.serial), el('td', 'stk-date', whenText(j.created)));
      const note = el('td');
      const act = el('td', 'stk-r');
      const state = j.upload && j.upload.state;
      let button = true;
      if (state === 'done') {
        note.appendChild(pill('Uploaded', 'ok'));
        button = false;
      } else if (state === 'none' && j.upload.doneAt && online()) {
        note.appendChild(pill('New jobs since upload', 'warn'));
      } else if (!online()) {
        note.appendChild(pill('Waiting for network', 'warn'));
        waiting++;
      } else if (state === 'failed') {
        note.className = 'rsc-full';
        note.appendChild(pill('Upload failed', 'bad'));
        if (j.upload.reason) note.appendChild(el('span', 'rsc-why', j.upload.reason));
      } else {
        note.appendChild(pill('Not uploaded', 'flat'));
      }
      if (button) {
        const b = el('button', 'btn btn--ghost btn--sm', 'Upload to ticket');
        b.type = 'button';
        b.disabled = !online();
        b.setAttribute('aria-label', 'Upload job for ticket ' + j.ticket);
        if (!online()) b.title = 'Waiting for network';
        b.addEventListener('click', () => doUpload(j, b));
        act.appendChild(b);
      }
      tr.append(note, act);
      body.appendChild(tr);
    }
    $('rscJobsNote').hidden = !(waiting > 0);
  }

  async function doUpload(j, btn) {
    if (!online()) { toast('Waiting for network. Results stay on the stick until then.', 'error'); return; }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Uploading…';
    try {
      let r = await window.rescue.upload(j.id, false);
      if (r && !r.ok && r.needsConfirm) {
        const yes = await window.tmConfirm({
          title: 'Upload without checking the serial?',
          message: r.error,
          items: [{ title: 'TM-Jobs\\' + j.id, detail: 'Ticket ' + j.ticket }],
          okLabel: 'Upload anyway',
        });
        if (!yes) return;
        r = await window.rescue.upload(j.id, true);
      }
      if (r && r.ok) toast(r.data && r.data.newSince ? 'Uploaded to ticket ' + j.ticket + '. A job was recorded while it uploaded, so upload again to add it.' : 'Uploaded to ticket ' + j.ticket + ' as a private note.');
      else toast((r && r.error) || 'The upload did not finish. Try again.', 'error');
    } finally {
      btn.textContent = label;
      await loadJobs();
    }
  }

  // ---------- drives ----------
  async function loadDisks() {
    const msg = $('rscDrivesMsg');
    try {
      const r = await window.rescue.disks();
      if (!r || !r.ok) { st.disks = null; msg.textContent = (r && r.error) || 'The drives could not be listed. Try again.'; msg.hidden = false; renderDisks(); return; }
      st.disks = r.data;
      msg.hidden = true;
    } catch { st.disks = null; }
    renderDisks();
  }

  function diskButton(text, fn) {
    const b = el('button', 'btn btn--ghost btn--sm', text);
    b.type = 'button';
    b.addEventListener('click', () => fn(b));
    return b;
  }

  function renderDisks() {
    const host = $('rscDrives');
    host.textContent = '';
    const data = st.disks;
    if (!data) return;
    for (const d of data.disks) {
      const card = el('div', 'rsc-drive');
      card.appendChild(icon(d.kind === 'stick' ? 'stick' : d.kind === 'usb' ? 'usb' : 'internal'));
      const head = el('div');
      const row = el('div', 'rsc-drive__row');
      if (d.protectedWhy === 'stick') {
        head.appendChild(el('b', null, 'TM stick · ' + (data.stickLabel || 'TM stick')));
        head.appendChild(el('small', null, data.menu ? 'Data part of the menu stick (' + data.bootLabel + ')' : 'The stick TM Rescue started from'));
        row.append(el('span', 'drv-tag drv-tag--ghost', 'Tools read-only'), el('span', 'drv-tag drv-tag--ok', 'TM-Jobs writable'));
      } else if (d.protected) {
        head.appendChild(el('b', null, d.title + (d.size ? ' · ' + d.size : '')));
        head.appendChild(el('small', null, 'Where TM Rescue runs from. Never changed here.'));
      } else {
        head.appendChild(el('b', null, d.title + (d.size ? ' · ' + d.size : '')));
        const bits = [d.model || 'Unknown model'];
        if (d.hasWindows) bits.push('Windows on it');
        else if (d.windowsGuess) bits.push('Probably has Windows');
        else if (d.kind === 'usb') bits.push('plugged in by USB');
        if (d.letters.length && d.state !== 'offline') bits.push(d.letters.map((l) => l + ':').join(' '));
        head.appendChild(el('small', null, bits.join(' · ')));
        const tagText = d.state === 'offline' ? 'Offline' : d.state === 'readonly' ? 'Read-only' : 'Changes allowed';
        row.appendChild(el('span', 'drv-tag ' + (d.state === 'online' ? 'drv-tag--fix' : 'drv-tag--ghost'), tagText));
        if (d.canOpenReadOnly) row.appendChild(diskButton('Open read-only', (b) => diskAction(d, 'readonly', '', b)));
        if (d.canAllowChanges) row.appendChild(diskButton('Allow changes…', (b) => allowChanges(d, b)));
      }
      card.append(head, row);
      host.appendChild(card);
    }
    if (!data.disks.length) host.appendChild(el('p', 'muted rsc-dim', 'No drives found.'));
  }

  async function allowChanges(d, btn) {
    const name = d.title + (d.size ? ' · ' + d.size : '');
    const typed = await window.tmPrompt({
      title: 'Allow changes on ' + name + '?',
      message: 'Windows and the tools you open will be able to write to this drive, so a repair or a wipe can change it. Only do this when the job needs it.\n\nType ' + d.phrase + ' to confirm.',
      placeholder: d.phrase,
    });
    if (typed == null) return;
    if (String(typed).trim().replace(/\s+/g, ' ').toUpperCase() !== d.phrase) { toast('That did not match ' + d.phrase + '. Nothing was changed.', 'error'); return; }
    await diskAction(d, 'allow', typed, btn);
  }

  async function diskAction(d, action, confirm, btn) {
    if (btn) btn.disabled = true;
    st.diskBusy = true;
    try {
      const r = await window.rescue.diskAction(d.number, d.key, action, confirm);
      if (r && r.ok) toast(action === 'allow' ? 'Changes are allowed on that drive.' : 'The drive is open read-only.');
      else toast((r && r.error) || 'The drive was not changed. Try again.', 'error');
    } finally {
      st.diskBusy = false;
      await loadDisks();
    }
  }

  // ---------- restart and shut down ----------
  async function power(action) {
    const word = action === 'reboot' ? 'Restart' : 'Shut down';
    let r = await window.rescue.power(action, false);
    if (r && !r.ok && r.needsConfirm) {
      const p = (r.data && r.data.pending) || [];
      const lines = [];
      if (r.data && r.data.running) lines.push('A job is still running. ' + word + ' now and it stops.');
      if (p.length) lines.push(p.length + ' job folder' + (p.length === 1 ? " isn't" : "s aren't") + ' uploaded to ' + (p.length === 1 ? 'its ticket' : 'their tickets') + ' yet. They stay safe on the stick and can be uploaded later from TM Rescue.');
      const yes = await window.tmConfirm({
        title: (action === 'reboot' ? 'Restart' : 'Shut down') + ' this PC?',
        message: lines.join(' '),
        items: p.map((x) => ({ title: x.folder, detail: 'Ticket ' + x.ticket + ' · ' + (x.state === 'failed' ? 'Upload failed' : x.again ? 'New jobs since upload' : 'Not uploaded') })),
        okLabel: word + ' anyway',
        cancelLabel: 'Keep working',
      });
      if (!yes) return;
      r = await window.rescue.power(action, true);
    }
    if (r && r.ok) toast(r.data && r.data.fake ? 'Made-up data: the PC would ' + (action === 'reboot' ? 'restart' : 'shut down') + ' now.' : (action === 'reboot' ? 'Restarting…' : 'Shutting down…'));
    else if (r) toast(r.error || 'That did not work. Try again.', 'error');
  }

  // ---------- network changes ----------
  async function refreshContext() {
    try {
      const r = await window.rescue.context();
      if (!r || !r.ok) return;
      const was = online();
      st.ctx = r.data;
      if (was !== online()) { renderStrip(); renderTicket(); renderTiles(); renderJobs(); }
    } catch { /* keep the last answer */ }
  }

  async function start() {
    if (!window.rescue) return;
    let r;
    try { r = await window.rescue.context(); } catch { return; }
    if (!r || !r.ok || !r.data || !r.data.winpe) return;
    st.ctx = r.data;
    enterRescueMode();
    renderStrip();
    renderPc();
    renderTicket();
    renderJob();

    $('rscTicketForm').addEventListener('submit', (e) => { e.preventDefault(); lookUp(); });
    $('rscLookup').addEventListener('click', lookUp);
    $('rscTicket').addEventListener('input', () => { ticketMsg(''); });
    $('rscOpenFolder').addEventListener('click', async () => {
      if (!st.job) return;
      const res = await window.rescue.openFolder(st.job.id);
      if (!res || !res.ok) toast((res && res.error) || 'The folder could not be opened.', 'error');
      else if (res.data && res.data.fake) toast('Made-up data: the folder would open in Explorer now.');
    });
    document.querySelectorAll('#rscTiles .job-card').forEach((c) => c.addEventListener('click', () => tileClick(c)));
    $('rscRestart').addEventListener('click', () => power('reboot'));
    $('rscShutdown').addEventListener('click', () => power('shutdown'));
    // A ticket picked or looked up in the top bar fills the box here too.
    if (window.activeTicket) {
      window.activeTicket.onChange((t) => {
        if (t && t.number && !typedTicket()) $('rscTicket').value = String(t.number);
        if (t && st.ctx && online() && String(t.number) === typedTicket() && (!st.job || st.job.ticket !== String(t.number))) openJob(String(t.number));
        renderTicket();
        renderTiles();
      });
    }
    loadTech();
    loadTools();
    loadJobs();
    loadDisks();
    setInterval(refreshContext, 15000);
    setInterval(loadJobs, 30000);
    // While a tool from a tile is open, look sooner for it closing.
    setInterval(() => { if (st.running.length) loadJobs(); }, 5000);
    // There is no Refresh button: drives plugged in later and tools added to the
    // stick show up by themselves.
    setInterval(() => { if (!st.diskBusy) loadDisks(); loadTools(); }, 20000);
  }

  window.addEventListener('DOMContentLoaded', () => { start(); });
})();
