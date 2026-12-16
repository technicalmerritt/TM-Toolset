'use strict';

// The Customer Report tab (window.TMReport).
//
// Gathers today's readings and the job record for the loaded ticket, then has
// report-build.js (window.TMReportBuild) write two copies: the customer's
// (printed, saved as a PDF or HTML, summarised on the ticket as a public
// comment) and the technician's (on screen, and on the ticket as a private
// note). Building the report does not tick the job's report step; saving,
// printing or sending it does.
//
// The customer's name is only ever in the document itself and in what is
// shown on screen. It never goes in a file name, a log, the job record or a
// Syncro post.
(function () {
  const els = {};
  let loading = false;
  let posting = false;
  let pdfBusy = false;
  let view = 'customer';
  // The built report: both copies, and the ticket it was built for. Captured at
  // build() time so a later Send to Syncro cannot attach it to whatever ticket
  // happens to be loaded in the top bar by then (cross-customer leak).
  let built = null;
  let buildSeq = 0;
  let builtTicket = null;
  let pdfSaved = false;   // a PDF of THIS build was saved (so "Show in folder" means this report)
  let noteTimer = null;
  let recordTicket = null; // { id, exists } for the note box
  let techLoaded = false;
  let sentOk = false;     // both posts went on for THIS build

  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
  function okData(r) { return r && r.ok && r.data ? r.data : null; }
  function safe(p, ms) {
    const t = new Promise((resolve) => setTimeout(() => resolve(null), ms || 60000));
    return Promise.race([Promise.resolve(p).catch(() => null), t]).catch(() => null);
  }
  function $(s) { return document.querySelector(s); }
  function toast(msg, kind) {
    const t = document.getElementById('toast'); if (!t) return;
    t.textContent = msg; t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), kind === 'error' ? 6000 : 3600);
  }
  function ticketNow() { try { return (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null; } catch { return null; } }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // ---------- today's readings, digested for the builder ----------
  function tidyGpu(n) { return String(n || '').replace(/\((R|TM)\)/gi, '').replace(/\s+/g, ' ').trim(); }
  function digest(r) {
    const live = {};
    const nowSnap = {};
    const RO = window.TMJobRecord && window.TMJobRecord.readingsOf;
    const take = (key, res) => {
      if (!RO || !res) return;
      try {
        const o = RO(key, res, false) || {};
        for (const k of Object.keys(o)) if (o[k] !== undefined) nowSnap[k] = o[k];
      } catch { /* leave it out */ }
    };
    const inf = okData(r.inf);
    if (inf) {
      live.computer = inf.computer || {};
      live.os = inf.os || {};
      live.cpu = (inf.cpu && inf.cpu.name) || '';
      const mem = inf.memory || {};
      live.ram = { gb: num(mem.totalGB), used: mem.usedSlots != null ? num(mem.usedSlots) : arr(mem.modules).length, slots: num(mem.totalSlots) };
      const gpus = arr(inf.graphics).map((g) => g && g.name).filter(Boolean);
      const isD = (window.TMInform && window.TMInform.isDiscreteGpu) || (() => false);
      live.gpus = gpus;
      live.dgpu = gpus.some((g) => isD(g));
      live.igpu = tidyGpu(gpus.find((g) => !isD(g)) || '');
      try { live.insights = window.TMInform && window.TMInform.computeInsights ? window.TMInform.computeInsights(inf) : []; } catch { live.insights = []; }
      take('informFast', r.inf);
    }
    const dr = okData(r.dr);
    if (dr && Array.isArray(dr.drives)) {
      live.drives = dr.drives.filter(Boolean).map((x) => {
        let h = null;
        try { h = window.tmDriveHealth ? window.tmDriveHealth(x) : null; } catch { h = null; }
        return { model: x.model || '', sizeGB: num(x.sizeGB), health: h == null ? null : h, temp: num(x.temperatureC), sys: arr(x.volumes).some((v) => v && /^c:?$/i.test(String(v.drive || ''))) };
      });
      take('drives', r.dr);
      // Today's read has the raw serial; the builder never needs it.
      if (Array.isArray(nowSnap.drives)) nowSnap.drives = nowSnap.drives.map((x) => { const o = Object.assign({}, x); delete o.serial; return o; });
    }
    const bat = okData(r.bat);
    const TB = window.TMBattery;
    if (bat && TB && TB.outcome(bat) === 'ok') {
      const b = TB.primary(bat) || {};
      const wear = TB.wearOf(b);
      const g = TB.band(wear);
      let say = '';
      try { say = window.TMBatteryDetail && window.TMBatteryDetail.customerText ? window.TMBatteryDetail.customerText(bat) : ''; } catch { say = ''; }
      live.battery = { health: g.health, wear, band: g.key, cls: g.cls, word: g.customer, text: say, cycles: num(b.cycleCount) };
      take('battery', r.bat);
      if (nowSnap.battery) { delete nowSnap.battery.serial; delete nowSnap.battery.model; }
    }
    const cr = okData(r.cr);
    if (cr && !cr.error) {
      const now = Date.now();
      const recent = window.TMCrash && window.TMCrash.tally ? window.TMCrash.tally(cr, now).recent : arr(cr.dumps).length;
      const events = arr(cr.events).filter((e) => e && e.kind === 'bugcheck' && Date.parse(e.time) >= now - 30 * 86400000).length;
      live.crash = { recent, events };
      take('crash', r.cr);
    }
    const dev = okData(r.dev);
    if (dev && num(dev.problemCount) != null) { live.devices = { problems: dev.problemCount }; take('devices', r.dev); }
    const priv = okData(r.priv);
    if (priv && Array.isArray(priv.items) && priv.items.length) {
      const appl = priv.items.filter((i) => i && i.state !== 'na');
      if (appl.length) live.privacy = { priv: appl.filter((i) => i.state === 'private').length, total: appl.length };
      take('privacy', r.priv);
    }
    const bios = okData(r.bios);
    const board = (inf && inf.board) || {};
    const sbWord = bios ? String(bios.secureBoot || '') : '';
    live.bios = {
      vendor: bios ? bios.biosVendor : '', version: bios ? bios.biosVersion : (board.biosVersion || ''), date: bios ? bios.biosDate : (board.biosDate || ''),
      firmware: bios ? bios.firmwareType : '',
      secureBoot: /^on$/i.test(sbWord) ? true : /^off$/i.test(sbWord) ? false : (typeof board.secureBoot === 'boolean' ? board.secureBoot : null),
      tpm: bios && typeof bios.tpmPresent === 'boolean' ? bios.tpmPresent : (typeof board.tpm === 'boolean' ? board.tpm : null),
      tpmVersion: bios ? bios.tpmVersion : '',
    };
    if (!live.computer && bios) live.computer = { manufacturer: bios.sysVendor, model: bios.sysModel };
    const net = okData(r.net);
    if (net) live.net = { ipv4: net.ipv4 || '', gateway: net.gateway || '', warnings: arr(net.warnings).map((w) => w && w.title).filter(Boolean) };
    const scan = okData(r.scan);
    if (scan) live.scan = scan;
    take('snapshot', r.snap);
    return { live, nowSnap };
  }

  // The planned steps, with titles, for the technician copy.
  function flatSteps(f) {
    const out = [];
    for (const g of arr(f && f.groups)) for (const s of arr(g.steps)) out.push({ id: s.id, title: s.title, st: s.st || '', at: s.at || 0, note: s.note || '', optional: !!s.optional });
    return out;
  }
  function jobName(id) {
    const D = window.TMJobsData;
    const j = D && D.JOBS ? D.JOBS.find((x) => x.id === id) : null;
    return j ? j.name : '';
  }
  function planSteps(rec) {
    const D = window.TMJobsData;
    const p = D && D.plan ? D.plan(rec.job, rec.answers || {}) : null;
    return p ? p.steps.map((s) => ({ id: s.id, title: s.title, optional: !!s.optional })) : [];
  }

  // ---------- build ----------
  function invalidate() {
    built = null; builtTicket = null; pdfSaved = false; sentOk = false; buildSeq++;
    els.preview.innerHTML = '';
    els.pdf.disabled = true; els.print.disabled = true; els.save.disabled = true; els.syncro.disabled = true;
    els.reveal.hidden = true;
    els.seg.hidden = true;
    setSent(null);
    els.unsent.hidden = true; els.unsent.textContent = '';
  }

  async function build(opts) {
    if (loading) return;
    const B = window.TMReportBuild;
    if (!B) { toast('The report could not be built. Restart TM Toolset and try again.', 'error'); return; }
    loading = true;
    invalidate();
    const seq = buildSeq;
    els.status.hidden = false;
    els.build.disabled = true;
    try {
      const t = ticketNow();
      const rec = window.TMJobRecord && window.TMJobRecord.forTicket ? await safe(window.TMJobRecord.forTicket(t), 20000) : null;
      const since = rec && rec.startedAt ? rec.startedAt : 0;
      const infP = window.inform && window.inform.runFast ? window.inform.runFast() : null;
      const [inf, dr, bat, cr, dev, priv, bios, net, brand, held, snap, scan] = await Promise.all([
        safe(infP, 90000),
        safe(window.drives && window.drives.list(), 90000),
        safe(window.battery && window.battery.list(), 90000),
        safe(window.crash && window.crash.list(), 90000),
        safe(window.devices && window.devices.list(), 90000),
        safe(window.privacy && window.privacy.scan(), 90000),
        safe(window.bios && window.bios.info && window.bios.info(), 60000),
        safe(window.net && window.net.info && window.net.info(), 60000),
        safe(window.report && window.report.branding && window.report.branding(), 10000),
        safe(window.report && window.report.backupHeld && window.report.backupHeld({ ticketNumber: t ? t.number : '' }), 10000),
        safe(window.report && window.report.snapshot && window.report.snapshot({ since, pending: false }), 35000),
        safe(window.report && window.report.scanFacts && window.report.scanFacts(), 10000),
      ]);
      let infRes = inf;
      if (!okData(infRes) && window.TMPrefetch && window.TMPrefetch.peekFirst) {
        const pk = window.TMPrefetch.peekFirst('informFast') || window.TMPrefetch.peekFirst('inform');
        if (pk && pk.p) infRes = await safe(pk.p, 20000);
      }
      if (seq !== buildSeq) return; // the ticket changed while reading
      const { live, nowSnap } = digest({ inf: infRes, dr, bat, cr, dev, priv, bios, net, snap, scan });
      const f = window.TMJobs && window.TMJobs.forReport ? window.TMJobs.forReport() : null;
      let job = null, steps = null;
      if (rec) {
        job = { id: rec.job, name: jobName(rec.job) };
        steps = f && f.run === rec.run ? flatSteps(f) : planSteps(rec);
      } else if (f && !t) {
        job = { id: f.id, name: f.name };
        steps = flatSteps(f);
      }
      let qc = null, intake = null;
      try { qc = window.tmChecklist && window.tmChecklist.getForReport ? window.tmChecklist.getForReport('qc') : null; } catch { qc = null; }
      try { intake = window.tmChecklist && window.tmChecklist.getForReport ? window.tmChecklist.getForReport('intake') : null; } catch { intake = null; }
      const branding = okData(brand) || {};
      const fieldNum = (els.ticket.value || '').trim();
      const ticketNumber = /^\d{1,10}$/.test(fieldNum) ? fieldNum : (t && t.number != null ? String(t.number) : '');
      const data = {
        now: Date.now(), job, record: rec, steps,
        customer: (els.customer.value || '').trim() || (t && t.customerName) || '',
        ticketNumber, technician: (els.tech.value || '').trim() || (rec && rec.tech) || '',
        notes: (els.notes.value || '').trim(),
        branding, live, nowSnap, qc, intake,
        backupHeld: okData(held), partial: opts && opts.partial ? opts.partial : null,
        startedAt: f && !rec && !t ? f.startedAt : 0,
      };
      const m = B.model(data);
      const customerBody = B.customerHtml(m);
      built = {
        seq, ticket: t ? { id: t.id, number: t.number, customerId: t.customerId, customerName: t.customerName } : null,
        ticketNumber, customerField: (els.customer.value || '').trim(),
        customerBody, technicianBody: B.technicianHtml(m),
        standalone: B.standalone(customerBody, 'Service Report' + (ticketNumber ? ' – Ticket #' + ticketNumber : '')),
        syncroCustomer: B.syncroCustomerHtml(m), syncroTech: B.syncroTechHtml(m),
        storedRecord: !!(rec && !rec.memoryOnly),
      };
      builtTicket = built.ticket;
      show('customer');
      els.seg.hidden = false;
      els.pdf.disabled = false; els.print.disabled = false; els.save.disabled = false; els.syncro.disabled = posting;
      els.build.classList.remove('btn--primary'); els.build.classList.add('btn--ghost');
      els.pdf.classList.remove('btn--ghost'); els.pdf.classList.add('btn--primary');
      if (builtTicket) { els.unsent.textContent = 'Not sent to ticket #' + builtTicket.number + ' yet.'; els.unsent.hidden = false; }
    } catch (e) {
      toast('The report could not be built: ' + ((e && e.message) || e) + '. Try again.', 'error');
    } finally {
      loading = false; els.build.disabled = false; els.status.hidden = true;
    }
  }

  function show(which) {
    view = which === 'technician' ? 'technician' : 'customer';
    for (const b of els.segBtns) b.setAttribute('aria-pressed', String(b.dataset.copy === view));
    if (!built) { els.preview.innerHTML = ''; return; }
    // Both copies are built by report-build.js, which escapes every value.
    els.preview.innerHTML = view === 'technician' ? built.technicianBody : built.customerBody;
  }

  // Saved, printed or sent: record it and tick the job's report step, but only
  // for the job this report belongs to.
  function markReported(how, which) {
    const rep = which || built;
    if (!rep) return;
    const bt = rep.ticket;
    let cur = null;
    try { cur = window.TMJobRecord && window.TMJobRecord.current ? window.TMJobRecord.current() : null; } catch { cur = null; }
    const mine = !!(cur && ((cur.ticket && bt && String(cur.ticket.id) === String(bt.id)) || (!cur.ticket && !bt)));
    try {
      if (mine) window.TMJobRecord.reported(how);
      else if (bt && rep.storedRecord && window.jobRecord && window.jobRecord.update) {
        window.jobRecord.update({ ticketId: String(bt.id), ticketNumber: String(bt.number), ops: [{ op: 'reported', how, step: true }] }).catch(() => {});
      }
    } catch { /* the report itself is done; the record is best effort */ }
    if ((mine || !cur) && window.TMJobs) window.TMJobs.signal('report', { text: 'Report made', kind: 'ok' });
  }

  function doPrint() {
    if (!built) return;
    // Always the customer's copy, whichever copy is on screen.
    const was = view;
    show('customer');
    try { window.print(); } finally { show(was); }
    markReported('printed');
  }

  async function doPdf() {
    if (!built || pdfBusy) return;
    if (!window.report || !window.report.savePdf) { toast('Saving a PDF is not available. Restart TM Toolset and try again.', 'error'); return; }
    const mine = built;
    pdfBusy = true;
    const label = els.pdf.textContent;
    els.pdf.disabled = true; els.pdf.textContent = 'Making the PDF…';
    try {
      const res = await window.report.savePdf({ html: mine.standalone, ticket: mine.ticketNumber });
      if (res && res.ok) {
        if (built === mine) { pdfSaved = true; els.reveal.hidden = false; }
        toast('Saved ' + ((res.data && res.data.name) || 'the PDF') + '.');
        if (built === mine) { markReported('saved'); refreshSentPdf(); }
      } else if (!(res && res.cancelled)) {
        toast((res && res.error) || 'The PDF could not be saved. Try again.', 'error');
      }
    } catch (e) {
      toast('The PDF could not be saved: ' + ((e && e.message) || e) + '. Try again.', 'error');
    } finally {
      pdfBusy = false; els.pdf.textContent = label; els.pdf.disabled = !built;
    }
  }

  async function reveal() {
    if (!pdfSaved) { toast('Save the report as a PDF first.', 'error'); return; }
    try {
      const r = window.report && window.report.revealPdf ? await window.report.revealPdf() : null;
      if (!r || !r.ok) toast((r && r.error) || 'The folder could not be opened.', 'error');
    } catch { toast('The folder could not be opened.', 'error'); }
  }

  async function doSave() {
    if (!built) return;
    const mine = built;
    try {
      // The customer's name never goes in the file name; main adds the ticket number and the time.
      const res = await window.report.saveHtml({ html: mine.standalone, name: 'Service-Report', ticket: mine.ticketNumber });
      if (res && res.cancelled) return;
      if (res && res.ok) { toast('Report saved.'); if (built === mine) markReported('saved'); }
      else toast('The report was not saved: ' + ((res && res.error) || 'unknown error') + '. Try again.', 'error');
    } catch (e) { toast('The report was not saved: ' + ((e && e.message) || e) + '. Try again.', 'error'); }
  }

  // ---------- Send to Syncro: a private technician note, then a public summary ----------
  function setSent(kind, title, body) {
    const box = els.sent;
    box.textContent = '';
    if (!kind) { box.hidden = true; box.className = 'rep-sent'; return; }
    box.className = 'rep-sent rep-sent--' + kind;
    box.appendChild(el('b', null, title));
    box.appendChild(el('span', null, body));
    if (kind === 'ok') {
      const row = el('div', 'rep-sent__actions');
      const b = el('button', 'btn btn--ghost btn--sm', pdfSaved ? 'Show the PDF in its folder' : 'Save as PDF');
      b.type = 'button';
      b.id = 'reportSentPdf';
      b.addEventListener('click', () => (pdfSaved ? reveal() : doPdf()));
      row.appendChild(b);
      box.appendChild(row);
    }
    box.hidden = false;
  }
  function refreshSentPdf() {
    const b = document.getElementById('reportSentPdf');
    if (b && pdfSaved) { b.textContent = 'Show the PDF in its folder'; if (sentOk) reveal(); }
  }

  async function doSyncro() {
    if (posting || !built) return;
    if (!builtTicket) {
      toast('Load the ticket in the box at the top, then build the report again before sending it to Syncro.', 'error');
      return;
    }
    // Refuse if the loaded ticket has changed since the report was built, or the
    // ticket box no longer matches: the report is about one customer's PC.
    const nowTicket = ticketNow();
    const fieldNum = (els.ticket.value || '').trim();
    if (!nowTicket || String(nowTicket.id) !== String(builtTicket.id) || (fieldNum && String(builtTicket.number) !== fieldNum)) {
      toast('This report was built for ticket #' + builtTicket.number + '. Build it again for the ticket you want before sending it.', 'error');
      return;
    }
    // The name printed on the report must be the ticket's customer.
    const fieldCust = (els.customer.value || '').trim();
    const tktCust = String(builtTicket.customerName || '').trim();
    if (fieldCust && tktCust && fieldCust.toLowerCase() !== tktCust.toLowerCase()) {
      toast('The Customer box does not match the loaded ticket #' + builtTicket.number + '. Correct it and build the report again.', 'error');
      return;
    }
    if (!(window.syncro && window.syncro.postNote && window.syncro.lookup)) { toast('Syncro is not set up. Add it in Settings.', 'error'); return; }
    const tk = builtTicket;
    const mine = built;
    const btn = els.syncro;
    const label = btn.textContent;
    posting = true;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Post this report'))) return;
      // Ask Syncro again that this number is still this ticket and customer.
      const res = await window.syncro.lookup({ number: tk.number });
      const liveTk = res && res.ok && res.ticket;
      const now1 = ticketNow();
      if (!liveTk || String(liveTk.id) !== String(tk.id) || !now1 || String(now1.id) !== String(tk.id) || String(liveTk.customerId || '') !== String(tk.customerId || '')) {
        toast('Ticket #' + tk.number + ' could not be confirmed in Syncro, so nothing was posted. Pick the ticket again.', 'error');
        return;
      }
      const go = window.tmConfirm ? await window.tmConfirm({
        title: 'Send the report to ticket #' + tk.number + '?',
        message: '• Your technician copy goes on as a private note.\n• A summary for the customer goes on as a public comment. The customer can see it in the Syncro portal, and Syncro may email it to them, depending on your Syncro settings.\n\nAttach the saved PDF to the ticket yourself afterwards.',
        okLabel: 'Send both', cancelLabel: 'Cancel',
      }) : true;
      if (!go) return;
      // The question named ticket #tk. If the top bar or the report changed while it was open, stop.
      const now2 = ticketNow();
      if (!now2 || String(now2.id) !== String(tk.id) || built !== mine) {
        toast('The ticket or the report changed, so nothing was posted. Build the report again.', 'error');
        return;
      }
      const a = await window.syncro.postNote({ ticketId: tk.id, subject: 'Service Report (technician copy)', body: mine.syncroTech, hidden: true });
      if (!a || !a.ok) {
        toast('Nothing was posted to ticket #' + tk.number + ': ' + ((a && (a.message || a.error)) || 'Syncro did not answer') + '. Check Syncro in Settings, then try again.', 'error');
        return;
      }
      const b = await window.syncro.postNote({ ticketId: tk.id, subject: 'Service Report', body: mine.syncroCustomer, hidden: false });
      if (!b || !b.ok) {
        const why = 'Your technician copy was posted as a private note, but the customer’s summary was not: ' + ((b && (b.message || b.error)) || 'Syncro did not answer') + '. Add the summary in Syncro yourself, so the private note is not posted twice.';
        if (built === mine) setSent('warn', 'Only your copy was sent to ticket #' + tk.number, why);
        else toast('Only your copy was sent to ticket #' + tk.number + '. ' + why, 'error');
        return;
      }
      markReported('posted', mine);
      // The ticket was changed or cleared while posting: the report on screen has gone, so say it here.
      if (built !== mine) { toast('Report sent to ticket #' + tk.number + ': your copy as a private note, the summary as a public comment.'); return; }
      sentOk = true;
      setSent('ok', 'Sent to ticket #' + tk.number, 'Your detailed copy is a private note and the customer’s summary is a public comment. To attach the PDF, drag it onto the ticket in Syncro.');
      els.unsent.hidden = true;
      if (pdfSaved) reveal();
    } catch (e) {
      toast('Syncro error: ' + ((e && e.message) || e) + '. Try again.', 'error');
    } finally {
      posting = false;
      btn.textContent = label;
      // Only offer the button again while a report is still built for a ticket.
      btn.disabled = !(built && builtTicket);
    }
  }

  // ---------- technician name and the note to the customer ----------
  async function loadTech() {
    if (techLoaded || !window.report || !window.report.branding) return;
    techLoaded = true;
    try {
      const r = await window.report.branding();
      const n = r && r.ok && r.data ? r.data.technician : '';
      if (n && !els.tech.value) els.tech.value = n;
    } catch { /* the box stays empty */ }
  }
  async function saveTech() {
    const name = (els.tech.value || '').trim();
    let r = null;
    try {
      r = window.TMJobRecord && window.TMJobRecord.setTechnician ? await window.TMJobRecord.setTechnician(name)
        : (window.report && window.report.setTechnician ? await window.report.setTechnician({ name }) : null);
    } catch (e) { r = { ok: false, error: (e && e.message) || 'The name could not be saved.' }; }
    if (r && r.ok === false) toast(r.error || 'The name could not be saved.', 'error');
  }
  async function loadNote(t) {
    recordTicket = null;
    try {
      const rec = window.TMJobRecord && window.TMJobRecord.forTicket ? await window.TMJobRecord.forTicket(t || null) : null;
      const now = ticketNow();
      if (String((now && now.id) || '') !== String((t && t.id) || '')) return; // the ticket changed meanwhile
      recordTicket = { id: t ? String(t.id) : null, exists: !!rec, stored: !!(rec && !rec.memoryOnly) };
      if (rec && typeof rec.notes === 'string' && !els.notes.value) els.notes.value = rec.notes;
    } catch { /* nothing to load */ }
  }
  // The note is kept with the ticket's job record, so it is still there after a
  // restart. Only the job running for this ticket, or a record already on the
  // stick for it, takes it.
  function saveNote() {
    const text = (els.notes.value || '').slice(0, 2000);
    const t = ticketNow();
    let cur = null;
    try { cur = window.TMJobRecord && window.TMJobRecord.current ? window.TMJobRecord.current() : null; } catch { cur = null; }
    try {
      if (cur && ((cur.ticket && t && String(cur.ticket.id) === String(t.id)) || (!cur.ticket && !t))) window.TMJobRecord.setNotes(text);
      else if (t && recordTicket && recordTicket.stored && recordTicket.id === String(t.id) && window.jobRecord && window.jobRecord.update) {
        window.jobRecord.update({ ticketId: String(t.id), ticketNumber: String(t.number), ops: [{ op: 'notes', text }] }).catch(() => {});
      }
    } catch { /* best effort */ }
  }

  function open(o) {
    const tab = document.querySelector('.tab[data-tab="report"]');
    if (tab) tab.click();
    if (o && o.build) build();
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.customer = $('#repCustomer'); els.ticket = $('#repTicket'); els.tech = $('#repTech'); els.notes = $('#repNotes');
    els.build = $('#repBuild'); els.pdf = $('#repPdf'); els.print = $('#repPrint'); els.save = $('#repSave'); els.syncro = $('#repSyncro'); els.reveal = $('#repReveal');
    els.status = $('#reportStatus'); els.preview = $('#reportPreview');
    els.seg = $('#reportSeg'); els.sent = $('#reportSent'); els.unsent = $('#reportUnsent');
    if (!els.preview || !els.pdf) return;
    els.segBtns = Array.from(els.seg.querySelectorAll('button[data-copy]'));

    // Report CSS goes on through a constructable stylesheet: a <style> element
    // is refused by the strict style-src CSP, adoptedStyleSheets are not.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync((window.TMReportBuild && window.TMReportBuild.REPORT_CSS) || '');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch { /* the preview shows unstyled */ }

    els.build.addEventListener('click', () => build());
    els.pdf.addEventListener('click', doPdf);
    els.print.addEventListener('click', doPrint);
    els.save.addEventListener('click', doSave);
    els.syncro.addEventListener('click', doSyncro);
    els.reveal.addEventListener('click', reveal);
    for (const b of els.segBtns) b.addEventListener('click', () => show(b.dataset.copy));
    // A held Enter repeats the click: only the first press posts.
    els.syncro.addEventListener('keydown', (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });
    els.tech.addEventListener('change', saveTech);
    els.notes.addEventListener('input', () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 800); });

    // When the ticket in the top bar changes (or is cleared), the report starts
    // again: otherwise the previous customer's name, ticket number, note and
    // report stay on screen and could be printed, saved or sent for the next one.
    let lastTicketId;
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange((t) => {
        const id = (t && t.id) || null;
        if (lastTicketId === undefined) { lastTicketId = id; return; } // first call on subscribe
        if (id === lastTicketId) return;
        lastTicketId = id;
        clearTimeout(noteTimer);
        els.customer.value = (t && t.customerName) || '';
        els.ticket.value = (t && t.number) || '';
        els.notes.value = '';
        invalidate();
        loadNote(t);
      });
    }

    // Pre-fill customer, ticket, technician and note when the tab opens.
    const tab = document.querySelector('.tab[data-tab="report"]');
    if (tab) tab.addEventListener('click', () => {
      const t = ticketNow();
      if (t) {
        if (!els.customer.value && t.customerName) els.customer.value = t.customerName;
        if (!els.ticket.value && t.number) els.ticket.value = t.number;
      }
      loadTech();
      if (!els.notes.value) loadNote(t);
    });
  });

  window.TMReport = { open, build: (o) => build(o) };
})();
