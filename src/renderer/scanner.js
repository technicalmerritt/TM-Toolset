'use strict';

(function () {
  const SEV = {
    critical: { label: 'Critical', cls: 'sev--critical', order: 0 },
    warning: { label: 'Warning', cls: 'sev--warning', order: 1 },
    info: { label: 'Info', cls: 'sev--info', order: 2 },
    ok: { label: 'OK', cls: 'sev--ok', order: 3 },
  };

  const els = {};
  let lastResult = null;
  let scanning = false;
  let tickerId = null; // per-second ETA ticker while a scan runs

  function $(sel) {
    return document.querySelector(sel);
  }

  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      t.className = 'toast';
    }, 3200);
  }

  function setStatus(text) {
    if (els.statusText) els.statusText.textContent = text;
  }

  // The collector tags each progress line as "N/M message" so we can show a real
  // progress bar ("step N of M") instead of only a spinner. Plain strings (e.g.
  // the final "Analysing results…") just update the status text. Returns a short
  // label for the top-bar activity pill.
  function setProgress(msg) {
    const m = /^(\d+)\/(\d+)\s+([\s\S]*)$/.exec(msg || '');
    if (!m) {
      setStatus(msg);
      return msg;
    }
    const n = parseInt(m[1], 10);
    const total = parseInt(m[2], 10) || 1;
    const text = m[3];
    const pct = Math.max(0, Math.min(100, Math.round((n / total) * 100)));
    setStatus(text);
    if (els.progressFill) els.progressFill.style.width = pct + '%';
    if (els.progressBar) els.progressBar.setAttribute('aria-valuenow', String(pct));
    if (els.progressStep) els.progressStep.textContent = `Step ${n} of ${total}`;
    if (window.TMEta) updateEta(window.TMEta.step('scan', n, total));
    return `${text} (${n}/${total})`;
  }

  // Show "~Xs left" once this machine has a completed scan to learn from;
  // otherwise just count up elapsed time so the bar never feels stuck.
  function updateEta(est) {
    if (!els.progressEta) return;
    if (!est) {
      els.progressEta.textContent = '';
    } else if (est.remainingMs != null) {
      els.progressEta.textContent = '~' + window.TMEta.fmt(est.remainingMs) + ' left';
    } else {
      els.progressEta.textContent = window.TMEta.fmt(est.elapsedMs) + ' elapsed';
    }
  }

  function resetProgress() {
    if (els.progressFill) els.progressFill.style.width = '0%';
    if (els.progressBar) els.progressBar.setAttribute('aria-valuenow', '0');
    if (els.progressStep) els.progressStep.textContent = '';
    if (els.progressEta) els.progressEta.textContent = '';
  }

  async function runScan() {
    scanning = true;
    window.TMActivity && window.TMActivity.start('scan', 'Issue scan', 'scanner');
    lastResult = null;
    if (window.tmScanCards) window.tmScanCards.clear(); // the Windows 11 and security cards (scanner-cards-ui.js)
    if (window.tmScanCompare) window.tmScanCompare.clear(); // the comparison with the job's first scan (scan-compare-ui.js)
    els.results.hidden = true;
    els.error.hidden = true;
    els.status.hidden = false;
    els.runBtn.disabled = true;
    setStatus('Starting…');
    resetProgress();
    if (window.TMEta) {
      window.TMEta.begin('scan');
      updateEta(window.TMEta.estimate('scan'));
      tickerId = setInterval(() => {
        if (scanning && window.TMEta) updateEta(window.TMEta.estimate('scan'));
      }, 1000);
    }

    try {
      const res = await window.scanner.run();
      if (!res || res.ok !== true) {
        window.TMEta && window.TMEta.abort('scan');
        if (res && res.cancelled) {
          els.status.hidden = true;
          toast('Scan stopped.');
          return;
        }
        showError(res ? res.error : 'Unknown error', res ? res.detail : '', !!res && res.code === 'winpe');
        return;
      }
      window.TMEta && window.TMEta.end('scan'); // learn this machine's step times
      lastResult = res.result;
      render(lastResult);
      const jc = (lastResult && lastResult.counts) || {}, jn = (Number(jc.critical) || 0) + (Number(jc.warning) || 0);
      const job = { text: jn ? jn + ' problem' + (jn === 1 ? '' : 's') + ' found' : 'No major problems', kind: Number(jc.critical) > 0 ? 'bad' : jn ? 'warn' : 'ok' };
      // A scan that could not run some of its main checks is never ticked as
      // clear: the step says how many checks could not run. (The words are
      // ones the job note rule in jobs-data.js lets through.)
      const gaps = notRunCount(lastResult);
      if (!jn && gaps) { job.text = gaps + (gaps === 1 ? ' check' : ' checks') + ' could not run'; job.kind = 'warn'; }
      // fresh: this scan's own result (the cards add to its note afterwards).
      if (window.TMJobs) window.TMJobs.signal('scan', Object.assign({ fresh: true }, job));
      // The antivirus reading ticks the protection step for every customer, and
      // the managed "Install Emsisoft" step once Emsisoft is running and current.
      const av = protection(lastResult);
      if (window.TMJobs && av) {
        window.TMJobs.signal('av', { text: av.text, kind: av.kind, done: av.ok });
        if (av.ok && av.product === 'Emsisoft') window.TMJobs.signal('emsisoft', { text: av.text, kind: 'ok' });
      }
      if (window.tmScanCards) window.tmScanCards.load(job);
    } catch (err) {
      window.TMEta && window.TMEta.abort('scan');
      showError((err && err.message) || String(err), '');
    } finally {
      scanning = false;
      if (tickerId) {
        clearInterval(tickerId);
        tickerId = null;
      }
      if (els.progressEta) els.progressEta.textContent = '';
      window.TMActivity && window.TMActivity.end('scan');
      els.runBtn.disabled = false;
    }
  }

  async function stopScan() {
    if (!scanning) return;
    setStatus('Stopping…');
    try {
      await window.scanner.cancel();
    } catch {
      /* ignore */
    }
  }

  // refused: the scan was turned down on purpose (TM Rescue), so the line that
  // asks for the details to be sent in for a fault is not shown.
  let errorLead = null;
  function showError(message, detail, refused) {
    els.status.hidden = true;
    els.results.hidden = true;
    els.errorMsg.textContent = message || 'The scan hit a problem';
    const lead = els.error.querySelector('p');
    if (lead) {
      if (errorLead === null) errorLead = lead.textContent;
      lead.textContent = refused ? 'This is not a fault. The reason, and what to do instead, is below.' : errorLead;
    }
    els.errorDetail.textContent = detail && detail.trim() ? detail.trim() : '(no additional detail was returned)';
    els.error.hidden = false;
  }

  // How many checks an incomplete scan could not run (0 for a complete scan).
  // rules.js sets incomplete when a main check was not read, and lists every
  // check that was not read in notChecked.
  function notRunCount(result) {
    if (!result || result.incomplete !== true) return 0;
    const n = Array.isArray(result.notChecked) ? result.notChecked.length : 0;
    return n > 0 ? n : 1;
  }

  function scoreClass(s) {
    return s >= 80 ? 'score--good' : s >= 50 ? 'score--warn' : 'score--bad';
  }

  function render(result) {
    els.status.hidden = true;
    els.error.hidden = true;
    els.results.hidden = false;

    els.score.textContent = result.score;
    els.scoreRing.className = 'score-ring ' + scoreClass(result.score);
    els.summary.textContent = withAccounts(result);

    els.counts.innerHTML = '';
    for (const sev of ['critical', 'warning', 'info', 'ok']) {
      const n = (result.counts && result.counts[sev]) || 0;
      const chip = document.createElement('span');
      chip.className = 'count ' + SEV[sev].cls;
      chip.textContent = `${n} ${SEV[sev].label}`;
      els.counts.appendChild(chip);
    }

    els.findings.innerHTML = '';
    const list = result.findings || [];
    if (els.findingsBar) els.findingsBar.hidden = !list.length;
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'fgroup fgroup--empty';
      const p = document.createElement('p');
      p.className = 'muted';
      // Never "this PC is healthy": the scan can only speak for what it read.
      p.textContent = notRunCount(result)
        ? 'This scan is incomplete: some checks could not be run, so nothing can be said about them. Run the scan again.'
        : 'No issues were found by the checks in this scan.';
      empty.appendChild(p);
      els.findings.appendChild(empty);
      return;
    }
    // Group by severity so the most important issues are grouped at the top.
    const bySev = {};
    for (const f of list) (bySev[f.severity] = bySev[f.severity] || []).push(f);
    for (const sev of ['critical', 'warning', 'info', 'ok']) {
      const group = (bySev[sev] || []).sort((a, b) => (a.category || '').localeCompare(b.category || ''));
      if (!group.length) continue;
      const section = document.createElement('section');
      section.className = 'fgroup ' + SEV[sev].cls;
      const h = document.createElement('h3');
      h.className = 'fgroup__head';
      const dot = document.createElement('span');
      dot.className = 'fgroup__dot';
      const label = document.createElement('span');
      label.textContent = `${SEV[sev].label} · ${group.length}`;
      h.append(dot, label);
      section.appendChild(h);
      for (const f of group) section.appendChild(card(f));
      els.findings.appendChild(section);
    }
  }

  function card(f) {
    const el = document.createElement('div');
    el.className = 'finding ' + SEV[f.severity].cls;

    const head = document.createElement('button');
    head.className = 'finding__head';
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');

    const dot = document.createElement('span');
    dot.className = 'finding__dot';
    const title = document.createElement('span');
    title.className = 'finding__title';
    title.textContent = f.title;
    const cat = document.createElement('span');
    cat.className = 'finding__cat';
    cat.textContent = f.category;
    head.append(dot, title, cat);

    const body = document.createElement('div');
    body.className = 'finding__body';
    body.hidden = true;

    const summary = document.createElement('p');
    summary.className = 'finding__summary';
    summary.textContent = f.summary;
    body.appendChild(summary);

    if (f.recommendation) {
      const rec = document.createElement('p');
      rec.className = 'finding__rec';
      rec.textContent = 'Recommended: ' + f.recommendation;
      body.appendChild(rec);
    }
    if (f.explain) {
      const ex = document.createElement('p');
      ex.className = 'finding__explain';
      ex.textContent = f.explain;
      body.appendChild(ex);
    }
    const hasActions = (f.actions && f.actions.length) || (f.links && f.links.length);
    if (hasActions) {
      const row = document.createElement('div');
      row.className = 'finding__actions';
      for (const a of f.actions || []) {
        const btn = document.createElement('button');
        btn.className = 'btn btn--sm btn--action';
        btn.type = 'button';
        btn.textContent = a.label;
        btn.addEventListener('click', async () => {
          const ok = window.sys && (await window.sys.open(a.token));
          if (!ok) toast('Could not open that on this PC.', 'error');
        });
        row.appendChild(btn);
      }
      for (const l of f.links || []) {
        const btn = document.createElement('button');
        btn.className = 'btn btn--sm btn--ghost';
        btn.type = 'button';
        btn.textContent = l.label + ' ↗';
        btn.addEventListener('click', () => window.sys && window.sys.openUrl(l.url));
        row.appendChild(btn);
      }
      body.appendChild(row);
    }
    if (f.detail) {
      const d = document.createElement('pre');
      d.className = 'finding__detail';
      d.textContent = f.detail;
      body.appendChild(d);
    }

    function setOpen(open) {
      body.hidden = !open;
      el.classList.toggle('finding--open', open);
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    // Auto-expand Critical findings only; warnings and below start collapsed
    // so the list stays scannable. Expand/Collapse-all covers the rest.
    setOpen(f.severity === 'critical');
    head.addEventListener('click', () => setOpen(body.hidden));

    el.append(head, body);
    return el;
  }

  // Open or close every finding card currently rendered.
  function setAllFindings(open) {
    if (!els.findings) return;
    els.findings.querySelectorAll('.finding').forEach((card) => {
      const body = card.querySelector('.finding__body');
      const head = card.querySelector('.finding__head');
      if (body) body.hidden = !open;
      card.classList.toggle('finding--open', open);
      if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  async function exportReport() {
    if (!lastResult) return;
    try {
      // Main builds the report from its own copy of the scan; the page only says
      // which ticket is loaded, so the number can go in the file name.
      const tk = window.activeTicket && window.activeTicket.get();
      const res = await window.scanner.exportReport({ ticket: tk && tk.number != null ? String(tk.number) : '' });
      if (res && res.ok && res.data && res.data.path) toast('Report saved:\n' + res.data.path);
      else if (res && !res.ok && !res.cancelled) toast((res && res.error) || 'The report could not be saved. Try again.', 'error');
    } catch (err) {
      toast('The report could not be saved: ' + ((err && err.message) || err), 'error');
    }
  }

  async function openSyncro() {
    if (!lastResult) {
      toast('Run a scan first.', 'error');
      return;
    }
    try {
      const s = await window.settings.get();
      if (!s || !s.subdomain || !s.hasToken) {
        toast('Set up Syncro in the Settings tab first.', 'error');
        if (window.tmSettingsGo) window.tmSettingsGo('connections', '#setSubdomain');
        else { const tab = document.querySelector('.tab[data-tab="settings"]'); if (tab) tab.click(); }
        return;
      }
    } catch {
      /* continue; post will report any issue */
    }
    const tk = window.activeTicket && window.activeTicket.get();
    if (!tk) {
      toast('Load a ticket in the top bar first.', 'error');
      const input = document.getElementById('ticketInput');
      if (input) input.focus();
      return;
    }
    els.syncTarget.textContent = `Ticket #${tk.number} — ${tk.customerName}${tk.subject ? ' · ' + tk.subject : ''}`;
    els.syncHidden.checked = true;
    // Remember which ticket this confirmation is for, so a ticket change in the
    // top bar before "Post" can't silently send the scan to a different customer.
    els.syncroModal.dataset.ticketId = String(tk.id);
    els.syncroModal.hidden = false;
  }

  function closeSyncro() {
    els.syncroModal.hidden = true;
  }

  async function postSyncro() {
    const tk = window.activeTicket && window.activeTicket.get();
    if (!tk) {
      toast('Load a ticket in the top bar first.', 'error');
      return;
    }
    // Refuse if the live ticket no longer matches the one this dialog confirmed.
    if (els.syncroModal.dataset.ticketId && String(tk.id) !== els.syncroModal.dataset.ticketId) {
      toast('The active ticket changed since you opened this — close and reopen “Send to Syncro”.', 'error');
      return;
    }
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Send this scan'))) return;
    els.syncPost.disabled = true;
    try {
      // Main posts its own copy of the last scan; the result is not sent from the page.
      const res = await window.syncro.postScan({
        ticketId: tk.id,
        hidden: els.syncHidden.checked,
      });
      if (res && res.ok) {
        closeSyncro();
        // Say the ticket NUMBER the technician sees, not Syncro's internal id.
        toast('Posted to ticket #' + tk.number + '.');
      } else {
        toast((res && res.message) || 'Could not post to Syncro.', 'error');
      }
    } catch (err) {
      toast('Syncro error: ' + ((err && err.message) || err), 'error');
    } finally {
      els.syncPost.disabled = false;
    }
  }

  async function copyError() {
    const text = `${els.errorMsg.textContent}\n\n${els.errorDetail.textContent}`;
    if (await window.tmCopy(text)) toast('Details copied.');
    else toast('Could not copy — please select the text manually.', 'error');
  }

  async function runSurface() {
    els.surfaceBox.hidden = false;
    els.surfaceResults.innerHTML = '';
    els.surfaceStatus.hidden = false;
    els.surfaceStatusText.textContent = 'Starting the file-system check… this can take several minutes on large drives.';
    els.surfaceRun.disabled = true;
    try {
      const res = await window.surface.run();
      els.surfaceStatus.hidden = true;
      if (!res || res.ok !== true) {
        surfaceError(res ? res.error : 'The file-system check did not finish. Try again; if it fails again, run chkdsk /scan from an administrator Command Prompt.');
        return;
      }
      renderSurface(res.data);
    } catch (err) {
      els.surfaceStatus.hidden = true;
      surfaceError((err && err.message) || String(err));
    } finally {
      els.surfaceRun.disabled = false;
    }
  }

  function surfaceError(msg) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.style.color = 'var(--danger)';
    p.textContent = msg;
    els.surfaceResults.appendChild(p);
  }

  function renderSurface(data) {
    els.surfaceResults.innerHTML = '';
    if (data && data.isAdmin === false) {
      surfaceError('The file-system check needs administrator rights. Use “Run as administrator” at the top, then try again.');
      return;
    }
    let vols = (data && data.volumes) || [];
    if (!Array.isArray(vols)) vols = vols ? [vols] : [];
    // Volumes on external drives (a customer's drive in a USB caddy, say) are
    // left out by the check, so they are never shown as part of this PC.
    let skipped = (data && data.skippedExternal) || [];
    if (!Array.isArray(skipped)) skipped = skipped ? [skipped] : [];
    skipped = skipped.map(String).filter((d) => /^[A-Za-z]:$/.test(d));
    if (!vols.length) {
      surfaceError(skipped.length
        ? 'No fixed volumes on this PC\'s own drives were found to check. External drives are not checked here (' + skipped.join(', ') + '). To check one, run chkdsk ' + skipped[0] + ' /scan from an administrator Command Prompt.'
        : 'No fixed volumes were found to check.');
      return;
    }
    for (const v of vols) {
      const ok = /no.*error|healthy|notneeded|not needed/i.test(v.result || '');
      // The check gives "Unknown" when Windows did not answer for a volume.
      if (!v.result || /^unknown$/i.test(String(v.result))) v.result = 'could not be checked. Try again; if it fails again, run chkdsk /scan from an administrator Command Prompt';
      const row = document.createElement('div');
      row.className = 'surface-row';
      const dot = document.createElement('span');
      dot.className = 'finding__dot ' + (ok ? 'sev--ok' : 'sev--warning');
      const txt = document.createElement('span');
      txt.textContent = `${v.drive}${v.label ? ' (' + v.label + ')' : ''} — ${v.result}`;
      row.append(dot, txt);
      els.surfaceResults.appendChild(row);
    }
  }

  // Signs of malware in the last scan: findings the rules only raise when
  // something has tampered with Windows the way malware does. The backup asks
  // about these before it copies browser profiles and Downloads.
  const MALWARE_SIGNS = [
    'Restrictive policies set on this PC',
    'Restrictive policies set on this account', // an older scan, opened again
    'Core Windows startup values have been altered',
    'Executable file association hijacked',
    'Antivirus exclusions in suspicious locations',
    'Suspicious hosts-file entries',
  ];
  function malwareSigns() {
    const list = (lastResult && Array.isArray(lastResult.findings)) ? lastResult.findings : [];
    return list.filter((f) => f && MALWARE_SIGNS.indexOf(String(f.title || '')) >= 0).length;
  }

  // The per-user checks (startup, proxy, policy and .exe hijacks, browser
  // extensions) read every Windows account, not just the admin running the app.
  // Names are shown on screen only; the ticket note and saved report do not
  // carry this line.
  function withAccounts(result) {
    const s = String(result.summary || '');
    const who = accountsLine(result);
    return who && s && !/[.!?]\s*$/.test(s) ? s + '.' + who : s + who;
  }
  function accountsLine(result) {
    const a = result && result.data && result.data.accountsChecked;
    const names = a && Array.isArray(a.names) ? a.names.map(String).filter(Boolean) : [];
    if (!names.length) return '';
    const off = Array.isArray(a.notLoaded) ? a.notLoaded.map(String).filter(Boolean) : [];
    return ' Per-user checks covered ' + names.length + ' Windows account' + (names.length === 1 ? '' : 's') + ': ' + names.join(', ') + '.'
      + (off.length ? ' ' + off.join(', ') + (off.length === 1 ? ' is' : ' are') + ' not signed in, so only ' + (off.length === 1 ? 'its' : 'their') + ' files were checked, not ' + (off.length === 1 ? 'its' : 'their') + ' registry settings.' : '');
  }

  // Is this PC protected? Emsisoft or Microsoft Defender switched on and up to
  // date, read from Windows Security Center and Defender's own status. Another
  // working antivirus is reported, but does not tick the step: the shop fits
  // Emsisoft or relies on Defender.
  // SecurityCenter2 productState: 0x1000 = real-time protection on;
  // 0x10 = definitions out of date.
  function protection(result) {
    const sec = result && result.data && result.data.security;
    if (!sec) return null;
    const avs = (Array.isArray(sec.avProducts) ? sec.avProducts : sec.avProducts ? [sec.avProducts] : []).filter((a) => a && a.name);
    const st = (a) => Number(a.state) || 0;
    const on = (a) => (st(a) & 0x1000) !== 0;
    const current = (a) => (st(a) & 0xF0) === 0;
    const isDef = (a) => /windows defender|microsoft defender/i.test(String(a.name));
    const ems = avs.find((a) => /emsisoft/i.test(String(a.name)) && on(a));
    if (ems) return current(ems) ? { product: 'Emsisoft', ok: true, text: 'Emsisoft active, up to date', kind: 'ok' } : { product: 'Emsisoft', ok: false, text: 'Antivirus out of date', kind: 'warn' };
    const other = avs.find((a) => !isDef(a) && on(a));
    if (other) return { product: 'other', ok: false, text: current(other) ? 'Check antivirus' : 'Antivirus out of date', kind: 'warn' };
    const age = typeof sec.defenderSigAgeDays === 'number' && Number.isFinite(sec.defenderSigAgeDays) ? sec.defenderSigAgeDays : -1;
    if (sec.defenderRTP === true && sec.defenderAV !== false) {
      if (age < 0) return { product: 'Defender', ok: false, text: 'Check antivirus', kind: 'warn' };
      // Out of date from more than 7 days, as in the findings list and on the card.
      return age <= 7 ? { product: 'Defender', ok: true, text: 'Defender active, up to date', kind: 'ok' } : { product: 'Defender', ok: false, text: 'Antivirus out of date', kind: 'warn' };
    }
    // Defender did not answer but Windows says it is running: on, age not known.
    if (sec.defenderRTP !== false && avs.some((a) => isDef(a) && on(a))) return { product: 'Defender', ok: false, text: 'Check antivirus', kind: 'warn' };
    // Defender is off whenever another antivirus is in charge, so "off" with the
    // list of products not read (collector 2.0 says so) is not "none".
    const nr = result.data.notRead;
    const listUnread = !!nr && typeof nr === 'object' && (sec.avProducts == null || !!nr.avProducts);
    if (sec.defenderRTP === false && listUnread) return { product: '', ok: false, text: 'Antivirus not readable', kind: 'warn' };
    if (sec.defenderRTP === false) return { product: '', ok: false, text: 'No antivirus active', kind: 'bad' };
    return { product: '', ok: false, text: 'Antivirus not readable', kind: 'warn' };
  }
  // incomplete: true when the last scan could not run some of its main checks
  // (the "compared with the first scan" panel must not call that an all-clear).
  window.tmScanSigns = { malware: malwareSigns, protection: () => protection(lastResult), incomplete: () => notRunCount(lastResult) > 0 };

  window.addEventListener('DOMContentLoaded', () => {
    els.runBtn = $('#scanRun');
    els.rerunBtn = $('#scanRerun');
    els.stopBtn = $('#scanStop');
    els.status = $('#scanStatus');
    els.statusText = $('#scanStatusText');
    els.progressFill = $('#scanProgressFill');
    els.progressStep = $('#scanProgressStep');
    els.progressEta = $('#scanProgressEta');
    els.progressBar = $('#scanStatus .scan-progress');
    els.results = $('#scanResults');
    els.score = $('#scanScore');
    els.scoreRing = $('#scanScoreRing');
    els.summary = $('#scanSummary');
    els.counts = $('#scanCounts');
    els.findings = $('#scanFindings');
    els.findingsBar = $('#scanFindingsBar');
    els.expandAll = $('#scanExpandAll');
    els.collapseAll = $('#scanCollapseAll');
    els.exportBtn = $('#scanExport');
    els.error = $('#scanError');
    els.errorMsg = $('#scanErrorMsg');
    els.errorDetail = $('#scanErrorDetail');
    els.errorCopy = $('#scanErrorCopy');
    els.errorRetry = $('#scanErrorRetry');
    els.syncBtn = $('#scanToSyncro');
    els.syncroModal = $('#syncroModal');
    els.syncTarget = $('#syncTarget');
    els.syncHidden = $('#syncHidden');
    els.syncPost = $('#syncPost');
    els.syncCancel = $('#syncCancel');
    els.surfaceRun = $('#surfaceRun');
    els.surfaceBox = $('#surfaceBox');
    els.surfaceStatus = $('#surfaceStatus');
    els.surfaceStatusText = $('#surfaceStatusText');
    els.surfaceResults = $('#surfaceResults');
    if (!els.runBtn) return;

    els.runBtn.addEventListener('click', runScan);
    els.rerunBtn && els.rerunBtn.addEventListener('click', runScan);
    els.stopBtn && els.stopBtn.addEventListener('click', stopScan);
    els.exportBtn && els.exportBtn.addEventListener('click', exportReport);
    els.expandAll && els.expandAll.addEventListener('click', () => setAllFindings(true));
    els.collapseAll && els.collapseAll.addEventListener('click', () => setAllFindings(false));
    els.errorCopy && els.errorCopy.addEventListener('click', copyError);
    els.errorRetry && els.errorRetry.addEventListener('click', runScan);
    els.syncBtn && els.syncBtn.addEventListener('click', openSyncro);
    els.syncPost && els.syncPost.addEventListener('click', postSyncro);
    els.syncCancel && els.syncCancel.addEventListener('click', closeSyncro);
    els.syncroModal &&
      els.syncroModal.addEventListener('click', (e) => {
        if (e.target === els.syncroModal) closeSyncro();
      });
    // Escape closes it and Tab stays inside it (shared rules in ui-prompt.js).
    if (els.syncroModal && window.tmModal) window.tmModal.attach(els.syncroModal, closeSyncro);

    els.surfaceRun && els.surfaceRun.addEventListener('click', runSurface);

    // Live status text from the collector.
    if (window.scanner && window.scanner.onProgress) {
      window.scanner.onProgress((msg) => {
        if (!scanning) return;
        const pretty = setProgress(msg);
        window.TMActivity && window.TMActivity.update('scan', pretty);
      });
    }
    if (window.surface && window.surface.onProgress) {
      window.surface.onProgress((msg) => {
        if (els.surfaceStatusText) els.surfaceStatusText.textContent = msg;
      });
    }
  });
})();
