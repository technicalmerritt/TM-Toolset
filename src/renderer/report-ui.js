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
  let finishing = false;  // the checks after Finish are running
  let attachBusy = false; // the PDF is being added to the ticket through OneDrive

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
      // Drive Health's one verdict (tmDriveHealth = tmDriveAssess, with any
      // surface read test). The shop's stick is left out; other USB drives are
      // listed after the customer's own and never count against the PC.
      const isExt = (x) => { try { return !!(window.tmDriveExternal && window.tmDriveExternal(x)); } catch { return false; } };
      const own = dr.drives.filter((x) => x && x.appStick !== true);
      live.drives = own.filter((x) => !isExt(x)).concat(own.filter(isExt)).map((x) => {
        let h = null;
        try { h = window.tmDriveHealth ? window.tmDriveHealth(x) : null; } catch { h = null; }
        return { model: x.model || '', sizeGB: num(x.sizeGB), health: h == null ? null : h, temp: num(x.temperatureC), sys: arr(x.volumes).some((v) => v && /^c:?$/i.test(String(v.drive || ''))), ext: isExt(x) };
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
      // Rated the Privacy tab's way (TMPrivacy.rate, via the job record's reader).
      const p = window.TMJobRecord && window.TMJobRecord.readingsOf ? (window.TMJobRecord.readingsOf('privacy', r.priv, false) || {}).privacy : null;
      if (p && p.total > 0) live.privacy = { priv: p.priv, total: p.total };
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
    const out = p ? p.steps.map((s) => ({ id: s.id, title: s.title, optional: !!s.optional })) : [];
    // Steps added from another job (Won't start → quote and repair) are in the
    // record's ticks but not in the job's own plan: list them too.
    const have = new Set(out.map((s) => s.id));
    const recSteps = rec.steps && typeof rec.steps === 'object' ? rec.steps : {};
    for (const id of Object.keys(recSteps)) {
      if (have.has(id) || !D || !D.STEPS || !Object.prototype.hasOwnProperty.call(D.STEPS, id)) continue;
      out.push({ id, title: D.STEPS[id].title, optional: false });
      have.add(id);
    }
    return out;
  }

  // The Notes text offered when the labour timer is stopped from the Sent box.
  function timerNote(job, steps, rec) {
    // After Finish the ticks are in the job record; mid-job, in the step list.
    const recSteps = rec && rec.steps && typeof rec.steps === 'object' ? rec.steps : {};
    const live = arr(steps).filter((x) => x && x.st);
    const n = live.length
      ? live.filter((x) => x.st === 'done' && x.id !== 'report').length
      : Object.keys(recSteps).filter((k) => k !== 'report' && recSteps[k] && recSteps[k].st === 'done').length;
    const head = job && job.name ? job.name + ': ' + n + (n === 1 ? ' task' : ' tasks') + ' done. ' : '';
    return (head + 'Report sent.').slice(0, 200);
  }

  // ---------- Low-spec PC ----------
  // Asks the Low-spec PC engine where its run has got to and what it wrote for
  // the report. The builder (TMReportBuild.lowSpecFacts) keeps only what the
  // customer report may carry. `since` is when this report's job started.
  async function lowSpecFacts(since) {
    const L = window.lowSpec, B = window.TMReportBuild;
    if (!L || !B || !B.lowSpecFacts || typeof L.result !== 'function' || typeof L.status !== 'function') return null;
    const [st, res] = await Promise.all([safe(L.status(), 15000), safe(L.result(), 15000)]);
    return B.lowSpecFacts(okData(st), okData(res), since, Date.now());
  }

  // ---------- build ----------
  function invalidate() {
    built = null; builtTicket = null; pdfSaved = false; sentOk = false; buildSeq++;
    els.preview.innerHTML = '';
    els.pdf.disabled = true; els.print.disabled = true; els.save.disabled = true; els.syncro.disabled = true;
    if (els.present) els.present.disabled = true;
    // Show customer on the report ends if the report goes.
    if (window.tmPresent && window.tmPresent.from() === 'report') window.tmPresent.leave();
    els.reveal.hidden = true;
    els.seg.hidden = true;
    setSent(null);
    els.unsent.hidden = true; els.unsent.textContent = '';
  }

  async function build(opts) {
    if (loading || (finishing && !(opts && opts.fromFinish))) return;
    const B = window.TMReportBuild;
    if (!B) { toast('The report could not be built. Restart TM Toolset and try again.', 'error'); return; }
    loading = true;
    invalidate();
    if (!(opts && opts.fromFinish)) showProg(false);
    const seq = buildSeq;
    els.status.hidden = false;
    els.build.disabled = true;
    try {
      const t = ticketNow();
      const rec = window.TMJobRecord && window.TMJobRecord.forTicket ? await safe(window.TMJobRecord.forTicket(t), 20000) : null;
      const since = rec && rec.startedAt ? rec.startedAt : 0;
      // Right after Finish, the checks have just read all of this: use those
      // reads rather than running everything a second time.
      const raw = (opts && opts.raw) || {};
      const read = (key, fn) => (raw[key] ? raw[key] : fn());
      const infP = read('informFast', () => (window.inform && window.inform.runFast ? window.inform.runFast() : null));
      const liveJob = window.TMJobs && window.TMJobs.forReport ? window.TMJobs.forReport() : null;
      const [inf, dr, bat, cr, dev, priv, bios, net, brand, held, snap, scan, lowspec] = await Promise.all([
        safe(infP, 90000),
        safe(read('drives', () => window.drives && window.drives.list()), 90000),
        safe(read('battery', () => window.battery && window.battery.list()), 90000),
        safe(read('crash', () => window.crash && window.crash.list()), 90000),
        safe(read('devices', () => window.devices && window.devices.list()), 90000),
        safe(read('privacy', () => window.privacy && window.privacy.scan()), 90000),
        safe(window.bios && window.bios.info && window.bios.info(), 60000),
        safe(window.net && window.net.info && window.net.info(), 60000),
        safe(window.report && window.report.branding && window.report.branding(), 10000),
        safe(window.report && window.report.backupHeld && window.report.backupHeld({ ticketNumber: t ? t.number : '' }), 10000),
        safe(read('snapshot', () => window.report && window.report.snapshot && window.report.snapshot({ since, pending: false })), 35000),
        safe(window.report && window.report.scanFacts && window.report.scanFacts(), 10000),
        safe(lowSpecFacts(since || (liveJob && liveJob.startedAt) || 0), 20000),
      ]);
      let infRes = inf;
      if (!okData(infRes) && window.TMPrefetch && window.TMPrefetch.peekFirst) {
        const pk = window.TMPrefetch.peekFirst('informFast') || window.TMPrefetch.peekFirst('inform');
        if (pk && pk.p) infRes = await safe(pk.p, 20000);
      }
      if (seq !== buildSeq) return; // the ticket changed while reading
      const { live, nowSnap } = digest({ inf: infRes, dr, bat, cr, dev, priv, bios, net, snap, scan });
      const f = window.TMJobs && window.TMJobs.forReport ? window.TMJobs.forReport() : null;
      let job = null, steps = null, part = null;
      if (rec) {
        job = { id: rec.job, name: jobName(rec.job) };
        steps = f && f.run === rec.run ? flatSteps(f) : planSteps(rec);
        if (f && f.run === rec.run) part = f.part || null;
      } else if (f && !t) {
        job = { id: f.id, name: f.name };
        steps = flatSteps(f);
        part = f.part || null;
      }
      let qc = null, intake = null;
      try { qc = window.tmChecklist && window.tmChecklist.getForReport ? window.tmChecklist.getForReport('qc') : null; } catch { qc = null; }
      try { intake = window.tmChecklist && window.tmChecklist.getForReport ? window.tmChecklist.getForReport('intake') : null; } catch { intake = null; }
      const branding = okData(brand) || {};
      const fieldNum = (els.ticket.value || '').trim();
      const ticketNumber = /^\d{1,10}$/.test(fieldNum) ? fieldNum : (t && t.number != null ? String(t.number) : '');
      const data = {
        now: Date.now(), job, record: rec, steps, part,
        customer: (els.customer.value || '').trim() || (t && t.customerName) || '',
        ticketNumber, technician: (els.tech.value || '').trim() || (rec && rec.tech) || '',
        notes: (els.notes.value || '').trim(),
        branding, live, nowSnap, qc, intake, lowspec: lowspec || null,
        backupHeld: okData(held), partial: opts && opts.partial ? opts.partial : null,
        startedAt: f && !rec && !t ? f.startedAt : 0,
        // This session's load test readings (numbers only), when the job
        // record has none: no record, or the record of the job running now.
        thermal: (!rec || (f && f.run === rec.run)) && window.TMThermal ? window.TMThermal.readings() : null,
      };
      const m = B.model(data);
      const customerBody = B.customerHtml(m);
      built = {
        seq, ticket: t ? { id: t.id, number: t.number, customerId: t.customerId, customerName: t.customerName } : null,
        ticketNumber, customerField: (els.customer.value || '').trim(),
        customerBody, technicianBody: B.technicianHtml(m),
        title: m.title || 'Service Report',
        standalone: B.standalone(customerBody, (m.title || 'Service Report') + (ticketNumber ? ' – Ticket #' + ticketNumber : '')),
        syncroCustomer: B.syncroCustomerHtml(m), syncroTech: B.syncroTechHtml(m), syncroTechOnly: B.syncroTechHtml(m, { privateOnly: true }),
        // What of THIS build is already on the ticket, so a second press never
        // posts the same note twice.
        posted: { tech: false, cust: false, privateOnly: false, pdf: false },
        storedRecord: !!(rec && !rec.memoryOnly),
        timerNote: timerNote(job, steps, rec),
      };
      builtTicket = built.ticket;
      show('customer');
      els.seg.hidden = false;
      els.pdf.disabled = false; els.print.disabled = false; els.save.disabled = false; els.syncro.disabled = posting;
      if (els.present) els.present.disabled = false;
      els.build.classList.remove('btn--primary'); els.build.classList.add('btn--ghost');
      els.pdf.classList.remove('btn--ghost'); els.pdf.classList.add('btn--primary');
      if (builtTicket) { els.unsent.textContent = 'Not sent to ticket #' + builtTicket.number + ' yet.'; els.unsent.hidden = false; }
    } catch (e) {
      toast('The report could not be built: ' + ((e && e.message) || e) + '. Try again.', 'error');
    } finally {
      loading = false; els.build.disabled = finishing; els.status.hidden = true;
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
    if ((mine || !cur) && window.TMJobs) {
      window.TMJobs.signal('report', { text: 'Report made', kind: 'ok' });
      // "Post the summary to the ticket" (after Finish) is the report sent to Syncro.
      if (how === 'posted') window.TMJobs.signal('posted', { text: 'Sent to Syncro', kind: 'ok' });
    }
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
  function setSent(kind, title, body, actions) {
    const box = els.sent;
    // A button in the box had the focus (Try again, Sign in): redrawing the
    // box removes it, so put the focus back in the box rather than lose it.
    const hadFocus = !!(kind && document.activeElement && box.contains(document.activeElement));
    box.textContent = '';
    if (!kind) { box.hidden = true; box.className = 'rep-sent'; return; }
    box.className = 'rep-sent rep-sent--' + kind;
    box.appendChild(el('b', null, title));
    box.appendChild(el('span', null, body));
    if (kind !== 'ok' && Array.isArray(actions) && actions.length) {
      const row = el('div', 'rep-sent__actions');
      for (const a of actions) {
        const b = el('button', 'btn btn--sm ' + (a.primary ? 'btn--primary' : 'btn--ghost'), a.label);
        b.type = 'button';
        if (a.id) b.id = a.id;
        b.addEventListener('click', a.onClick);
        row.appendChild(b);
      }
      box.appendChild(row);
    } else if (kind === 'ok') {
      const row = el('div', 'rep-sent__actions');
      const b = el('button', 'btn btn--ghost btn--sm', pdfSaved ? 'Show the PDF in its folder' : 'Save as PDF');
      b.type = 'button';
      b.id = 'reportSentPdf';
      b.addEventListener('click', () => (pdfSaved ? reveal() : doPdf()));
      row.appendChild(b);
      timerButton(row);
      box.appendChild(row);
      statusPicker(box);
    }
    box.hidden = false;
    if (hadFocus) {
      const first = box.querySelector('button');
      try { if (first) first.focus(); else { box.tabIndex = -1; box.focus(); } } catch { /* ignore */ }
    }
  }

  // ---------- after sending: stop the timer, set the status (each only on a click) ----------
  function sameTicket(tk) {
    const now = ticketNow();
    return !!(tk && now && String(now.id) === String(tk.id) && built && builtTicket === tk);
  }
  function timerButton(row) {
    const T = window.tmTicketTimer;
    const tk = builtTicket;
    if (!T || !tk || !T.isRunning(tk.id)) return;
    const b = el('button', 'btn btn--ghost btn--sm', 'Stop the labour timer…');
    b.type = 'button';
    b.id = 'reportSentTimer';
    b.addEventListener('click', () => {
      if (!sameTicket(tk)) { toast('Ticket #' + tk.number + ' is no longer loaded. Stop the timer from the ticket bar.', 'error'); return; }
      if (!T.isRunning(tk.id)) { toast('The labour timer on ticket #' + tk.number + ' is not running any more.'); b.remove(); return; }
      // Opens the usual Stop dialog with the note filled in; it asks before anything is logged.
      T.openStop(built.timerNote || 'Report sent.');
    });
    row.appendChild(b);
  }
  async function statusPicker(box) {
    const api = window.syncroTicket;
    const tk = builtTicket;
    const mine = built;
    if (!api || !api.statuses || !api.setStatus || !tk) return;
    let names = null;
    try { const r = await api.statuses(); names = r && r.ok && r.data && Array.isArray(r.data.statuses) ? r.data.statuses.filter((x) => typeof x === 'string' && x) : null; } catch { names = null; }
    if (!names || !names.length || built !== mine || els.sent !== box || box.hidden) return;
    const wrap = el('div', 'rep-sent__status');
    const lab = el('label', 'rep-sent__label');
    lab.appendChild(el('span', null, 'Set the ticket status'));
    const sel = el('select', 'select');
    sel.id = 'reportSentStatus';
    const none = el('option', null, 'Choose a status'); none.value = '';
    sel.appendChild(none);
    for (const n of names) { const o = el('option', null, n); o.value = n; sel.appendChild(o); }
    const pick = names.find((n) => /ready|collect/i.test(n));
    sel.value = pick || '';
    lab.appendChild(sel);
    const go = el('button', 'btn btn--ghost btn--sm', 'Set status');
    go.type = 'button';
    go.id = 'reportSentSetStatus';
    go.addEventListener('click', () => setTicketStatus(tk, sel, go, names));
    wrap.append(lab, go);
    box.appendChild(wrap);
  }
  let statusBusy = false;
  async function setTicketStatus(tk, sel, go, names) {
    if (statusBusy) return;
    const next = sel.value;
    if (!next || !names.includes(next)) { toast('Choose a status first.', 'error'); try { sel.focus(); } catch { /* ignore */ } return; }
    if (!sameTicket(tk)) { toast('Ticket #' + tk.number + ' is no longer loaded, so the status was not changed. Load it again first.', 'error'); return; }
    statusBusy = true; go.disabled = true; sel.disabled = true;
    try {
      const guard = window.tmTicketGuard;
      if (guard && typeof guard.confirm === 'function') {
        let ok = false;
        try { ok = await guard.confirm('Change the status of this ticket'); } catch { ok = false; }
        if (!ok) return;
      }
      let yes = false;
      try {
        yes = !!window.tmConfirm && (await window.tmConfirm({
          title: 'Change the status?',
          message: 'Set ticket #' + tk.number + ' to “' + next + '”?\n\nSyncro may email the customer if you have an automation on that status.',
          okLabel: 'Change status', cancelLabel: 'Cancel',
        })) === true;
      } catch { yes = false; }
      if (!yes) return;
      if (!sameTicket(tk)) { toast('The ticket changed, so the status was not changed.', 'error'); return; }
      let r;
      try { r = await window.syncroTicket.setStatus(tk.id, next); } catch { r = { ok: false, error: 'The app could not ask Syncro. Check the ticket in Syncro before trying again.' }; }
      if (r && r.ok) toast('Ticket #' + tk.number + ' set to “' + next + '”.');
      else {
        const why = (r && r.error) || 'Syncro did not answer.';
        toast(/^The status /.test(why) ? why : 'The status of ticket #' + tk.number + ' was not changed. ' + why, 'error');
      }
    } finally {
      statusBusy = false; go.disabled = false; sel.disabled = false;
    }
  }
  function refreshSentPdf() {
    const b = document.getElementById('reportSentPdf');
    if (b && pdfSaved) { b.textContent = 'Show the PDF in its folder'; if (sentOk) reveal(); }
  }

  // ---------- the PDF onto the ticket's Attachments (through OneDrive, in main) ----------
  // Runs only after the notes are on the ticket. It never posts, repeats or
  // undoes a note; a failure here only offers Try again or Sign in.
  const ATTACH_LABEL = 'Add the PDF to the ticket’s attachments (staff only until you make it public in Syncro)';
  const IN_ATTACHMENTS = 'the PDF is in the ticket’s Attachments (staff only until you tick “Make Public on Customer Portal” in Syncro).';
  function attachAvailable() {
    return !!(window.msAccount && typeof window.msAccount.status === 'function' && window.report && typeof window.report.attachToTicket === 'function');
  }
  async function msSignedIn() {
    try { const r = await window.msAccount.status(); return !!(r && r.ok && r.data && r.data.signedIn); } catch { return false; }
  }
  function showPdfAction() {
    return { label: 'Show the PDF in its folder', id: 'reportSentPdf', onClick: () => reveal() };
  }
  function attachSent(tk, how) {
    if (how === 'private') return { title: 'Sent to ticket #' + tk.number + ' as a private note', body: 'Only your detailed copy was posted; the customer cannot see it. ' + IN_ATTACHMENTS.charAt(0).toUpperCase() + IN_ATTACHMENTS.slice(1) };
    if (how === 'summary') return { title: 'Sent to ticket #' + tk.number, body: 'The customer’s summary is a public comment, and ' + IN_ATTACHMENTS };
    return { title: 'Sent to ticket #' + tk.number, body: 'Your detailed copy is a private note, the customer’s summary is a public comment, and ' + IN_ATTACHMENTS };
  }
  function msCardRefresh() {
    try { if (window.tmMsAccount) window.tmMsAccount.refresh(); } catch { /* the Settings card catches up later */ }
  }
  async function startAttach(tk, mine, how) {
    if (!attachAvailable()) return;
    const here = () => built === mine;
    if (attachBusy) {
      // Another report's PDF is still being added (or a sign-in is open). The
      // notes are on the ticket, so say so and offer Try again for the PDF.
      const why = 'TM Toolset is still adding another PDF to a ticket, or waiting for a Microsoft 365 sign-in. When that has finished, press Try again.';
      if (here()) setSent('warn', 'Notes sent to ticket #' + tk.number + ', but the PDF was not added', why,
        [{ label: 'Try again', primary: true, id: 'reportSentRetry', onClick: () => startAttach(tk, mine, how) }, showPdfAction()]);
      else toast('The PDF was not added to ticket #' + tk.number + '. ' + why, 'error');
      return;
    }
    attachBusy = true;
    if (here()) setSent('warn', 'Adding the PDF to ticket #' + tk.number + '…', 'Your notes are on the ticket. Syncro is collecting the PDF from OneDrive; this usually takes under a minute.');
    let r;
    try { r = await window.report.attachToTicket({ ticketNumber: String(tk.number) }); }
    catch { r = { ok: false, error: 'TM Toolset could not ask for the PDF to be added. Click Try again, or add the PDF to the ticket by hand.', code: 'failed', retry: true }; }
    attachBusy = false;
    if (r && r.ok) mine.posted.pdf = true;
    // The sign-in may have been removed meanwhile (Microsoft said it was no longer good).
    msCardRefresh();
    if (!here()) {
      if (r && r.ok) toast('The PDF was added to ticket #' + tk.number + '.');
      else toast('The PDF was not added to ticket #' + tk.number + '. ' + ((r && r.error) || '') + ' Add it to the ticket by hand.', 'error');
      return;
    }
    if (r && r.ok) {
      sentOk = true;
      const m = attachSent(tk, how);
      setSent('ok', m.title, m.body);
      return;
    }
    if (r && r.code === 'signin') {
      setSent('warn', 'Sign in to Microsoft 365 to add the PDF', 'Your notes are on ticket #' + tk.number + '. To add the PDF too, sign in (it opens your web browser) and TM Toolset carries on by itself.',
        [{ label: 'Sign in', primary: true, id: 'reportSentSignIn', onClick: () => signInThenAttach(tk, mine, how) }, showPdfAction()]);
      return;
    }
    const body = r && r.code === 'notCollected'
      ? 'Syncro didn’t collect the PDF within 5 minutes. It may still appear, so refresh the ticket in Syncro. If it isn’t there, press Try again or drag the PDF onto the ticket.'
      : ((r && r.error) || 'Something went wrong. Press Try again, or drag the PDF onto the ticket in Syncro.');
    const acts = [];
    if (!r || r.retry !== false) acts.push({ label: 'Try again', primary: true, id: 'reportSentRetry', onClick: () => startAttach(tk, mine, how) });
    acts.push(showPdfAction());
    setSent('warn', 'Notes sent to ticket #' + tk.number + ', but the PDF was not added', body, acts);
  }
  async function signInThenAttach(tk, mine, how) {
    if (!window.msAccount || typeof window.msAccount.signIn !== 'function') return;
    if (attachBusy) { toast('TM Toolset is still adding another PDF to a ticket, or waiting for a sign-in. Try again when that has finished.', 'error'); return; }
    attachBusy = true;
    if (built === mine) setSent('warn', 'Waiting for you to sign in to Microsoft 365…', 'Finish signing in in your web browser. TM Toolset then adds the PDF to ticket #' + tk.number + ' by itself. It stops waiting after 5 minutes.');
    let r;
    try { r = await window.msAccount.signIn(); } catch { r = { ok: false, error: 'Microsoft 365 sign-in didn’t work. Click Try again.' }; }
    attachBusy = false;
    msCardRefresh();
    if (r && r.ok) { startAttach(tk, mine, how); return; }
    if (built !== mine) { toast('Microsoft 365 sign-in didn’t finish, so the PDF was not added to ticket #' + tk.number + '.', 'error'); return; }
    setSent('warn', 'Notes sent to ticket #' + tk.number + ', but the PDF was not added', (r && r.error) || 'Microsoft 365 sign-in didn’t work. Click Try again.',
      [{ label: 'Try again', primary: true, id: 'reportSentRetry', onClick: () => startAttach(tk, mine, how) }, showPdfAction()]);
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
    if (mine.posted && mine.posted.tech && (mine.posted.cust || mine.posted.privateOnly)) {
      toast('This report is already on ticket #' + tk.number + '. To send a new copy, press Build report first.', 'error');
      return;
    }
    // The private note went on last time but the customer's summary did not:
    // this time only the summary is posted.
    const techDone = !!(mine.posted && mine.posted.tech);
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
      // Unticked by default: the customer's summary goes on as well.
      const privOnly = { label: 'Post a private note only (the customer will not see it)', checked: false };
      // The PDF tick: ticked when signed in to Microsoft 365, greyed out with
      // the reason when not. Left out once this report's PDF is on the ticket.
      let attachBox = null;
      let msReady = false;
      if (attachAvailable() && !mine.posted.pdf) {
        msReady = await msSignedIn();
        attachBox = msReady ? { label: ATTACH_LABEL, checked: true } : { label: ATTACH_LABEL, checked: false, disabled: true, hint: 'Sign in to Microsoft 365 in Settings' };
      }
      const byHand = msReady ? '' : '\n\nAttach the saved PDF to the ticket yourself afterwards.';
      const go = window.tmConfirm ? await window.tmConfirm(techDone ? Object.assign({
        title: 'Post the customer’s summary to ticket #' + tk.number + '?',
        message: '• Your technician copy is already on the ticket as a private note, so it is not posted again.\n• A summary for the customer goes on as a public comment. The customer can see it in the Syncro portal, and Syncro may email it to them, depending on your Syncro settings.',
        okLabel: 'Post summary', cancelLabel: 'Cancel',
      }, attachBox ? { checks: [attachBox] } : {}) : {
        title: 'Send the report to ticket #' + tk.number + '?',
        message: '• Your technician copy goes on as a private note.\n• A summary for the customer goes on as a public comment. The customer can see it in the Syncro portal, and Syncro may email it to them, depending on your Syncro settings.' + byHand,
        checks: attachBox ? [attachBox, privOnly] : [privOnly],
        okLabel: 'Send', cancelLabel: 'Cancel',
      }) : true;
      if (!go) return;
      const privateOnly = !techDone && privOnly.checked === true;
      const wantPdf = !!(attachBox && msReady && attachBox.checked === true);
      // The PDF goes on the ticket from the saved file, so save it first.
      if (wantPdf && !pdfSaved) {
        if (built !== mine) { toast('The ticket or the report changed, so nothing was posted. Build the report again.', 'error'); return; }
        await doPdf();
        if (!pdfSaved || built !== mine) {
          toast('The PDF wasn’t saved, so nothing was posted to ticket #' + tk.number + '. Press Send to Syncro again and save the PDF, or untick “Add the PDF to the ticket’s attachments”.', 'error');
          return;
        }
      }
      // The question named ticket #tk. If the top bar or the report changed while it was open, stop.
      const now2 = ticketNow();
      if (!now2 || String(now2.id) !== String(tk.id) || built !== mine) {
        toast('The ticket or the report changed, so nothing was posted. Build the report again.', 'error');
        return;
      }
      if (!techDone) {
        const a = await window.syncro.postNote({ ticketId: tk.id, subject: (mine.title || 'Service Report') + ' (technician copy)', body: privateOnly ? mine.syncroTechOnly : mine.syncroTech, hidden: true });
        if (!a || !a.ok) {
          toast('Nothing was posted to ticket #' + tk.number + ': ' + ((a && (a.message || a.error)) || 'Syncro did not answer') + '. Check Syncro in Settings, then try again.', 'error');
          return;
        }
        mine.posted.tech = true;
      }
      if (privateOnly) {
        mine.posted.privateOnly = true;
        markReported('posted', mine);
        if (built !== mine) { toast('Report sent to ticket #' + tk.number + ' as a private note only.'); if (wantPdf) startAttach(tk, mine, 'private'); return; }
        els.unsent.hidden = true;
        if (wantPdf) { startAttach(tk, mine, 'private'); return; }
        sentOk = true;
        setSent('ok', 'Sent to ticket #' + tk.number + ' as a private note', 'Only your detailed copy was posted; the customer cannot see it. To attach the PDF, drag it onto the ticket in Syncro.');
        if (pdfSaved) reveal();
        return;
      }
      const b = await window.syncro.postNote({ ticketId: tk.id, subject: mine.title || 'Service Report', body: mine.syncroCustomer, hidden: false });
      if (!b || !b.ok) {
        // While this report is still on screen, pressing Send again posts only
        // the summary. Once it has gone (the ticket changed), a new build would
        // post the private note again, so add the summary in Syncro instead.
        const why = (techDone ? 'The customer’s summary was not posted: ' : 'Your technician copy was posted as a private note, but the customer’s summary was not: ') + ((b && (b.message || b.error)) || 'Syncro did not answer') + '.'
          + (built === mine ? ' Press Send to Syncro again to post only the summary; the private note is not posted twice.' : ' Add the summary in Syncro yourself, so the private note is not posted twice.');
        if (built === mine) setSent('warn', 'Only your copy was sent to ticket #' + tk.number, why);
        else toast('Only your copy was sent to ticket #' + tk.number + '. ' + why, 'error');
        return;
      }
      mine.posted.cust = true;
      markReported('posted', mine);
      // The ticket was changed or cleared while posting: the report on screen has gone, so say it here.
      if (built !== mine) { toast('Report sent to ticket #' + tk.number + ': your copy as a private note, the summary as a public comment.'); if (wantPdf) startAttach(tk, mine, techDone ? 'summary' : 'both'); return; }
      els.unsent.hidden = true;
      if (wantPdf) { startAttach(tk, mine, techDone ? 'summary' : 'both'); return; }
      sentOk = true;
      setSent('ok', 'Sent to ticket #' + tk.number, 'Your detailed copy is a private note and the customer’s summary is a public comment. To attach the PDF, drag it onto the ticket in Syncro.');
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

  // ---------- Finish and make report ----------
  // PC Builder's Customer view is on screen: the report waits until it is
  // closed before it switches tab (the customer must never see it pop up).
  function customerView() {
    if (window.tmPresent) return window.tmPresent.on();
    const p = document.getElementById('panel-pcbuilder');
    return !!(p && !p.hidden && p.getAttribute('data-view') === 'customer');
  }
  function whenTechView(fn) {
    if (!customerView()) { fn(); return; }
    const p = document.getElementById('panel-pcbuilder');
    let done = false;
    let mo = null, iv = null;
    const check = () => {
      if (done || customerView()) return;
      done = true;
      if (mo) mo.disconnect();
      clearInterval(iv);
      fn();
    };
    if (p && window.MutationObserver) { mo = new MutationObserver(check); mo.observe(p, { attributes: true, attributeFilter: ['data-view', 'hidden'] }); }
    iv = setInterval(check, 1000);
  }
  const STATE_WORD = { wait: 'waiting', now: 'checking now', done: 'done', failed: 'could not check', skipped: 'skipped' };
  const STATE_GLYPH = { done: '✓', failed: '!', skipped: '–' };
  function progItem(id, label) {
    const li = el('li', 'rep-prog__item');
    li.dataset.step = id;
    const dot = el('span', 'rep-st rep-st--wait');
    dot.setAttribute('aria-hidden', 'true');
    const name = el('span', 'rep-prog__label', label);
    const word = el('span', 'tm-sr-only', ': ' + STATE_WORD.wait);
    const secs = el('small', 'rep-prog__secs');
    li.append(dot, name, word, secs);
    if (id === 'scan') {
      const sk = el('button', 'job-link rep-prog__skip', 'Skip the Issue Scan');
      sk.type = 'button';
      sk.addEventListener('click', () => {
        try { if (window.TMJobRecord && window.TMJobRecord.skipScan) window.TMJobRecord.skipScan(); } catch { /* ignore */ }
        sk.disabled = true;
        sk.textContent = 'Skipping…';
      });
      li.appendChild(sk);
    }
    return li;
  }
  function progStep(o) {
    if (!o || !o.id) return;
    let li = els.progList.querySelector('li[data-step="' + String(o.id).replace(/[^a-z]/g, '') + '"]');
    if (!li) { li = progItem(String(o.id).replace(/[^a-z]/g, ''), String(o.label || '')); els.progList.appendChild(li); }
    const st = STATE_WORD[o.state] ? o.state : 'wait';
    const dot = li.querySelector('.rep-st');
    dot.className = 'rep-st rep-st--' + st;
    dot.textContent = STATE_GLYPH[st] || '';
    li.querySelector('.rep-prog__label').textContent = String(o.label || '') + (st === 'now' ? '…' : '');
    li.querySelector('.tm-sr-only').textContent = ': ' + STATE_WORD[st];
    li.querySelector('.rep-prog__secs').textContent = (st === 'done' || st === 'failed' || (st === 'skipped' && o.secs)) ? (Number(o.secs) || 0) + ' s' : (st === 'failed' ? '' : '');
    li.classList.toggle('rep-prog__item--failed', st === 'failed');
    const sk = li.querySelector('.rep-prog__skip');
    if (sk && st !== 'wait' && st !== 'now') sk.remove();
  }
  function showProg(on) {
    if (!els.prog) return;
    els.prog.hidden = !on;
    if (on) { els.progList.textContent = ''; els.progMsg.hidden = true; els.progMsg.textContent = ''; }
  }

  // Called by the job's Finish (jobs-ui.js) once the job record is saved.
  // Checks the PC again (the "after" readings), then builds the report from the
  // job record. Nothing is posted, saved or changed in Syncro from here.
  async function finishJob(o) {
    if (finishing || !els.prog) return;
    const R = window.TMJobRecord;
    const jobTicket = o && o.ticket && o.ticket.id != null ? { id: String(o.ticket.id), number: String(o.ticket.number || '') } : null;
    finishing = true;
    clearTimeout(noteTimer);
    invalidate();
    els.build.disabled = true;
    showProg(true);
    whenTechView(() => open());
    let res = null;
    try {
      let rec = null;
      try { rec = R && R.forTicket ? await safe(R.forTicket(jobTicket), 20000) : null; } catch { rec = null; }
      res = R && R.runAfterChecks ? await R.runAfterChecks(progStep, rec ? { record: rec } : {}) : null;
    } catch { res = null; }
    try {
      const t = ticketNow();
      if (jobTicket && (!t || String(t.id) !== jobTicket.id)) {
        // The job's record is kept with its own ticket: build the report there,
        // never on another customer's ticket.
        els.progMsg.textContent = 'This job’s record is kept with ticket #' + jobTicket.number + '. Load ticket #' + jobTicket.number + ' in the top bar, then press Build report.';
        els.progMsg.hidden = false;
        return;
      }
      if (!res) {
        els.progMsg.textContent = 'The PC could not be checked again. Press Build report to make the report from what was recorded.';
        els.progMsg.hidden = false;
        return;
      }
      if (t) {
        if (!els.customer.value && t.customerName) els.customer.value = t.customerName;
        if (!els.ticket.value && t.number) els.ticket.value = t.number;
      }
      // What could not be read goes on the report as well as in the record, so
      // the partial line shows even if the record on the stick lags behind.
      const keys = [];
      try {
        const list = R.afterSteps ? R.afterSteps(true) : [];
        for (const id of arr(res.failed)) { const st = list.find((x) => x.id === id); if (st) keys.push(...(st.scan ? ['scan'] : st.metrics)); }
      } catch { /* the record has them */ }
      finishing = false;
      await build({ fromFinish: true, raw: res.raw || {}, partial: { failed: keys, skipped: arr(res.skipped) } });
      // Keep the list on screen only when something could not be checked.
      if (built && !(res.failed && res.failed.length) && !(res.skipped && res.skipped.length)) showProg(false);
    } finally {
      finishing = false;
      if (!loading) els.build.disabled = false;
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.customer = $('#repCustomer'); els.ticket = $('#repTicket'); els.tech = $('#repTech'); els.notes = $('#repNotes');
    els.build = $('#repBuild'); els.pdf = $('#repPdf'); els.print = $('#repPrint'); els.save = $('#repSave'); els.syncro = $('#repSyncro'); els.reveal = $('#repReveal');
    els.status = $('#reportStatus'); els.preview = $('#reportPreview');
    els.seg = $('#reportSeg'); els.sent = $('#reportSent'); els.unsent = $('#reportUnsent');
    els.prog = $('#reportProg'); els.progList = $('#reportProgList'); els.progMsg = $('#reportProgMsg');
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
    // Show customer: the customer copy only, in bigger type, everything else hidden.
    els.present = $('#repPresent');
    if (els.present) els.present.addEventListener('click', () => {
      if (!built || !window.tmPresent) return;
      show('customer');
      window.tmPresent.set(true, 'report', els.present);
    });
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
        noTicketHint();
        if (lastTicketId === undefined) { lastTicketId = id; return; } // first call on subscribe
        if (id === lastTicketId) return;
        const walkIn = lastTicketId === null && id !== null;
        lastTicketId = id;
        clearTimeout(noteTimer);
        if (walkIn) {
          // A walk-in's ticket was just picked or created (Group C, screen 24): what was
          // typed before is kept. Empty fields are filled; typed ones change only
          // when "Bring it across" says so (fillFrom).
          if (!els.customer.value && !els.ticket.value) { els.customer.value = (t && t.customerName) || ''; els.ticket.value = (t && t.number) || ''; }
        } else {
          els.customer.value = (t && t.customerName) || '';
          els.ticket.value = (t && t.number) || '';
          els.notes.value = '';
        }
        invalidate();
        if (!finishing) showProg(false);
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

  // "No ticket is loaded": a hint under the buttons, so Send to Syncro being off makes sense.
  function noTicketHint() {
    const h = document.getElementById('repNoTicket');
    if (h) h.hidden = !!ticketNow();
  }
  // A walk-in typed something into the report before there was a ticket.
  function walkIn() { return !!(els.customer && (els.customer.value.trim() || els.ticket.value.trim() || els.notes.value.trim())); }
  // "Bring it across": the loaded ticket's customer and number go in.
  function fillFrom(t) {
    const now = ticketNow();
    if (!els.customer || !t || !now || String(now.id) !== String(t.id)) return;
    els.customer.value = now.customerName || '';
    els.ticket.value = now.number || '';
    invalidate();
  }
  // Show customer on the report: only ever the customer copy.
  function customerCopy() { if (els.preview && view !== 'customer') show('customer'); return !!built; }

  window.TMReport = Object.freeze({ open, build: (o) => build(o), finishJob, walkIn, fillFrom, customerCopy, hasReport: () => !!built });
})();
