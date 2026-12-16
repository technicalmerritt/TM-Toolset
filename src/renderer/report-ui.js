'use strict';

(function () {
  const els = {};
  let loading = false;
  let logoSvg = '';
  let standaloneHtml = '';
  // The ticket this report was actually built for. Captured at build() time so a
  // later "Post to Syncro" cannot silently attach it to whatever ticket happens to
  // be loaded in the top bar now (cross-customer leak).
  let builtTicket = null;
  // True while a "Send to Syncro" post is running, so a double click or a held
  // Enter cannot post the same report twice.
  let posting = false;

  const REPORT_CSS = [
    '.report{background:#fff;color:#1a2230;max-width:820px;margin:0 auto;padding:34px 40px;border-radius:10px;box-shadow:0 6px 28px rgba(0,0,0,.28);font-family:"Poppins",system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.5;}',
    '.report__head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #f26419;padding-bottom:14px;}',
    '.report__brand svg,.report__brand img{height:46px;width:auto;display:block;}',
    '.report__brand strong{font-size:17px;color:#1a2230;}',
    '.report__title{text-align:right;}',
    '.report__title h1{margin:0;font-size:22px;color:#1a2230;}',
    '.report__title .sub{color:#6b7280;font-size:12px;}',
    '.report__meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 28px;margin:16px 0;font-size:13px;}',
    '.report__meta div span{color:#6b7280;}.report__meta div b{color:#1a2230;}',
    '.report__verdict{background:#f4f7fb;border-left:4px solid #1f9d55;border-radius:8px;padding:12px 16px;margin:12px 0 4px;font-size:14px;color:#1a2230;}',
    '.report__verdict--warn{border-left-color:#d9822b;}',
    '.rep-sec{margin:20px 0;}',
    '.rep-sec h2{font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;color:#f26419;border-bottom:1px solid #e5e7eb;padding-bottom:5px;margin:0 0 10px;}',
    '.rep-kv{display:grid;grid-template-columns:180px 1fr;gap:5px 12px;font-size:13px;}',
    '.rep-kv .k{color:#6b7280;}.rep-kv .v{color:#1a2230;}',
    '.rep-table{width:100%;border-collapse:collapse;font-size:13px;}',
    '.rep-table th,.rep-table td{text-align:left;padding:6px 8px;border-bottom:1px solid #eceff3;}',
    '.rep-table th{color:#6b7280;font-weight:600;font-size:11px;text-transform:uppercase;}',
    '.rep-pill{font-size:11px;font-weight:700;padding:2px 9px;border-radius:999px;display:inline-block;}',
    '.rep-pill--good{color:#1f7a44;background:#e6f6ed;}',
    '.rep-pill--warn{color:#b45309;background:#fef3c7;}',
    '.rep-pill--bad{color:#b91c1c;background:#fee2e2;}',
    '.rep-line{font-size:13.5px;color:#1a2230;margin:0;}',
    '.rep-notes{white-space:pre-wrap;font-size:13.5px;color:#1a2230;}',
    '.report__foot{margin-top:26px;border-top:1px solid #e5e7eb;padding-top:12px;color:#6b7280;font-size:11px;display:flex;justify-content:space-between;gap:12px;}',
  ].join('');

  // The on-screen preview runs under the app's CSP, which refuses style=""
  // attributes, so the preview marks these few places with classes instead
  // (styled in styles.css, scoped to #reportPreview). The saved report and the
  // Syncro note are read outside the app, so they get back exactly the inline
  // styles they always had. Report text is escaped (no "<"), so these tags can
  // only come from the report's own markup.
  const INLINE_STYLES = [
    ['<td colspan="4" class="rep-muted">', '<td colspan="4" style="color:#6b7280">'],
    ['<span class="rep-muted">', '<span style="color:#6b7280">'],
    ['<p class="rep-line rep-gap-top">', '<p class="rep-line" style="margin-top:8px">'],
    ['<p class="rep-line rep-gap-bottom">', '<p class="rep-line" style="margin-bottom:8px">'],
  ];
  function inlineStyles(html) {
    let out = String(html == null ? '' : html);
    for (const [cls, inline] of INLINE_STYLES) out = out.split(cls).join(inline);
    return out;
  }

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  // The saved report is opened in the customer's own browser, outside the app's
  // content security policy, so it carries its own: no scripts, no network,
  // only its inline styles and embedded images.
  const REPORT_CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';
  const LOGO_DATA_RE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v, d = 0) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }
  function safe(p) { return Promise.resolve(p).then((r) => r).catch(() => null); }
  function $(s) { return document.querySelector(s); }
  function toast(msg, kind) {
    const t = document.getElementById('toast'); if (!t) return;
    t.textContent = msg; t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 3600);
  }
  function healthWord(p) { return p >= 85 ? 'Good' : p >= 55 ? 'Fair' : 'Needs attention'; }
  function pillCls(p) { return p >= 85 ? 'good' : p >= 55 ? 'warn' : 'bad'; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  // What a tool recorded during this visit (TMJobs.recorded in jobs-ui.js), or null.
  function rec(key) { try { return (window.TMJobs && window.TMJobs.recorded) ? window.TMJobs.recorded(key) : null; } catch { return null; } }
  function recCount(key, re) { const r = rec(key); const m = r && re.exec(r.text || ''); return m ? Number(m[1]) || 0 : 0; }

  // The report's wording follows the guided job, when one is running.
  const JOB_WORDS = {
    newpc: { title: 'New PC Handover', did: 'We set up this new computer and checked it over' },
    repair: { title: 'Service Report', did: 'We worked on this computer and checked it over' },
    tuneup: { title: 'Service Report', did: 'We tuned up this computer and checked it over' },
    health: { title: 'Health Check Report', did: 'We carried out a health check on this computer' },
    visit: { title: 'Maintenance Report', did: 'We carried out a maintenance check on this computer' },
    used: { title: 'Condition Report', did: 'We checked this computer over' },
  };
  function jobWords() {
    let j = null;
    try { j = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null; } catch { j = null; }
    return (j && JOB_WORDS[j.id]) || { title: 'Service Report', did: 'We checked this computer over' };
  }
  // Work this visit actually recorded (never assumed), in plain words.
  function workDone() {
    const out = [];
    const priv = Math.max(recCount('privacy', /^(\d+) applied/), (window.TMPrivacy && window.TMPrivacy.appliedCount) ? window.TMPrivacy.appliedCount() : 0);
    if (priv) out.push('turned off ' + plural(priv, 'privacy or advertising setting'));
    const rm = recCount('debloat', /^(\d+) removed/);
    if (rm) out.push('removed ' + plural(rm, 'unwanted program'));
    const off = recCount('startup', /^(\d+) of \d+ switched off/);
    if (off) out.push('stopped ' + plural(off, 'program') + ' starting with Windows');
    const cl = rec('cleanup');
    if (cl && cl.done && /freed$/.test(cl.text || '')) out.push('cleared ' + cl.text.replace(/ freed$/, '') + ' of junk files');
    const rp = rec('repair');
    // SFC and DISM repair Windows files; Check Disk fixes the drive's file system.
    if (rp && /^(SFC|DISM) repaired$/i.test(rp.text || '')) out.push('repaired damaged Windows files');
    else if (rp && /^CHKDSK repaired$/i.test(rp.text || '')) out.push('fixed file-system errors on the drive');
    const bk = rec('backup');
    if (bk && bk.done && bk.text === 'Backup finished') out.push('backed up your files');
    return out;
  }

  function buildReport(data) {
    const inf = (data.inf && data.inf.ok && data.inf.data) || {};
    const os = inf.os || {}, comp = inf.computer || {}, cpu = inf.cpu || {}, mem = inf.memory || {};
    const drives = (data.dr && data.dr.ok && arr(data.dr.data.drives)) || [];
    const batD = (data.bat && data.bat.ok && data.bat.data) || {};
    const crD = (data.cr && data.cr.ok && data.cr.data) || {};
    const devD = (data.dev && data.dev.ok && data.dev.data) || {};

    const customer = (els.customer.value || '').trim();
    const ticket = (els.ticket.value || '').trim();
    const tech = (els.tech.value || '').trim();
    const notes = (els.notes.value || '').trim();
    const dateStr = new Date().toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });

    const issues = [];

    // Storage. Health is Drive Health's own verdict (SMART plus any surface read
    // test), so a drive that failed its read test can never print as healthy.
    // The shop's USB stick is left out; other USB drives are listed after the
    // customer's own and never change the verdict.
    let storageRows = '';
    const ownDrives = drives.filter((d) => d && !d.appStick);
    const isExt = (d) => !!(window.tmDriveExternal && window.tmDriveExternal(d));
    const ordered = ownDrives.filter((d) => !isExt(d)).concat(ownDrives.filter(isExt));
    for (const d of ordered) {
      const ext = isExt(d);
      const h = window.tmDriveHealth ? window.tmDriveHealth(d) : 100;
      const temp = num(d.temperatureC) ? num(d.temperatureC) + ' °C' : '-';
      const name = esc(d.model || ('Disk ' + d.number)) + (ext ? ' (USB drive)' : '');
      if (h == null) {
        if (!ext) issues.push('storage');
        storageRows += '<tr><td>' + name + '</td><td>Unknown</td><td>' + temp + '</td><td><span class="rep-pill rep-pill--warn">SMART not readable</span></td></tr>';
        continue;
      }
      if (h < 85 && !ext) issues.push('storage');
      storageRows += '<tr><td>' + name + '</td><td>' + h + '% (' + healthWord(h) + ')</td><td>' + temp + '</td><td><span class="rep-pill rep-pill--' + pillCls(h) + '">' + (h >= 85 ? 'Healthy' : h >= 55 ? 'Monitor' : 'At risk') + '</span></td></tr>';
    }
    if (!ordered.length) storageRows = '<tr><td colspan="4" class="rep-muted">No drive details available.</td></tr>';

    // Battery
    let batterySec = '';
    const TB = window.TMBattery;
    if (TB && TB.outcome(batD) === 'ok') {
      // Same grading as the Battery tab; unknown wear is never shown as "Good".
      const b = TB.primary(batD) || {};
      const wear = TB.wearOf(b);
      const g = TB.band(wear);
      if (g.key === 'replace') issues.push('battery');
      batterySec = '<div class="rep-sec"><h2>Battery</h2><div class="rep-kv">' +
        '<div class="k">Battery health</div><div class="v">' + (g.health != null ? g.health + '% of original capacity ' : 'Could not be measured on this laptop ') + '<span class="rep-pill rep-pill--' + g.cls + '">' + esc(g.customer) + '</span></div>' +
        (b.cycleCount ? '<div class="k">Charge cycles</div><div class="v">' + num(b.cycleCount) + '</div>' : '') +
        (window.TMBatteryDetail && window.TMBatteryDetail.customerText(batD) ? '<div class="k">What this means</div><div class="v">' + esc(window.TMBatteryDetail.customerText(batD)) + '</div>' : '') +
        '</div></div>';
    }

    // Stability: the same 30-day count as the Crash tab, the Overview and the
    // Passport (TMCrash.tally), plus blue screens logged with no dump file.
    let stabilityLine;
    if (data.cr && data.cr.ok && data.cr.data) {
      const tl = (window.TMCrash && window.TMCrash.tally) ? window.TMCrash.tally(crD) : { recent: arr(crD.dumps).length, older: 0, days: 30 };
      const cut = Date.now() - tl.days * 86400000;
      const logged = tl.recent ? 0 : arr(crD.events).filter((e) => e && e.kind === 'bugcheck' && Date.parse(e.time) >= cut).length;
      const n = tl.recent || logged;
      if (n > 0) issues.push('crashes');
      stabilityLine = n > 0
        ? 'The records show ' + plural(n, 'crash', 'crashes') + ' (blue screens) in the last ' + tl.days + ' days.' + (rec('crash') ? ' We looked at the crash records during this visit.' : '')
        : 'No crashes or blue screens were recorded in the last ' + tl.days + ' days.';
    } else stabilityLine = 'The crash records could not be read on this visit.';

    // Devices: what Device Manager shows now. A problem still showing is
    // outstanding, whatever was tried.
    let deviceLine;
    if (data.dev && data.dev.ok && data.dev.data) {
      const probs = num(devD.problemCount);
      if (probs > 0) issues.push('devices');
      deviceLine = probs > 0
        ? 'Outstanding: ' + plural(probs, 'device') + ' still ' + (probs === 1 ? 'shows' : 'show') + ' a driver problem in Windows Device Manager.'
        : 'All hardware is installed correctly with no driver problems.';
    } else deviceLine = 'The device details could not be read on this visit.';

    // Privacy & telemetry
    const privD = (data.priv && data.priv.ok && data.priv.data) || {};
    const privItems = arr(privD.items);
    let privacySec = '';
    if (privItems.length && window.TMPrivacy && window.TMPrivacy.rate) {
      // The Privacy tab's own rating: scored against the settings the shop
      // recommends for this job (so a correctly set-up PC is not marked down),
      // with the same words and bands as the tab.
      let job = null;
      try { job = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null; } catch { job = null; }
      const sc = window.TMPrivacy.rate(privItems, { newpc: !!(job && job.id === 'newpc') });
      if (sc.pct != null && sc.pct < 50) issues.push('privacy');
      const applied = Math.max(recCount('privacy', /^(\d+) applied/), window.TMPrivacy.appliedCount ? window.TMPrivacy.appliedCount() : 0);
      const said = applied
        ? 'During this visit we turned off ' + plural(applied, 'Windows tracking, advertising or suggestion setting') + '.'
        : 'This is how this PC&rsquo;s Windows privacy and telemetry settings are set at the moment.';
      privacySec = '<div class="rep-sec"><h2>Privacy &amp; telemetry</h2><div class="rep-kv">' +
        '<div class="k">Privacy rating</div><div class="v">' + (sc.pct == null ? 'Could not be read' : sc.pct + '% <span class="rep-pill rep-pill--' + sc.cls + '">' + esc(sc.rating) + '</span>') + '</div>' +
        (sc.pct == null ? '' : '<div class="k">Settings private</div><div class="v">' + sc.priv + ' of the ' + sc.total + ' we recommend' + (sc.allTotal !== sc.total ? ' (' + sc.allPriv + ' of ' + sc.allTotal + ' in all)' : '') + '</div>') +
        '</div><p class="rep-line rep-gap-top">' + said + ' The rating counts only the settings we recommend for this computer; the others are left as Windows set them.</p></div>';
    }

    // Intake / QC checklist (optional). Only renders if the Checklists tab has
    // QC data for THIS ticket; otherwise the report is exactly as it was.
    let checklistSec = '';
    try {
      const ck = (window.tmChecklist && window.tmChecklist.getForReport) ? window.tmChecklist.getForReport() : null;
      if (ck && (ck.items.length || ck.note)) {
        let ckRows = '';
        for (const it of ck.items) {
          const ok = it.state === 'ok';
          ckRows += '<tr><td>' + esc(it.label) + '</td><td><span class="rep-pill rep-pill--' + (ok ? 'good' : 'bad') + '">' + (ok ? 'Passed' : 'Issue') + '</span>' + (it.note ? ' <span class="rep-muted">' + esc(it.note) + '</span>' : '') + '</td></tr>';
        }
        const passed = ck.items.filter((i) => i.state === 'ok').length;
        if (ck.items.some((i) => i.state === 'issue')) issues.push('qc');
        checklistSec = '<div class="rep-sec"><h2>Quality checks</h2>' +
          '<p class="rep-line rep-gap-bottom">Before returning this computer we verified ' + passed + ' of ' + ck.items.length + ' quality checks.</p>' +
          '<table class="rep-table"><tbody>' + ckRows + '</tbody></table>' +
          (ck.note ? '<p class="rep-line rep-gap-top">' + esc(ck.note) + '</p>' : '') +
          '</div>';
      }
    } catch (e) { checklistSec = ''; }

    // Verdict: what this visit was (from the guided job), the work it recorded,
    // and the state the checks found. Nothing is claimed that was not recorded.
    const jw = jobWords();
    const work = workDone();
    const verdictLevel = issues.length ? 'warn' : 'good';
    const verdict = jw.did + '.' + (work.length ? ' During this visit we ' + (work.length > 1 ? work.slice(0, -1).join(', ') + ' and ' + work[work.length - 1] : work[0]) + '.' : '') + (issues.length
      ? ' A few areas are worth keeping an eye on (see the relevant sections below).'
      : ' In the checks below, this computer is in good working order.');
    const subTitle = (work.length || notes) ? 'PC health &amp; work summary' : 'PC health summary';

    const metaBits = [];
    if (customer) metaBits.push('<div><span>Customer</span><br><b>' + esc(customer) + '</b></div>');
    metaBits.push('<div><span>Date</span><br><b>' + esc(dateStr) + '</b></div>');
    if (ticket) metaBits.push('<div><span>Ticket</span><br><b>#' + esc(ticket) + '</b></div>');
    if (tech) metaBits.push('<div><span>Technician</span><br><b>' + esc(tech) + '</b></div>');

    const ramStr = num(mem.totalGB) ? mem.totalGB + ' GB' : '-';
    const body =
      '<div class="report">' +
      '<div class="report__head">' +
        '<div class="report__brand">' + (logoSvg || '<strong>Technical Merritt<br>Computer Services</strong>') + '</div>' +
        '<div class="report__title"><h1>' + esc(jw.title) + '</h1><div class="sub">' + subTitle + '</div></div>' +
      '</div>' +
      '<div class="report__meta">' + metaBits.join('') + '</div>' +
      '<div class="report__verdict report__verdict--' + verdictLevel + '">' + esc(verdict) + '</div>' +

      '<div class="rep-sec"><h2>This computer</h2><div class="rep-kv">' +
        '<div class="k">Make &amp; model</div><div class="v">' + esc([comp.manufacturer, comp.model].filter(Boolean).join(' ') || 'Unknown') + '</div>' +
        '<div class="k">Operating system</div><div class="v">' + esc([os.name, os.displayVersion].filter(Boolean).join(' ') || 'Windows') + '</div>' +
        '<div class="k">Processor</div><div class="v">' + esc(cpu.name || '-') + '</div>' +
        '<div class="k">Memory (RAM)</div><div class="v">' + ramStr + '</div>' +
        (comp.serial ? '<div class="k">Serial number</div><div class="v">' + esc(comp.serial) + '</div>' : '') +
      '</div></div>' +

      '<div class="rep-sec"><h2>Storage health</h2><table class="rep-table"><thead><tr><th>Drive</th><th>Health</th><th>Temp</th><th>Status</th></tr></thead><tbody>' + storageRows + '</tbody></table></div>' +

      batterySec +

      '<div class="rep-sec"><h2>Stability</h2><p class="rep-line">' + esc(stabilityLine) + '</p></div>' +
      '<div class="rep-sec"><h2>Hardware &amp; drivers</h2><p class="rep-line">' + esc(deviceLine) + '</p></div>' +

      privacySec +

      checklistSec +

      (notes ? '<div class="rep-sec"><h2>Work performed</h2><div class="rep-notes">' + esc(notes) + '</div></div>' : '') +

      '<div class="report__foot"><span>Technical Merritt Computer Services</span><span>Prepared with TM Toolset &middot; ' + esc(dateStr) + '</span></div>' +
      '</div>';

    const standalone = '<!doctype html><html><head><meta charset="utf-8">' + REPORT_CSP + '<title>' + esc(jw.title) + (customer ? ' - ' + esc(customer) : '') + '</title><style>body{background:#eef1f5;margin:0;padding:24px;}' + REPORT_CSS + '</style></head><body>' + inlineStyles(body) + '</body></html>';
    return { body, standalone, customer };
  }

  async function build() {
    if (loading) return;
    loading = true;
    els.status.hidden = false;
    els.preview.innerHTML = '';
    els.build.disabled = true;
    // Invalidate the previous report immediately: if this rebuild fails or is in
    // flight, Save/Print/Syncro must not act on the LAST customer's report.
    els.print.disabled = true; els.save.disabled = true; els.syncro.disabled = true;
    standaloneHtml = ''; builtTicket = null;
    try {
      const [inf, dr, bat, cr, dev, priv] = await Promise.all([
        safe(window.inform && window.inform.run()),
        safe(window.drives && window.drives.list()),
        safe(window.battery && window.battery.list()),
        safe(window.crash && window.crash.list()),
        safe(window.devices && window.devices.list()),
        safe(window.privacy && window.privacy.scan()),
      ]);
      const r = buildReport({ inf, dr, bat, cr, dev, priv });
      els.preview.innerHTML = r.body;
      standaloneHtml = r.standalone;
      builtTicket = (window.activeTicket && window.activeTicket.get()) || null;
      els.print.disabled = false; els.save.disabled = false; els.syncro.disabled = posting;
      // The customer's name never goes in the file name; main adds the ticket number and the time.
      els.save.dataset.name = 'TM-Toolset-Report';
      if (window.TMJobs) window.TMJobs.signal('report', { text: 'Report made', kind: 'ok' });
    } catch (e) {
      toast('Could not build the report: ' + ((e && e.message) || e), 'error');
    } finally {
      loading = false; els.build.disabled = false; els.status.hidden = true;
    }
  }

  function doPrint() {
    if (!standaloneHtml) return;
    window.print();
  }

  async function doSave() {
    if (!standaloneHtml) return;
    try {
      const res = await window.report.saveHtml({ html: standaloneHtml, name: els.save.dataset.name || 'TM-Toolset-Report', ticket: builtTicket && builtTicket.number != null ? String(builtTicket.number) : '' });
      if (res && res.cancelled) return;
      if (res && res.ok) toast('Report saved.'); else toast('Save failed: ' + ((res && res.error) || ''), 'error');
      if (res && res.ok && window.TMJobs) window.TMJobs.signal('report', { text: 'Report made', kind: 'ok' });
    } catch (e) { toast('Save failed: ' + ((e && e.message) || e), 'error'); }
  }

  async function doSyncro() {
    if (posting) return;
    if (!els.preview.firstChild) return;
    if (!builtTicket) {
      toast('Build the report with a ticket loaded before posting to Syncro.', 'error');
      return;
    }
    // Refuse to post if the loaded ticket has changed since the report was built,
    // or the on-screen ticket field no longer matches what we built for. The report
    // is specific to one customer's machine; posting it to a different ticket would
    // leak one customer's device details into another's record.
    const nowTicket = window.activeTicket && window.activeTicket.get();
    const fieldNum = (els.ticket && els.ticket.value || '').trim();
    if (!nowTicket || nowTicket.id !== builtTicket.id ||
        (fieldNum && String(builtTicket.number) !== fieldNum)) {
      toast('This report was built for ticket #' + builtTicket.number +
        '. Re-build it for the ticket you want before posting.', 'error');
      return;
    }
    // The name printed on the report must be the ticket's customer.
    const fieldCust = (els.customer && els.customer.value || '').trim();
    const tktCust = String(builtTicket.customerName || '').trim();
    if (fieldCust && tktCust && fieldCust.toLowerCase() !== tktCust.toLowerCase()) {
      toast('The Customer box does not match the loaded ticket #' + builtTicket.number +
        '. Correct it and build the report again.', 'error');
      return;
    }
    // Keep the ticket and the report as they are now: the top bar can change
    // (and clear builtTicket) while Syncro answers.
    const tk = builtTicket;
    const body = inlineStyles(els.preview.innerHTML);
    const btn = els.syncro;
    const label = btn.textContent;
    posting = true;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Post this report'))) return;
      const res = await window.syncro.postNote({ ticketId: tk.id, subject: 'Service Report', body, hidden: true });
      if (res && res.ok) toast('Report posted to ticket #' + tk.number + ' (private note).');
      else toast('Syncro: ' + ((res && res.message) || 'failed'), 'error');
      if (res && res.ok && window.TMJobs) window.TMJobs.signal('report', { text: 'Report made', kind: 'ok' });
    } catch (e) {
      toast('Syncro error: ' + ((e && e.message) || e), 'error');
    } finally {
      posting = false;
      btn.textContent = label;
      // Only offer the button again while a report is still built for a ticket.
      btn.disabled = !(builtTicket && els.preview.firstChild);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.customer = $('#repCustomer'); els.ticket = $('#repTicket'); els.tech = $('#repTech'); els.notes = $('#repNotes');
    els.build = $('#repBuild'); els.print = $('#repPrint'); els.save = $('#repSave'); els.syncro = $('#repSyncro');
    els.status = $('#reportStatus'); els.preview = $('#reportPreview');
    if (!els.preview) return;

    // Apply report CSS to the on-screen preview via a constructable stylesheet.
    // A <style> element with textContent is treated as inline style and blocked
    // by the strict style-src CSP (so the preview rendered unstyled); CSSOM
    // adoptedStyleSheets are exempt. Falls back to a <style> tag if unsupported.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(REPORT_CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch {
      const st = document.createElement('style'); st.textContent = REPORT_CSS; document.head.appendChild(st);
    }
    // Preload the logo for the report header. Electron can't fetch() a file://
    // asset, so the main process reads it (and prefers the white-label logo).
    if (window.report && window.report.logo) {
      window.report.logo().then((r) => {
        if (!r || !r.ok) return;
        if (r.svg && r.svg.indexOf('<svg') >= 0) logoSvg = r.svg;
        else if (typeof r.dataUrl === 'string' && LOGO_DATA_RE.test(r.dataUrl)) logoSvg = '<img src="' + esc(r.dataUrl) + '" alt="">';
      }).catch(() => {});
    }

    els.build.addEventListener('click', build);
    els.print.addEventListener('click', doPrint);
    els.save.addEventListener('click', doSave);
    els.syncro.addEventListener('click', doSyncro);
    // A held Enter repeats the click: only the first press posts.
    els.syncro.addEventListener('keydown', (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });

    // When the ticket in the top bar changes (or is cleared), the report must
    // start again: otherwise the previous customer's name, ticket number, work
    // notes and built report stay on screen and could be printed or saved for
    // the next customer.
    let lastTicketId;
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange((t) => {
        const id = (t && t.id) || null;
        if (lastTicketId === undefined) { lastTicketId = id; return; } // first call on subscribe
        if (id === lastTicketId) return;
        lastTicketId = id;
        els.customer.value = (t && t.customerName) || '';
        els.ticket.value = (t && t.number) || '';
        if (els.notes) els.notes.value = '';
        els.preview.innerHTML = '';
        els.print.disabled = true; els.save.disabled = true; els.syncro.disabled = true;
        standaloneHtml = ''; builtTicket = null;
      });
    }

    // Pre-fill customer + ticket from the active ticket when the tab opens.
    const tab = document.querySelector('.tab[data-tab="report"]');
    if (tab) tab.addEventListener('click', () => {
      const t = window.activeTicket && window.activeTicket.get();
      if (t) {
        if (!els.customer.value && t.customerName) els.customer.value = t.customerName;
        if (!els.ticket.value && t.number) els.ticket.value = t.number;
      }
    });
  });
})();
