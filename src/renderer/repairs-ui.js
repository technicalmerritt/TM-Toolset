'use strict';

(function () {
  const ACTIONS = [
    { id: 'restorepoint', title: 'Create Restore Point', desc: 'Snapshot the system so later changes can be rolled back.', danger: false },
    // DISM comes first: it repairs the store SFC copies good files from.
    { id: 'dism', title: 'DISM Restore Health', desc: 'Repair the Windows component store that SFC copies good files from. Run this before SFC. Can take 10–20 min.', danger: true },
    { id: 'sfc', title: 'System File Check (SFC)', desc: 'Scan and repair protected Windows system files (sfc /scannow). Run DISM Restore Health first.', danger: true },
    { id: 'clearpending', title: 'Clear Pending Repair (SFC fix)', desc: 'Fixes SFC’s “system repair pending — reboot to complete” when a reboot never clears it. Reverts the stuck servicing action and clears pending.xml + the reboot flags. Makes a restore point and backs up everything first. Restart afterwards, then run SFC.', danger: true },
    { id: 'chkdsk', title: 'Check Disk (scan)', desc: 'Online, read-only scan of the system drive for file-system errors.', danger: true },
    { id: 'wureset', title: 'Reset Windows Update', desc: 'Clear the Windows Update cache to fix stuck or broken updates. Makes a restore point first.', danger: true },
    { id: 'netreset', title: 'Reset Network Stack', desc: 'Reset Winsock + TCP/IP and flush DNS. A restart is required afterwards.', danger: true },
    { id: 'flushdns', title: 'Flush DNS Cache', desc: 'Clear the DNS resolver cache.', danger: false },
    { id: 'cleartemp', title: 'Clear Temp Files', desc: 'Delete temporary files from the user and Windows temp folders. Disk Tools > Clean-up clears more, and shows the sizes first.', danger: true },
  ];

  const els = {};
  const buttons = [];
  let running = false;
  let built = false;
  let dismRan = false; // DISM Restore Health has finished in this session

  // What SFC, DISM and Check Disk found (repairs.ps1 reads it from their output),
  // in plain English. state: the status chip; line: what it means and what next;
  // note: the guided job's "Do the repair" step (fixed words only, see jobs-store.js).
  const NAMES = { sfc: 'SFC', dism: 'DISM', chkdsk: 'Check Disk' };
  const NOTE_NAMES = { sfc: 'SFC', dism: 'DISM', chkdsk: 'CHKDSK' };
  const OUTCOMES = {
    clean: { state: 'Nothing found', cls: 'good', kind: 'ok', note: 'found nothing',
      line: { sfc: 'SFC found no damaged Windows files. Nothing needed fixing.', dism: 'DISM found no damage in the Windows component store. Nothing needed fixing.', chkdsk: 'Check Disk found no file-system errors on the system drive. Nothing needed fixing.' } },
    fixed: { state: 'Found and fixed', cls: 'good', kind: 'ok', note: 'repaired',
      line: { sfc: 'SFC found damaged Windows files and repaired them. Restart the PC to finish.', dism: 'DISM found damage in the Windows component store and repaired it. Now run SFC to repair the Windows files themselves.', chkdsk: 'Check Disk found file-system errors and fixed them.' } },
    unfixed: { state: 'Found, not fixed', cls: 'bad', kind: 'bad', note: 'could not fix',
      line: { sfc: 'SFC found damaged Windows files but could not repair some of them. Run DISM Restore Health, restart, then run SFC again.', dism: 'DISM found damage but could not repair it, because Windows could not get the files it needs. Check the internet connection and that Windows Update works, then run it again.', chkdsk: 'Check Disk found file-system errors it cannot fix while Windows is running. Back up the customer’s files first, then run “chkdsk C: /spotfix” from an administrator Command Prompt and restart.' } },
    pending: { state: 'Restart needed', cls: 'warn', kind: 'warn', note: 'needs restart',
      line: { sfc: 'SFC could not start because a Windows repair is waiting for a restart. Restart the PC and run SFC again. If it still says this, use Clear Pending Repair.' } },
    failed: { state: 'Did not finish', cls: 'bad', kind: 'bad', note: 'failed',
      line: { sfc: 'SFC could not finish. Restart the PC and run it again; if it fails again, run DISM Restore Health first.', dism: 'DISM could not finish. Read the error in the log above, restart the PC and run it again.', chkdsk: 'Check Disk could not finish. Read the log above, then run it again.' } },
  };
  // Returns { state, cls, line, note, kind } or null for the other repairs.
  function outcomeOf(action, d) {
    if (!NAMES[action]) return null;
    const o = OUTCOMES[d && d.outcome];
    if (!o) return { state: 'Finished', cls: 'warn', kind: '', note: 'run', line: NAMES[action] + ' finished, but TM Toolset could not read the result. Read the log above to see what it found.' };
    return { state: o.state, cls: o.cls, kind: o.kind, note: o.note, line: o.line[action] || (NAMES[action] + ': ' + o.state.toLowerCase() + '.') };
  }

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function appendLog(line) {
    if (line == null) return;
    els.log.textContent += (String(line).replace(/\s+$/, '')) + '\n';
    els.log.scrollTop = els.log.scrollHeight;
  }

  function setButtonsDisabled(v) {
    for (const b of buttons) b.disabled = v;
  }

  // SFC on its own repairs Windows files from the component store, so if that
  // store is damaged it cannot fix them. Microsoft's order is DISM, then SFC.
  async function offerDismFirst(meta, btn) {
    const dismFirst = await window.tmConfirm({
      title: 'Run DISM first?',
      message: 'SFC repairs Windows files using copies kept in the Windows component store. If that store is damaged, SFC cannot fix them.\n\nThe usual order is DISM Restore Health first (10–20 minutes), then SFC. Run both now, one after the other?',
      okLabel: 'Run DISM, then SFC',
      cancelLabel: 'SFC only',
    });
    if (!dismFirst) return run('sfc', meta, btn, { sfcOnly: true });
    const dmeta = ACTIONS.find((a) => a.id === 'dism');
    if (!await window.tmConfirm(dmeta.title + ', then ' + meta.title + '\n\n' + dmeta.desc + '\n\nThis changes the system. Continue?')) return;
    const d = await run('dism', dmeta, btn, { asked: true });
    // SFC only when DISM got to the end: with a store it could not repair, SFC
    // would only report the same damage.
    if (d && (d.outcome === 'clean' || d.outcome === 'fixed' || (d.ok && !d.outcome))) {
      appendLog('\nDISM done. Starting SFC…\n');
      await run('sfc', meta, btn, { asked: true, keepLog: true });
    } else if (d) appendLog('\nSFC was not started, because DISM did not finish its repair. Sort out DISM first (see above), then run SFC.');
  }

  async function run(action, meta, btn, opts) {
    if (running) return null;
    const o = opts || {};
    if (action === 'sfc' && !o.asked && !o.sfcOnly && !dismRan) return offerDismFirst(meta, btn);
    if (meta.danger && !o.asked && !await window.tmConfirm(meta.title + '\n\n' + meta.desc + '\n\nThis changes the system. Continue?')) return null;
    running = true;
    setButtonsDisabled(true);
    els.runner.hidden = false;
    els.title.textContent = meta.title;
    els.state.textContent = 'Running…';
    els.state.className = 'repairs-state repairs-state--run';
    if (!o.keepLog) els.log.textContent = '';
    appendLog('Starting ' + meta.title + '…');
    els.runner.scrollIntoView({ behavior: 'smooth', block: 'start' });

    return window.repairs.run(action).then((res) => {
      if (!res || res.ok !== true) {
        appendLog('[error] ' + ((res && res.error) || 'failed'));
        els.state.textContent = 'Failed';
        els.state.className = 'repairs-state repairs-state--bad';
        return null;
      }
      const d = res.data || {};
      if (d.error === 'admin') {
        appendLog('This action needs administrator rights. Use the “Run as administrator” banner, then try again.');
        els.state.textContent = 'Needs admin';
        els.state.className = 'repairs-state repairs-state--bad';
        return null;
      }
      if (d.error) {
        appendLog('[error] ' + d.error + (d.line ? ' (line ' + d.line + ')' : ''));
        els.state.textContent = 'Failed';
        els.state.className = 'repairs-state repairs-state--bad';
        return null;
      }
      const oc = outcomeOf(action, d);
      if (oc) {
        // SFC, DISM and Check Disk: say what was found, not just that it ran.
        els.state.textContent = oc.state;
        els.state.className = 'repairs-state repairs-state--' + oc.cls;
        appendLog('\n' + oc.line);
        if (action === 'dism' && (d.outcome === 'clean' || d.outcome === 'fixed')) dismRan = true;
        // Shown beside "Do the repair". Never ticks it: that is for when the
        // customer's fault is fixed and tested.
        if (window.TMJobs) window.TMJobs.signal('repair', { text: NOTE_NAMES[action] + ' ' + oc.note, kind: oc.kind, done: false });
      } else {
        els.state.textContent = d.ok ? 'Completed' : ('Finished (exit ' + (d.exitCode != null ? d.exitCode : '?') + ')');
        els.state.className = 'repairs-state ' + (d.ok ? 'repairs-state--good' : 'repairs-state--warn');
      }
      // The customer report only counts a repair as done when it worked: an SFC
      // that found damage it could not fix, or one waiting for a restart, is not
      // "repaired" (0.85.5 outcomes). The outcome word goes with it.
      try { if (window.TMJobRecord) window.TMJobRecord.change('repairs', { action, ok: !!d.ok && (!oc || oc.kind === 'ok'), exit: Number.isInteger(d.exitCode) ? d.exitCode : null, outcome: oc && OUTCOMES[d.outcome] ? d.outcome : '' }); } catch { /* ignore */ }
      // The script reports restorePoint only for repairs that try to make one.
      if (d.restorePoint === false && action !== 'restorepoint') appendLog('\n⚠  No restore point was created (System Restore may be turned off, or one was already made in the last 24 hours). The repair still ran.');
      if (d.restartRecommended) appendLog('\n⚠  A restart is required/recommended to finish this.');
      // Clearing temp files is the guided job's "Clean up junk files" step too,
      // so it is reported the same way as the Disk Tools clean-up.
      if (action === 'cleartemp' && d.ok && window.TMJobs) {
        const freed = Number(d.freedBytes) || 0;
        window.TMJobs.signal('cleanup', { text: freed >= 1073741824 ? (freed / 1073741824).toFixed(1) + ' GB freed' : freed >= 1048576 ? Math.round(freed / 1048576) + ' MB freed' : 'Cleaned', kind: 'ok' });
      }
      return d;
    }).catch((e) => {
      appendLog('[error] ' + ((e && e.message) || e));
      els.state.textContent = 'Failed';
      els.state.className = 'repairs-state repairs-state--bad';
      return null;
    }).finally(() => {
      running = false;
      setButtonsDisabled(false);
    });
  }

  function build() {
    if (built) return;
    built = true;
    els.grid.innerHTML = '';
    for (const meta of ACTIONS) {
      const card = el('section', 'repair-card' + (meta.danger ? ' repair-card--danger' : ''));
      card.appendChild(el('h3', 'repair-card__title', meta.title));
      card.appendChild(el('p', 'repair-card__desc', meta.desc));
      const btn = el('button', 'btn btn--primary btn--sm', 'Run');
      btn.type = 'button';
      // The visible label is just "Run"; give each button a distinct accessible
      // name so a screen reader doesn't read nine identical "Run" buttons.
      btn.setAttribute('aria-label', 'Run ' + meta.title);
      btn.addEventListener('click', () => run(meta.id, meta, btn));
      buttons.push(btn);
      card.appendChild(btn);
      els.grid.appendChild(card);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.grid = $('#repairsGrid');
    els.runner = $('#repairsRunner');
    els.title = $('#repairsTitle');
    els.state = $('#repairsState');
    els.log = $('#repairsLog');
    if (!els.grid) return;
    build();
    if (window.repairs && window.repairs.onProgress) {
      // Only this tab's own runs: Debloat makes its restore point through the
      // same action, and its lines do not belong in this log.
      window.repairs.onProgress((p) => { if (running && p && p.msg != null) appendLog(p.msg); });
    }
    const tab = document.querySelector('.tab[data-tab="repairs"]');
    if (tab) tab.addEventListener('click', build);
  });
})();
