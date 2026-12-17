'use strict';

// Backup, Imaging & Cloning tab controller.
(function () {
  const els = {};
  let mapData = null;
  let loadedOnce = false;
  let busy = false;
  let activeLog = null;           // <pre> the live PowerShell output is routed to
  let curActKey = 'backup:image'; // activity key the running job was registered under
  const mounted = [];             // currently-mounted images for the Mount & Browse list
  let testingNas = false;         // a NAS connection test is in flight
  let lockedBtns = [];            // [{ btn, was }] buttons disabled for the current job
  let labelled = null;            // { btn, text } the button showing an in-flight label
  // Which NAS run each log box is showing. The delete-by note posts after the
  // run has ended (so the buttons are free at once); its log line is dropped if
  // a newer run has taken over that box in the meantime.
  const logRun = new WeakMap();
  let nasRuns = 0;

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function fmt(bytes) {
    const b = Number(bytes);
    if (!isFinite(b) || b <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
  }
  // One job at a time. `busy` already blocks re-entry; this makes it visible:
  // every button that could start another job is disabled for the duration and
  // the one that started it shows what it is doing.
  function setBusy(on, initBtn, label) {
    busy = !!on;
    if (busy) {
      const list = ['#bkCreateStart', '#bkApplyStart', '#bkMountGo', '#bkNasFilesStart', '#bkNasImageStart', '#bkNasTest']
        .map($).filter(Boolean)
        .concat(Array.from(document.querySelectorAll('#bkDisks button')));
      lockedBtns = list.map((b) => ({ btn: b, was: b.disabled }));
      for (const x of lockedBtns) x.btn.disabled = true;
      if (initBtn && label) { labelled = { btn: initBtn, text: initBtn.textContent }; initBtn.textContent = label; }
      return;
    }
    for (const x of lockedBtns) x.btn.disabled = x.was;
    lockedBtns = [];
    if (labelled) { labelled.btn.textContent = labelled.text; labelled = null; }
    // The disk map may have been redrawn mid-job (its buttons are never disabled
    // for any other reason), and these two have their own enable rules.
    for (const b of document.querySelectorAll('#bkDisks button')) b.disabled = false;
    if (els.mountGo) els.mountGo.disabled = !els.mountPath.value;
    if (els.nasTest) els.nasTest.disabled = testingNas;
  }
  function toast(msg) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('toast--show');
    setTimeout(() => t.classList.remove('toast--show'), 3200);
  }

  // ---------- generic modal ----------
  function closeModal() { els.modal.hidden = true; els.modalFields.innerHTML = ''; els.modalOk.onclick = null; }
  function openModal(opts) {
    els.modalTitle.textContent = opts.title || '';
    els.modalMsg.textContent = opts.msg || '';
    els.modalMsg.hidden = !opts.msg;
    els.modalFields.innerHTML = '';
    const inputs = {};
    for (const f of (opts.fields || [])) {
      const wrap = el('label', 'field');
      wrap.appendChild(el('span', null, f.label));
      let input;
      if (f.type === 'select') {
        input = el('select', 'select');
        for (const o of (f.options || [])) {
          const opt = el('option', null, o.label != null ? o.label : o);
          opt.value = o.value != null ? o.value : o;
          input.appendChild(opt);
        }
        if (f.value != null) input.value = f.value;
      } else {
        input = el('input');
        input.type = f.type || 'text';
        if (f.value != null) input.value = f.value;
        if (f.placeholder) input.placeholder = f.placeholder;
      }
      inputs[f.key] = input;
      const row = el('div', 'field__row');
      row.appendChild(input);
      wrap.appendChild(row);
      if (f.hint) { const h = el('p', 'muted bk-hint', f.hint); wrap.appendChild(h); }
      els.modalFields.appendChild(wrap);
    }
    els.modalOk.textContent = opts.okText || 'OK';
    els.modalOk.className = 'btn ' + (opts.danger ? 'btn--primary btn--danger' : 'btn--primary');
    els.modalOk.onclick = () => {
      const values = {};
      for (const k of Object.keys(inputs)) values[k] = inputs[k].value;
      if (opts.validate) {
        const msg = opts.validate(values);
        if (msg) { toast(msg); return; }
      }
      closeModal();
      if (opts.onOk) opts.onOk(values);
    };
    els.modal.hidden = false;
    const first = els.modalFields.querySelector('input,select');
    if (first) first.focus();
  }

  // ---------- disk map ----------
  function volumeList(includeProtected) {
    const vols = [];
    if (!mapData || !mapData.disks) return vols;
    for (const d of mapData.disks) {
      for (const p of (d.partitions || [])) {
        if (!p.letter || !p.fs) continue;
        if (!includeProtected && p.protected) continue;
        vols.push({
          letter: p.letter,
          label: p.label,
          fs: p.fs,
          size: p.sizeBytes,
          disk: d.number,
          part: p.number,
          protected: p.protected,
        });
      }
    }
    return vols;
  }

  function fillVolumeSelects() {
    // Source (any real volume) and apply-destination (non-protected only).
    const src = els.srcVol, dest = els.applyDest;
    if (src) {
      src.innerHTML = '';
      for (const v of volumeList(true)) {
        const o = el('option', null, v.letter + '  ' + (v.label || v.fs) + '  (' + fmt(v.size) + ')');
        o.value = v.letter;
        src.appendChild(o);
      }
    }
    if (dest) {
      dest.innerHTML = '';
      const list = volumeList(false);
      if (!list.length) {
        const o = el('option', null, 'No eligible (non-system) volume found');
        o.value = '';
        dest.appendChild(o);
      }
      for (const v of list) {
        const o = el('option', null, v.letter + '  ' + (v.label || v.fs) + '  (' + fmt(v.size) + ')');
        o.value = v.letter;
        dest.appendChild(o);
      }
    }
  }

  function partColor(p) {
    const f = p.flags || [];
    if (f.indexOf('Recovery') >= 0) return 'bk-seg--rec';
    if (f.indexOf('System') >= 0 || p.protected && !p.letter) return 'bk-seg--efi';
    if (p.protected) return 'bk-seg--sys';
    return 'bk-seg--data';
  }

  function renderDiskBar(d) {
    const bar = el('div', 'bk-bar');
    const total = Number(d.sizeBytes) || 1;
    let used = 0;
    for (const p of (d.partitions || [])) {
      const pct = Math.max(0.6, (Number(p.sizeBytes) / total) * 100);
      used += Number(p.sizeBytes) || 0;
      const seg = el('div', 'bk-seg ' + partColor(p));
      seg.style.width = pct + '%';
      seg.title = (p.letter ? p.letter + ' ' : '') + (p.label || p.type || '') + ' — ' + fmt(p.sizeBytes);
      seg.appendChild(el('span', 'bk-seg__lbl', p.letter || (p.flags && p.flags.length ? p.flags[0] : '')));
      bar.appendChild(seg);
    }
    const freeSpace = total - used;
    if (freeSpace > total * 0.01) {
      const seg = el('div', 'bk-seg bk-seg--free');
      seg.style.width = ((freeSpace / total) * 100) + '%';
      seg.title = 'Unallocated — ' + fmt(freeSpace);
      seg.appendChild(el('span', 'bk-seg__lbl', 'Unalloc'));
      bar.appendChild(seg);
    }
    return bar;
  }

  function partActions(d, p) {
    const wrap = el('div', 'bk-pacts');
    if (p.protected) {
      const lk = el('span', 'bk-lock');
      if (window.TMIcon) lk.appendChild(window.TMIcon.label('lock', 'protected', 'tm-ico--sm')); else lk.textContent = 'protected';
      wrap.appendChild(lk);
      return wrap;
    }
    const mk = (label, fn, danger) => {
      const b = el('button', 'btn btn--ghost btn--xs' + (danger ? ' btn--danger' : ''), label);
      b.type = 'button';
      b.addEventListener('click', fn);
      wrap.appendChild(b);
    };
    mk('Letter', () => actLetter(d, p));
    if (p.letter) mk('Label', () => actLabel(d, p));
    mk('Resize', () => actResize(d, p));
    if (p.letter) mk('Format', () => actFormat(d, p), true);
    return wrap;
  }

  function renderDisks() {
    const host = els.disks;
    host.innerHTML = '';
    if (!mapData || !mapData.disks || !mapData.disks.length) {
      host.appendChild(el('p', 'muted', 'No disks detected.'));
      return;
    }
    if (mapData.isAdmin === false) {
      const warn = el('div', 'bk-adminwarn', 'Running without administrator rights — imaging, restore and partition changes are disabled. Use the “Run as administrator” banner above for full access.');
      host.appendChild(warn);
    }
    for (const d of mapData.disks) {
      const card = el('section', 'bk-disk');
      const head = el('div', 'bk-disk__head');
      const title = el('div', 'bk-disk__title');
      title.appendChild(el('span', 'bk-disk__model', (d.model || ('Disk ' + d.number))));
      const meta = [];
      meta.push('Disk ' + d.number);
      if (d.busType) meta.push(d.busType);
      if (d.mediaType) meta.push(d.mediaType);
      if (d.partStyle) meta.push(d.partStyle);
      meta.push(fmt(d.sizeBytes));
      title.appendChild(el('span', 'bk-disk__meta', meta.join('  •  ')));
      head.appendChild(title);
      const badges = el('div', 'bk-disk__badges');
      if (d.isSystem || d.isBoot) badges.appendChild(el('span', 'bk-badge bk-badge--sys', 'System disk'));
      if (d.health && d.health !== 'Healthy') badges.appendChild(el('span', 'bk-badge bk-badge--warn', d.health));
      if (d.isOffline) badges.appendChild(el('span', 'bk-badge bk-badge--warn', 'Offline'));
      head.appendChild(badges);
      card.appendChild(head);

      card.appendChild(renderDiskBar(d));

      const table = el('table', 'bk-ptable');
      const thead = el('tr');
      ['#', 'Vol', 'Label', 'FS', 'Size', 'Free', 'Flags', ''].forEach((h) => thead.appendChild(el('th', null, h)));
      table.appendChild(thead);
      for (const p of (d.partitions || [])) {
        const tr = el('tr');
        tr.appendChild(el('td', null, String(p.number)));
        tr.appendChild(el('td', 'bk-mono', p.letter || '—'));
        tr.appendChild(el('td', null, p.label || (p.type || '')));
        tr.appendChild(el('td', null, p.fs || '—'));
        tr.appendChild(el('td', null, fmt(p.sizeBytes)));
        tr.appendChild(el('td', null, p.freeBytes != null ? fmt(p.freeBytes) : '—'));
        const flags = (p.flags || []).slice();
        if (p.bitlocker && p.bitlocker !== 'Off' && p.bitlocker !== '0') flags.push('BitLocker');
        tr.appendChild(el('td', 'bk-flags', flags.join(', ')));
        const act = el('td');
        act.appendChild(partActions(d, p));
        tr.appendChild(act);
        table.appendChild(tr);
      }
      card.appendChild(table);
      host.appendChild(card);
    }
    if (busy) for (const b of host.querySelectorAll('button')) b.disabled = true;
  }

  function loadMap() {
    els.mapStatus.hidden = false;
    els.mapError.hidden = true;
    els.disks.hidden = true;
    return window.backup.map().then((res) => {
      els.mapStatus.hidden = true;
      if (!res || !res.ok) {
        els.mapError.hidden = false;
        els.mapErrorDetail.textContent = (res && res.error) || 'Unknown error.';
        return;
      }
      mapData = res.data || {};
      fillVolumeSelects();
      renderDisks();
      els.disks.hidden = false;
    }).catch((e) => {
      els.mapStatus.hidden = true;
      els.mapError.hidden = false;
      els.mapErrorDetail.textContent = (e && e.message) || String(e);
    });
  }

  // ---------- partition actions ----------
  function runPartition(args, okMsg) {
    if (busy) { toast('Another operation is running.'); return; }
    setBusy(true);
    window.backup.partition(args).then((res) => {
      const d = (res && res.data) || {};
      if (res && res.cancelled) { toast('Cancelled. Nothing was changed.'); return; }
      if (!res || !res.ok || d.ok !== true) {
        toast('Failed: ' + explainErr(d.error || (res && res.error)));
        return;
      }
      toast(okMsg || 'Done.');
      loadMap();
    }).catch((e) => toast('Failed: ' + ((e && e.message) || e)))
      .finally(() => { setBusy(false); });
  }

  function explainErr(code) {
    const map = {
      admin: 'needs administrator rights',
      protected: 'that volume is protected (system/boot/recovery)',
      'dest-is-system': 'the destination is the Windows drive',
      'dest-protected': 'the destination is a protected volume',
      'confirm-mismatch': 'the typed confirmation did not match',
      'image-missing': 'the image file was not found',
      'target-exists': 'that output file already exists — pick a new name',
      'no-volume': 'that partition has no drive letter',
      'bad-letter': 'that drive letter is not valid',
      'no-target': 'no target selected',
      'no-source': 'no source selected',
      'no-dest': 'no destination selected',
      'unknown-mode': 'internal error (mode)',
      'unknown-action': 'internal error (action)',
    };
    return map[code] || (code || 'unknown error');
  }

  function actLetter(d, p) {
    openModal({
      title: 'Change drive letter',
      msg: 'Assign a new drive letter to ' + (p.letter || 'this partition') + ' on disk ' + d.number + '.',
      fields: [{ key: 'letter', label: 'New drive letter (A–Z)', type: 'text', value: (p.letter || '').replace(':', ''), placeholder: 'E' }],
      okText: 'Change letter',
      validate: (v) => (!/^[A-Za-z]$/.test((v.letter || '').trim()) ? 'Enter a single letter A–Z.' : ''),
      onOk: (v) => runPartition({ action: 'letter', disk: d.number, part: p.number, newLetter: v.letter.trim() }, 'Drive letter changed.'),
    });
  }
  function actLabel(d, p) {
    openModal({
      title: 'Rename volume label',
      fields: [{ key: 'label', label: 'New label', type: 'text', value: p.label || '', placeholder: 'e.g. Backup' }],
      okText: 'Rename',
      onOk: (v) => runPartition({ action: 'label', disk: d.number, part: p.number, newLabel: v.label }, 'Label updated.'),
    });
  }
  function actResize(d, p) {
    const curMB = Math.round(Number(p.sizeBytes) / (1024 * 1024));
    openModal({
      title: 'Resize partition',
      msg: 'Current size: ' + fmt(p.sizeBytes) + '. Enter a new size in MB, or 0 to grow into all free space after it. Shrinking is limited by data already on the volume.',
      fields: [{ key: 'mb', label: 'New size (MB, 0 = maximum)', type: 'number', value: String(curMB) }],
      okText: 'Resize',
      validate: (v) => (isNaN(Number(v.mb)) || Number(v.mb) < 0 ? 'Enter a number.' : ''),
      onOk: (v) => runPartition({ action: 'resize', disk: d.number, part: p.number, sizeMB: Math.round(Number(v.mb)) }, 'Partition resized.'),
    });
  }
  function actFormat(d, p) {
    const expected = p.letter || 'FORMAT';
    openModal({
      title: 'Format volume ' + (p.letter || ''),
      msg: 'This ERASES everything on ' + (p.letter || 'this volume') + ' (' + (p.label || p.fs || '') + ', ' + fmt(p.sizeBytes) + '). This cannot be undone.',
      danger: true,
      fields: [
        { key: 'fs', label: 'File system', type: 'select', options: ['NTFS', 'exFAT', 'FAT32'], value: 'NTFS' },
        { key: 'label', label: 'New label (optional)', type: 'text', value: p.label || '' },
        { key: 'confirm', label: 'Type "' + expected + '" to confirm', type: 'text', placeholder: expected },
      ],
      okText: 'Erase & format',
      validate: (v) => ((v.confirm || '').trim().toUpperCase() !== expected.toUpperCase() ? 'Type ' + expected + ' exactly to confirm.' : ''),
      onOk: (v) => runPartition({ action: 'format', disk: d.number, part: p.number, fsType: v.fs, newLabel: v.label, confirm: v.confirm }, 'Volume formatted.'),
    });
  }

  // ---------- create image ----------
  function currentMode() {
    const r = document.querySelector('input[name="bkMode"]:checked');
    return r ? r.value : 'systemimage';
  }
  function syncCreateMode() {
    const mode = currentMode();
    if (mode === 'systemimage') {
      els.targetLabel.textContent = 'Target drive (where the image is written)';
      els.target.placeholder = 'Choose a drive with free space…';
      els.createHint.textContent = 'Images the whole PC. The target must be a different drive with enough free space.';
    } else {
      els.targetLabel.textContent = 'Save image as (.wim file)';
      els.target.placeholder = 'Choose where to save the .wim…';
      els.createHint.textContent = 'Captures the selected volume into one .wim file.';
    }
    els.target.value = '';
  }
  function pickCreateTarget() {
    const mode = currentMode();
    if (mode === 'systemimage') {
      window.backup.pickFolder().then((p) => {
        if (!p) return;
        // wbadmin wants a drive root like E:
        const drive = (p.match(/^[A-Za-z]:/) || [''])[0].toUpperCase();
        els.target.value = drive || p;
        els.target.dataset.full = p;
      });
    } else {
      const name = (els.name.value || 'TM-image').trim();
      window.backup.pickSaveWim({ name }).then((p) => { if (p) els.target.value = p; });
    }
  }
  async function startCreate() {
    if (busy) { toast('Another operation is running.'); return; }
    const mode = currentMode();
    const source = els.srcVol.value;
    const target = els.target.value;
    const name = els.name.value.trim();
    if (!source) { toast('Pick a source volume.'); return; }
    if (!target) { toast('Choose where to write the image.'); return; }
    const human = mode === 'systemimage'
      ? 'Create a full bootable system image of this PC onto ' + target + '?\n\nThe PC stays usable while it runs. This can take a while and needs plenty of free space.'
      : 'Capture volume ' + source + ' into:\n' + target + '?\n\nThe source volume is not changed.';
    if (!await window.tmConfirm(human)) return;
    if (busy) { toast('Another operation is running.'); return; }

    setBusy(true, $('#bkCreateStart'), mode === 'systemimage' ? 'Creating image…' : 'Capturing…');
    curActKey = 'backup:image';
    window.TMActivity && window.TMActivity.start('backup:image', mode === 'systemimage' ? 'Creating system image' : 'Capturing volume');
    els.createRunner.hidden = false;
    els.createTitle.textContent = mode === 'systemimage' ? 'Creating system image…' : 'Capturing volume…';
    els.createState.textContent = 'Running…';
    els.createState.className = 'repairs-state repairs-state--run';
    els.createLog.textContent = '';
    activeLog = els.createLog;
    appendLog(activeLog, 'Starting…');
    els.createRunner.scrollIntoView({ behavior: 'smooth', block: 'start' });

    window.backup.image({ mode, source, target, name }).then((res) => {
      const d = (res && res.data) || {};
      if (res && res.timedOut) { finishRun(els.createState, false, res.error, 'Not finished'); return; }
      if (!res || !res.ok) { finishRun(els.createState, false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (d.error) { finishRun(els.createState, false, errLine(d)); return; }
      finishRun(els.createState, d.ok, d.ok ? 'Completed.' : ('Finished (exit ' + d.exitCode + ').'));
      if (d.ok === true && window.TMJobs) window.TMJobs.signal('backup', { text: 'Backup finished', kind: 'ok' });
    }).catch((e) => finishRun(els.createState, false, 'Failed: ' + ((e && e.message) || e)))
      .finally(() => { setBusy(false); activeLog = null; window.TMActivity && window.TMActivity.end('backup:image'); });
  }

  // ---------- apply / restore ----------
  function startApply() {
    if (busy) { toast('Another operation is running.'); return; }
    const img = els.applyImg.value;
    const dest = els.applyDest.value;
    const index = parseInt(els.applyIndex.value, 10) || 1;
    if (!img) { toast('Choose a .wim image first.'); return; }
    if (!dest) { toast('Pick a destination volume.'); return; }
    openModal({
      title: 'Restore image onto ' + dest,
      msg: 'Files from the image are written onto ' + dest + ' and replace any files with the same names. Other files already on ' + dest + ' are left where they are, so format the drive first if you want a clean restore. This cannot be undone. You will be asked once more before it starts.',
      danger: true,
      fields: [{ key: 'confirm', label: 'Type "' + dest + '" to confirm', type: 'text', placeholder: dest }],
      okText: 'Overwrite & restore',
      validate: (v) => ((v.confirm || '').trim().toUpperCase() !== dest.toUpperCase() ? 'Type ' + dest + ' exactly to confirm.' : ''),
      onOk: (v) => {
        if (busy) { toast('Another operation is running.'); return; }
        setBusy(true, $('#bkApplyStart'), 'Restoring…');
        curActKey = 'backup:restore';
        window.TMActivity && window.TMActivity.start('backup:restore', 'Restoring image onto ' + dest);
        els.applyRunner.hidden = false;
        els.applyTitle.textContent = 'Restoring image onto ' + dest + '…';
        els.applyState.textContent = 'Running…';
        els.applyState.className = 'repairs-state repairs-state--run';
        els.applyLog.textContent = '';
        activeLog = els.applyLog;
        appendLog(activeLog, 'Starting…');
        els.applyRunner.scrollIntoView({ behavior: 'smooth', block: 'start' });
        window.backup.image({ mode: 'apply', target: img, applyTo: dest, index, confirm: v.confirm.trim() }).then((res) => {
          const d = (res && res.data) || {};
          if (res && res.cancelled) { finishRun(els.applyState, false, 'Cancelled. Nothing was changed.'); return; }
          if (res && res.timedOut) { finishRun(els.applyState, false, res.error, 'Not finished'); return; }
          if (!res || !res.ok) { finishRun(els.applyState, false, 'Failed: ' + ((res && res.error) || 'error')); return; }
          if (d.error) { finishRun(els.applyState, false, errLine(d)); return; }
          finishRun(els.applyState, d.ok, d.ok ? 'Restore complete.' : ('Finished (exit ' + d.exitCode + ').'));
          if (d.ok) loadMap();
        }).catch((e) => finishRun(els.applyState, false, 'Failed: ' + ((e && e.message) || e)))
          .finally(() => { setBusy(false); activeLog = null; window.TMActivity && window.TMActivity.end('backup:restore'); });
      },
    });
  }

  function errLine(d) {
    if (d.error === 'admin') return 'This needs administrator rights. Use the “Run as administrator” banner, then retry.';
    return 'Error: ' + explainErr(d.error) + (d.line ? ' (line ' + d.line + ')' : '');
  }
  function appendLog(pre, line) {
    if (!pre || line == null) return;
    pre.textContent += String(line).replace(/\s+$/, '') + '\n';
    pre.scrollTop = pre.scrollHeight;
  }
  // label / cls override the default "Completed" or "Failed" (for a job that
  // was cut off, or one that finished but needs checking).
  function finishRun(stateEl, ok, msg, label, cls) {
    appendLog(activeLog, '\n' + msg);
    stateEl.textContent = label || (ok ? 'Completed' : 'Failed');
    stateEl.className = 'repairs-state ' + (cls || (ok ? 'repairs-state--good' : 'repairs-state--bad'));
  }

  // ---------- mount & browse ----------
  function renderMounts() {
    els.mounts.innerHTML = '';
    if (!mounted.length) return;
    const h = el('h4', 'info-sub', 'Mounted images');
    els.mounts.appendChild(h);
    mounted.forEach((m) => {
      const row = el('div', 'bk-mountrow');
      const info = el('div', 'bk-mountrow__info');
      info.appendChild(el('span', 'bk-mono', m.name));
      info.appendChild(el('span', 'muted', m.kind === 'wim' ? ('mounted at ' + m.mountDir) : ('drive ' + (m.letters.join(', ') || '—'))));
      row.appendChild(info);
      const acts = el('div', 'bk-actions');
      const openBtn = el('button', 'btn btn--ghost btn--sm', 'Open');
      openBtn.addEventListener('click', () => {
        const path = m.kind === 'wim' ? m.mountDir : (m.letters[0] ? m.letters[0] + '\\' : '');
        if (path) window.backup.openPath(path);
      });
      const umBtn = el('button', 'btn btn--ghost btn--sm', 'Unmount');
      umBtn.addEventListener('click', () => {
        umBtn.disabled = true;
        window.backup.mount({ action: 'unmount', imagePath: m.path, mountDir: m.mountDir }).then((res) => {
          const d = (res && res.data) || {};
          // Splice by identity, not the render-time index `i`: unmount only disables
          // its own button, so two concurrent unmounts can resolve out of order and a
          // stale `i` would remove the wrong row (desyncing the list from reality).
          if (res && res.ok && d.ok) { const idx = mounted.indexOf(m); if (idx >= 0) mounted.splice(idx, 1); renderMounts(); toast('Unmounted.'); }
          else { toast('Unmount failed: ' + explainErr(d.error || (res && res.error))); umBtn.disabled = false; }
        }).catch((e) => { toast('Unmount failed: ' + ((e && e.message) || e)); umBtn.disabled = false; });
      });
      acts.appendChild(openBtn);
      acts.appendChild(umBtn);
      row.appendChild(acts);
      els.mounts.appendChild(row);
    });
  }
  function doMount() {
    const p = els.mountPath.value;
    if (!p) return;
    if (busy) { toast('Another operation is running.'); return; }
    setBusy(true, els.mountGo, 'Mounting…');
    window.backup.mount({ action: 'mount', imagePath: p, index: 1 }).then((res) => {
      const d = (res && res.data) || {};
      if (!res || !res.ok || d.ok !== true) { toast('Mount failed: ' + explainErr(d.error || (res && res.error))); return; }
      mounted.push({ path: p, name: p.split(/[\\/]/).pop(), kind: d.kind, letters: d.letters || [], mountDir: d.mountDir || '' });
      renderMounts();
      toast('Mounted read-only.');
    }).catch((e) => toast('Mount failed: ' + ((e && e.message) || e)))
      .finally(() => { setBusy(false); });
  }

  // ---------- one-click workshop backup (NAS) ----------
  let nasTarget = null; // last-known public target { host, share, base, username, hasPassword }

  // Mirror of the main-process folder-naming so the preview matches exactly.
  function sanitizeSeg(s) {
    return String(s == null ? '' : s)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/[. ]+$/g, '')
      .replace(/^[-\u2013\u2014\u2015\s]+/, '')
      .trim()
      .slice(0, 80);
  }
  function currentTicket() {
    return (window.activeTicket && window.activeTicket.get) ? window.activeTicket.get() : null;
  }
  function buildSubLabel(t) {
    const num = sanitizeSeg(t && t.number);
    const cust = sanitizeSeg(t && t.customerName);
    if (num && cust) return num + ' — ' + cust;
    if (num) return num;
    if (cust) return cust;
    return 'job ' + new Date().toISOString().slice(0, 10);
  }
  function nasJob() {
    const t = currentTicket();
    if (t && (t.number || t.customerName)) return { ticketNumber: t.number, customerName: t.customerName };
    return {};
  }

  function renderNasSub() {
    if (!els.nasTargetSub) return;
    if (!nasTarget || !nasTarget.host || !nasTarget.share) { els.nasTargetSub.hidden = true; return; }
    const sub = buildSubLabel(currentTicket());
    els.nasTargetSub.textContent = 'This job → …\\' + (nasTarget.base ? nasTarget.base + '\\' : '') + sub + '\\ <this PC’s name> \\ {Files, Image} \\ <time>';
    els.nasTargetSub.hidden = false;
  }
  function renderNasTarget() {
    if (!els.nasTargetPath) return;
    const t = nasTarget;
    if (!t || !t.host || !t.share) {
      els.nasTargetPath.textContent = 'No target set up yet — click “Edit target…”.';
      if (els.nasTargetSub) els.nasTargetSub.hidden = true;
      return;
    }
    let p = '\\\\' + t.host + '\\' + t.share;
    if (t.base) p += '\\' + t.base;
    els.nasTargetPath.textContent = p + '\\';
    renderNasSub();
  }
  function updateNasJob() {
    if (els.nasJob) {
      const t = currentTicket();
      if (t && (t.number || t.customerName)) {
        els.nasJob.textContent = (t.number ? '#' + t.number : '') + (t.number && t.customerName ? ' — ' : '') + (t.customerName || '');
      } else {
        els.nasJob.textContent = 'No ticket selected — files go in a dated folder.';
      }
    }
    renderNasSub();
  }
  function loadNasTarget() {
    if (!window.backup || !window.backup.navGetTarget) return;
    window.backup.navGetTarget().then((res) => {
      nasTarget = (res && res.ok && res.data) || null;
      renderNasTarget();
    }).catch(() => { /* leave the default placeholder */ });
  }

  function editNasTarget() {
    const t = nasTarget || {};
    openModal({
      title: 'Backup target (TrueNAS / network share)',
      msg: 'Where backups are written. The password is stored on your USB stick in obfuscated form and is never shown again. Use a NAS account made only for backups, which can write to the backups folder and nothing else: the full-image stage has to give the password to Windows Backup on the command line, where security software on the customer’s PC can record it.',
      fields: [
        { key: 'host', label: 'NAS host or IP', type: 'text', value: t.host || '', placeholder: '192.168.1.20' },
        { key: 'share', label: 'Share name', type: 'text', value: t.share || '', placeholder: 'Workbench' },
        { key: 'base', label: 'Base folder (optional)', type: 'text', value: t.base || '', placeholder: 'backups' },
        { key: 'username', label: 'Username', type: 'text', value: t.username || '', placeholder: 'backupuser' },
        { key: 'password', label: t.hasPassword ? 'Password (leave blank to keep it; changing the host or username clears it)' : 'Password', type: 'password', placeholder: t.hasPassword ? '••••••••' : '' },
      ],
      okText: 'Save target',
      validate: (v) => ((!(v.host || '').trim() || !(v.share || '').trim()) ? 'Enter at least the host and share.' : ''),
      onOk: (v) => {
        window.backup.navSaveTarget({ host: v.host, share: v.share, base: v.base, username: v.username, password: v.password }).then((res) => {
          if (res && res.ok) {
            nasTarget = res.data; renderNasTarget();
            if (res.data && res.data.passwordCleared) {
              const gone = 'The saved password was removed because the host or username changed. Open “Edit target…” and enter the password for this NAS.';
              toast('Backup target saved. ' + gone);
              showTest(false, gone); // the toast fades; this stays on the screen
            } else {
              toast('Backup target saved.');
            }
          }
          else { toast('Could not save: ' + ((res && res.error) || 'error')); }
        }).catch((e) => toast('Could not save: ' + ((e && e.message) || e)));
      },
    });
  }

  function showTest(ok, msg) {
    if (!els.nasTestResult) return;
    els.nasTestResult.hidden = false;
    els.nasTestResult.className = 'bk-nas-testresult ' + (ok ? 'bk-nas-testresult--ok' : 'bk-nas-testresult--bad');
    els.nasTestResult.textContent = msg;
  }
  function testNasTarget() {
    if (busy) { toast('Another operation is running.'); return; }
    if (!nasTarget || !nasTarget.host) { toast('Set up a target first.'); return; }
    els.nasTestResult.hidden = false;
    els.nasTestResult.className = 'bk-nas-testresult';
    els.nasTestResult.textContent = 'Testing connection…';
    testingNas = true;
    els.nasTest.disabled = true;
    window.backup.navTest({}).then((res) => {
      const d = (res && res.data) || {};
      if (!res || !res.ok) { showTest(false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (d.ok) {
        let msg = 'Connected and writable.';
        if (d.freeBytes != null) msg += '  ' + fmt(d.freeBytes) + ' free' + (d.totalBytes ? ' of ' + fmt(d.totalBytes) : '') + '.';
        showTest(true, msg);
      } else {
        showTest(false, d.error || (!d.reachable ? 'Could not reach the share — check the host, share and credentials.' : 'Connected, but the folder is not writable.'));
      }
    }).catch((e) => showTest(false, 'Failed: ' + ((e && e.message) || e)))
      .finally(() => { testingNas = false; els.nasTest.disabled = busy; });
  }

  // Drive letters BitLocker is switched on for, from the disk map (read now if
  // the map has not loaded yet). Empty when it is off; null when the disk map
  // could not be read, so nobody can tell.
  async function bitlockerVolumes() {
    if (!mapData) { try { await loadMap(); } catch { /* treated as unknown */ } }
    if (!mapData || !Array.isArray(mapData.disks)) return null;
    const out = [];
    for (const d of ((mapData && mapData.disks) || [])) {
      for (const p of (d.partitions || [])) {
        if (p.bitlocker && p.bitlocker !== 'Off' && p.bitlocker !== '0') out.push(p.letter ? p.letter + ':' : 'a volume');
      }
    }
    return out;
  }
  // Why this PC may be infected: the ticket is about a virus, or the last issue
  // scan found signs of malware. Empty when there is no reason to think so.
  const VIRUS_WORDS = /\b(virus|viruses|malware|infected|infection|trojan|ransomware|adware|spyware|hacked|scam|scammed|pop-?ups?)\b/i;
  function infectionReasons() {
    const why = [];
    const t = currentTicket();
    if (t && VIRUS_WORDS.test(String(t.subject || ''))) why.push('the ticket is about a virus or malware');
    let n = 0;
    try { n = (window.tmScanSigns && window.tmScanSigns.malware) ? Number(window.tmScanSigns.malware()) || 0 : 0; } catch { n = 0; }
    if (n > 0) why.push('the issue scan found ' + n + ' sign' + (n === 1 ? '' : 's') + ' of malware');
    if (virusJob()) why.push('this is a virus clean-up job');
    return why;
  }
  // The guided job running on this PC is a virus clean-up.
  function virusJob() {
    try { const a = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null; return !!(a && a.id === 'virus'); } catch { return false; }
  }
  // The amber box above "Backing up for" while a virus clean-up job is running.
  function updateVirusWarn() {
    const job = document.querySelector('#panel-backup .bk-nas-job');
    if (!job) return;
    let box = document.getElementById('bkVirusWarn');
    const on = virusJob();
    if (!on) { if (box) box.hidden = true; return; }
    if (!box) {
      box = document.createElement('div');
      box.id = 'bkVirusWarn';
      box.className = 'db-preset db-preset--warn bk-virus-warn';
      box.setAttribute('role', 'note');
      const t = document.createElement('span');
      t.className = 'db-preset__text';
      const b = document.createElement('strong');
      b.textContent = 'This PC may be infected.';
      t.append(b, document.createTextNode(' The copy includes Downloads and browser profiles, where infections usually sit. Keep it on the NAS, and scan anything before it goes back on a PC.'));
      box.appendChild(t);
      job.parentNode.insertBefore(box, job);
    }
    box.hidden = false;
  }

  // Is the drive the customer's files are on failing? The Drives tab's SMART
  // health when it has been read (At risk is under 55%), otherwise what
  // Windows itself says about the disk with C: on it. '' when there is no sign.
  function sourceDriveRisk() {
    try {
      const h = window.tmSystemDriveHealth ? window.tmSystemDriveHealth() : null;
      if (h && typeof h.pct === 'number' && h.pct < 55) return 'the drive with Windows on it is At risk (health ' + h.pct + '%)';
    } catch { /* not read yet */ }
    for (const d of ((mapData && mapData.disks) || [])) {
      const hasC = (d.partitions || []).some((p) => /^C:?$/i.test(String((p && p.letter) || '').trim()));
      const h = String(d.health || '').trim();
      if (hasC && /^(warning|unhealthy)$/i.test(h)) return 'Windows reports the drive with Windows on it as ' + h.toLowerCase();
    }
    return '';
  }
  // "16 Dec 14:05" from a backup folder name (2026-12-16_140512); the year is
  // added when it is not this year.
  const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})$/;
  function stampWhen(stamp) {
    const m = STAMP_RE.exec(String(stamp || ''));
    if (!m) return '';
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] || '';
    const year = Number(m[1]) !== new Date().getFullYear() ? ' ' + m[1] : '';
    return Number(m[3]) + ' ' + mon + year + ' ' + m[4] + ':' + m[5];
  }
  function stampDay(stamp) {
    const m = STAMP_RE.exec(String(stamp || ''));
    return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
  }
  function plural(n, word) { const v = Number(n) || 0; return v + ' ' + word + (v === 1 ? '' : 's'); }
  // What this run did, for the result on screen: carried on or not, and how
  // many files were already on the NAS (from robocopy's own summary).
  function runResultLines(d) {
    const out = [];
    if (d.resumed) out.push('This run carried on from the backup started ' + stampWhen(d.stamp) + (Number(d.runCount) > 1 ? ' (run ' + Number(d.runCount) + ')' : '') + '. The totals are for the whole backup.');
    if (d.resumeMissing) out.push('The earlier backup was no longer on the NAS, so a new backup was started.');
    if (d.summaryKnown === true && (d.resumed || Number(d.runSkipped) > 0)) {
      out.push('This run: ' + plural(d.runCopied, 'file') + ' copied, ' + plural(d.runSkipped, 'file') + ' already on the NAS and skipped.');
    } else if (d.resumed && d.summaryKnown === false) {
      out.push('How many files this run copied could not be read from robocopy.');
    }
    return out;
  }

  async function startNasStage(kind) {
    if (busy) { toast('Another operation is running.'); return; }
    if (window.TMRestore && window.TMRestore.isBusy()) { toast('A restore is running. Wait for it to finish.'); return; }
    if (!nasTarget || !nasTarget.host || !nasTarget.share) { toast('Set up a backup target first.'); return; }
    const isImage = kind === 'image';
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Back up into this ticket’s folder'))) return;
    // BitLocker on: the recovery key should be on the ticket before anything
    // else happens, and the copy on the NAS is not encrypted.
    const locked = await bitlockerVolumes();
    if (busy) { toast('Another operation is running.'); return; }
    if (locked === null) {
      // The disk map could not be read, so BitLocker was not checked. Say so
      // rather than carry on as if it were off.
      const goOn = await window.tmConfirm({
        title: 'BitLocker not checked',
        message: 'TM Toolset could not read the disk map, so it could not check whether BitLocker is on.\n\n'
          + 'If it is, save the recovery key to the ticket before you go on, and remember the ' + (isImage ? 'image' : 'backup') + ' on the NAS is not encrypted.',
        okLabel: 'Carry on',
        cancelLabel: 'Check BitLocker first',
      });
      if (!goOn) {
        if (window.tmBitlockerKeys && window.tmBitlockerKeys.open) window.tmBitlockerKeys.open();
        else toast('Open BIOS / UEFI, then Safeguards, and check BitLocker.');
        return;
      }
    } else if (locked.length) {
      const goOn = await window.tmConfirm({
        title: 'BitLocker is on',
        message: 'BitLocker is switched on for ' + locked.join(', ') + '. Save the recovery key to the ticket before you go on. If the drive, the board or the firmware settings change, Windows asks for it, and without it the customer’s files cannot be opened.\n\n'
          + 'The ' + (isImage ? 'image' : 'backup') + ' on the NAS is not encrypted. Anyone who can open the backups folder can read it.',
        okLabel: 'Carry on',
        cancelLabel: 'Save the key first',
      });
      if (!goOn) {
        if (window.tmBitlockerKeys && window.tmBitlockerKeys.open) window.tmBitlockerKeys.open();
        else toast('Open BIOS / UEFI, then Safeguards, and save the recovery key.');
        return;
      }
    }
    // A PC that may be infected: browser profiles and Downloads can carry the
    // infection back to a clean install. Leaving the extension folders out is
    // the answer Cancel and Escape give.
    const infected = infectionReasons();
    let skipExtensions = false;
    if (infected.length && !isImage) {
      const copyAll = await window.tmConfirm({
        title: 'This PC may be infected',
        message: 'This PC may be infected: ' + infected.join(', and ') + '.\n\n'
          + 'The backup copies browser profiles and the Downloads folder, which can bring the infection back onto a clean install. Leave out the browser extension folders? Bookmarks, saved passwords and history are still copied.\n\n'
          + 'The backup is marked on the ticket as taken from a PC that may be infected. Scan it before you restore anything from it.',
        okLabel: 'Copy everything',
        cancelLabel: 'Leave out extensions',
      });
      skipExtensions = !copyAll;
    }
    // A file backup carries on from an earlier one of this PC for this job,
    // when there is one: on a failing drive each run adds what is still
    // missing instead of copying everything again.
    const hasTicketNo = !!sanitizeSeg(nasJob().ticketNumber);
    let prev = null;
    let probeFailed = false;
    let risk = '';
    if (!isImage) {
      setBusy(true, els.nasFilesStart, 'Checking the NAS…');
      try {
        const r = (window.backup && window.backup.navFindPrevious) ? await window.backup.navFindPrevious({ job: nasJob() }) : null;
        const pd = r && r.ok && r.data;
        if (pd && pd.ok) prev = (pd.found && STAMP_RE.test(String(pd.stamp || ''))) ? pd : null;
        else probeFailed = true;
      } catch { probeFailed = true; } finally { setBusy(false); }
      if (busy) { toast('Another operation is running.'); return; }
      risk = sourceDriveRisk();
    }
    const runner = isImage ? els.nasImageRunner : els.nasFilesRunner;
    const titleEl = isImage ? els.nasImageTitle : els.nasFilesTitle;
    const stateEl = isImage ? els.nasImageState : els.nasFilesState;
    const logEl = isImage ? els.nasImageLog : els.nasFilesLog;
    const job = nasJob();
    if (infected.length) job.infected = true;
    if (skipExtensions) job.skipExtensions = true;
    const subLabel = buildSubLabel(currentTicket());
    const tk = currentTicket();
    const keep = (nasTarget && nasTarget.keepDays) || 30;
    const held = '\n\nThe backup is kept for ' + keep + ' days. ' + ((tk && tk.id)
      ? 'When it finishes, a private note with the delete-by date is added to ticket #' + tk.number + '.'
      : 'No ticket is loaded, so note the delete-by date yourself when it finishes.');
    const marked = !infected.length ? ''
      : '\n\nThis PC may be infected, so the ' + (isImage ? 'image' : 'backup') + ' is marked that way in the backup register and on the ticket.'
        + (isImage ? ' Scan anything you restore from it.' : (skipExtensions ? ' Browser extension folders are left out.' : ' Browser extension folders are included.'));
    let carry = '';
    const checks = [];
    let freshCheck = null;
    let carryCheck = null;
    let gentleCheck = null;
    if (!isImage) {
      const started = prev ? stampWhen(prev.stamp) + (Number(prev.runCount) > 1 ? ', ' + Number(prev.runCount) + ' runs so far' : '') : '';
      if (prev && hasTicketNo) {
        carry = '\n\nA backup of this PC for this ticket is already on the NAS (started ' + started + '). This run carries on from it: files already copied are skipped, so only what’s missing is copied. Nothing already on the NAS is deleted. A file that has changed on this PC since then replaces its earlier copy.';
        freshCheck = { label: 'Start a separate new backup instead (copies everything again)', checked: false };
        checks.push(freshCheck);
      } else if (prev) {
        // Without a ticket the folder is only "job <date>", and another
        // customer's PC with the same name may have been backed up there
        // today. Carrying on would put this PC's files in with theirs, so the
        // technician has to say it is the same PC.
        carry = '\n\nA backup of a PC with this name is already in today’s job folder on the NAS (started ' + started + '). No ticket is loaded, so it may be another customer’s PC with the same name. A new backup is started unless you tick the box to carry on from it.';
        carryCheck = { label: 'It is this same PC: carry on from that backup (only what’s missing is copied)', checked: false };
        checks.push(carryCheck);
      }
      gentleCheck = { label: 'Gentle mode for a failing drive: copy one file at a time and skip unreadable files straight away', checked: !!risk };
      checks.push(gentleCheck);
      if (risk) carry += '\n\nGentle mode is ticked because ' + risk + '.';
    }
    const human = isImage
      ? 'Create a full system image of this PC to the NAS?\n\nFolder: ' + subLabel + ' \\ <this PC’s name> \\ Image\n\nThis needs administrator rights and can take a while. The PC stays usable.' + held + marked
      : 'Back up all customer files on this PC to the NAS?\n\nFolder: ' + subLabel + ' \\ <this PC’s name> \\ Files\n\nThe PC is not changed.' + carry + held + marked;
    if (!await window.tmConfirm(checks.length ? { message: human, checks } : human)) return;
    if (busy) { toast('Another operation is running.'); return; }
    const startLines = [];
    if (!isImage) {
      // Without a ticket, carrying on has to be ticked.
      const fresh = !!(freshCheck && freshCheck.checked) || !!(carryCheck && !carryCheck.checked);
      // No earlier backup was found: a new one. The NAS could not be checked:
      // the script looks for itself (only with a ticket number).
      job.continueFrom = fresh ? '' : (prev ? prev.stamp : ((probeFailed && hasTicketNo) ? 'auto' : ''));
      if (fresh) startLines.push(carryCheck ? 'Starting a new backup, because carrying on was not ticked. The earlier one stays on the NAS.' : 'Starting a separate new backup, as asked. The earlier one stays on the NAS.');
      if (gentleCheck && gentleCheck.checked) {
        job.gentle = true;
        startLines.push('Gentle mode is on (' + (risk ? risk : 'ticked by you') + '): one file at a time, and a file that cannot be read is skipped at once instead of retried. Run the backup again later to try those files again.');
      }
    }

    setBusy(true, isImage ? els.nasImageStart : els.nasFilesStart, isImage ? 'Creating image…' : 'Backing up…');
    const actKey = isImage ? 'backup:navImage' : 'backup:navFiles';
    curActKey = actKey;
    window.TMActivity && window.TMActivity.start(actKey, isImage ? 'Imaging to NAS' : 'Backing up files to NAS');
    runner.hidden = false;
    titleEl.textContent = isImage ? 'Creating full image…' : 'Backing up customer files…';
    stateEl.textContent = 'Running…';
    stateEl.className = 'repairs-state repairs-state--run';
    logEl.textContent = '';
    logRun.set(logEl, ++nasRuns);
    activeLog = logEl;
    appendLog(activeLog, 'Starting…');
    for (const line of startLines) appendLog(activeLog, line);
    runner.scrollIntoView({ behavior: 'smooth', block: 'start' });

    const call = isImage ? window.backup.navImage({ job }) : window.backup.navFiles({ job });
    const marks = { infected: infected.slice(), skipExtensions };
    call.then((res) => {
      const d = (res && res.data) || {};
      if (res && (res.timedOut || (res.stopped && res.deleteAfter))) {
        // Stopped after a day, or stopped part-way with no answer: what it wrote
        // is on the NAS and in the register.
        let msg = res.stopped ? 'The ' + (isImage ? 'image' : 'backup') + ' stopped before it finished, so do not rely on it. Part of it may be on the NAS.\n' + res.error : res.error;
        if (res.deleteAfter) msg += '\nDelete what it left on the NAS by ' + ukDate(res.deleteAfter) + (res.keepDays ? ' (kept for ' + res.keepDays + ' days).' : '.');
        finishRun(stateEl, false, msg, 'Not finished');
        if (res.registerNote) appendLog(activeLog, String(res.registerNote));
        if (window.TMJobs) window.TMJobs.signal('backup', { text: 'Backup not finished', kind: 'bad', done: false });
        if (res.deleteAfter) noteBackupOnTicket(isImage, { partial: true, timedOut: !res.stopped, stopped: !!res.stopped, takenAt: res.takenAt, deleteAfter: res.deleteAfter, stamp: String(res.stamp || ''), resumed: res.resumed === true, gentle: job.gentle === true }, job, marks);
        return;
      }
      if (!res || !res.ok) { finishRun(stateEl, false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (d.ok && !isImage && !d.totalFiles) {
        // robocopy can exit "success" (0–7) having enumerated nothing — a wrong
        // profile path, a swallowed access error, an empty source. Don't tell the
        // tech the customer's files are safe when zero files were copied.
        finishRun(stateEl, false, 'No files were copied — nothing was backed up. Check the source profiles and the share, then run it again.');
      } else if (d.ok) {
        let msg = isImage ? 'Image complete.' : ('Files backed up — ' + fmt(d.totalBytes || 0) + ' in ' + (d.totalFiles || 0) + ' files.');
        if (!isImage) for (const line of runResultLines(d)) msg += '\n' + line;
        if (d.dest) msg += '\nSaved to: ' + d.dest;
        if (d.deleteAfter) msg += '\nDelete this backup by ' + ukDate(d.deleteAfter) + (d.keepDays ? ' (kept for ' + d.keepDays + ' days).' : '.');
        const gaps = isImage ? [] : profileGaps(d);
        if (!isImage) for (const line of profileLines(d)) appendLog(activeLog, line);
        if (d.registerNote) appendLog(activeLog, String(d.registerNote));
        if (gaps.length) {
          finishRun(stateEl, false, msg + '\n\n' + gapWarning(d, gaps), 'Check before wiping', 'repairs-state--warn');
        } else {
          finishRun(stateEl, true, msg);
        }
        // A backup that needs checking is noted on the job step but not ticked
        // off: the technician ticks it once the missing folders are found.
        // (The note has to be made of words the job list accepts.)
        if (window.TMJobs) window.TMJobs.signal('backup', gaps.length ? { text: 'Check backup', kind: 'warn', done: false } : { text: 'Backup finished', kind: 'ok' });
        noteBackupOnTicket(isImage, d, job, Object.assign({ gaps }, marks));
        if (!isImage && !gaps.length) checkBackupAllThere(d, job);
      } else if (d.deleteAfter) {
        // It failed part-way, but what it copied is on the NAS. Main has put it
        // in the register; say what is missing and note it on the ticket.
        const gaps = isImage ? [] : profileGaps(d);
        let msg;
        if (isImage) {
          msg = 'The image did not finish' + (d.exitCode != null ? ' (Windows Backup exit code ' + d.exitCode + ')' : '') + ', so do not rely on it. Part of an image may have been written to the NAS.';
          if (d.error) msg += '\n' + d.error;
        } else {
          const f = folderCounts(d);
          msg = 'Backup not complete: ' + f.ok + ' of ' + f.total + ' folders copied, ' + fmt(d.totalBytes || 0) + ' in ' + (Number(d.totalFiles) || 0) + ' files.';
          if (f.failed.length) msg += '\nFolders with errors: ' + f.failed.join('; ') + '.';
          else if (d.error) msg += '\n' + d.error;
          for (const line of runResultLines(d)) msg += '\n' + line;
          // A run that failed part-way is carried on from next time.
          msg += '\nRun the backup again to add what is missing: it carries on from this one and skips the files already on the NAS.'
            + ((!d.gentle && (Number(d.failedCount) > 0 || f.failed.length)) ? ' If the drive is failing, tick gentle mode when you do.' : '');
        }
        if (d.dest) msg += '\nSaved to: ' + d.dest;
        msg += '\nDelete this backup by ' + ukDate(d.deleteAfter) + (d.keepDays ? ' (kept for ' + d.keepDays + ' days).' : '.');
        if (!isImage) for (const line of profileLines(d)) appendLog(activeLog, line);
        if (!isImage) for (const line of failedFileLines(d)) appendLog(activeLog, line);
        if (d.registerNote) appendLog(activeLog, String(d.registerNote));
        finishRun(stateEl, false, msg + (gaps.length ? '\n\n' + gapWarning(d, gaps) : ''), 'Not complete');
        if (window.TMJobs) window.TMJobs.signal('backup', { text: 'Backup not finished', kind: 'bad', done: false });
        noteBackupOnTicket(isImage, d, job, Object.assign({ gaps }, marks));
      } else {
        finishRun(stateEl, false, d.error || ('Finished with errors' + (d.exitCode != null ? ' (exit ' + d.exitCode + ')' : '') + '.'));
      }
    }).catch((e) => finishRun(stateEl, false, 'Failed: ' + ((e && e.message) || e)))
      .finally(() => { setBusy(false); activeLog = null; window.TMActivity && window.TMActivity.end(actKey); });
  }

  // ---------- what the file backup really copied ----------
  function ukDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return Number(m[3]) + ' ' + months[Number(m[2]) - 1] + ' ' + m[1];
  }
  function list(v) { return Array.isArray(v) ? v : (v == null ? [] : [v]); }
  // copied items arrive as "<profile> \ <folder>": group them by profile.
  function copiedByProfile(d) {
    const by = {};
    for (const c of list(d.copied)) {
      const m = /^(.*?) \\ (.+)$/.exec(String((c && c.item) || ''));
      if (!m) continue;
      (by[m[1]] = by[m[1]] || {})[m[2]] = { files: Number(c.files) || 0, bytes: Number(c.bytes) || 0 };
    }
    return by;
  }
  const KEY_FOLDERS = ['Desktop', 'Documents', 'Pictures'];
  // Profiles where Desktop, Documents or Pictures was not there, or came across
  // with no files at all. That is what OneDrive backup and folder redirection
  // look like: the real folders live somewhere else. Profiles that hold nothing
  // (service accounts, never-used accounts) are not reported.
  function profileGaps(d) {
    const by = copiedByProfile(d);
    const gaps = [];
    for (const name of Object.keys(by)) {
      if (name === 'Public') continue;
      const items = by[name];
      if (!Object.keys(items).some((k) => items[k].files > 0)) continue;
      const absent = KEY_FOLDERS.filter((k) => !items[k] || items[k].files === 0);
      if (!absent.length) continue;
      const cloud = Object.keys(items).filter((k) => /^OneDrive/i.test(k));
      gaps.push({
        profile: name, absent,
        cloudFiles: cloud.reduce((n, k) => n + items[k].files, 0),
        cloudBytes: cloud.reduce((n, k) => n + items[k].bytes, 0),
        hasCloud: cloud.length > 0,
      });
    }
    return gaps;
  }
  function profileLines(d) {
    const by = copiedByProfile(d);
    const out = [];
    for (const name of Object.keys(by)) {
      const items = by[name];
      const files = Object.keys(items).reduce((n, k) => n + items[k].files, 0);
      const bytes = Object.keys(items).reduce((n, k) => n + items[k].bytes, 0);
      out.push(name + ': ' + files + ' files, ' + fmt(bytes));
    }
    return out.length ? ['', 'Copied for each account:'].concat(out) : out;
  }
  // "X of Y folders copied": every folder robocopy was asked to copy, and the
  // ones it reported errors for (names shown on screen only).
  function folderCounts(d) {
    const all = list(d.copied).filter((c) => c && c.item);
    const failed = all.filter((c) => c.ok === false).map((c) => String(c.item));
    return { total: all.length, ok: all.length - failed.length, failed };
  }
  // The files robocopy gave up on, for the technician to see on screen. They
  // are kept in this run's log only: never logged, saved or sent anywhere.
  function failedFileLines(d) {
    const names = list(d.failedFiles).map(String).filter(Boolean);
    const count = Math.max(Number(d.failedCount) || 0, names.length);
    if (!count) return [];
    const out = ['', count + ' file' + (count === 1 ? '' : 's') + ' could not be copied:'];
    for (const n of names) out.push('  ' + n);
    if (count > names.length) out.push('  …and ' + (count - names.length) + ' more.');
    return out;
  }
  // The gap warning for the ticket note: the same facts as gapWarning(), with
  // no Windows account names (they are often the customer's own name).
  function noteAccounts(d) { return Object.keys(copiedByProfile(d)).filter((n) => n !== 'Public'); }
  function gapNoteLines(d, gaps) {
    const accounts = noteAccounts(d);
    const lines = [];
    for (const g of gaps) {
      const n = accounts.indexOf(g.profile) + 1;
      const who = 'Windows account ' + (n > 0 ? n + ' of ' + accounts.length : '');
      let line = g.absent.join(', ') + (g.absent.length > 1 ? ' were' : ' was') + ' missing or empty for ' + who.trim() + '.';
      if (g.hasCloud && g.cloudFiles > 0) line += ' A OneDrive folder was copied for this account (' + g.cloudFiles + ' files), apart from files kept online only. Check those folders are in the backup.';
      else if (g.hasCloud) line += ' A OneDrive folder was found but no files came across from it, so these folders were NOT backed up.';
      else line += ' If this PC uses OneDrive or redirected folders, those folders were NOT backed up.';
      lines.push(line);
    }
    return lines;
  }
  function gapWarning(d, gaps) {
    const lines = ['CHECK BEFORE WIPING THIS PC'];
    for (const g of gaps) {
      let line = g.absent.join(', ') + (g.absent.length > 1 ? ' were' : ' was') + ' missing or empty for ' + g.profile + '.';
      if (g.hasCloud && g.cloudFiles > 0) {
        line += ' A OneDrive folder was copied for this account (' + g.cloudFiles + ' files, ' + fmt(g.cloudBytes) + '), apart from files kept online only. Open the backup and check those folders are in it.';
      } else if (g.hasCloud) {
        line += ' A OneDrive folder was found for this account but no files came across from it, so these folders were NOT backed up.';
      } else {
        line += ' If this PC uses OneDrive or redirected folders, those folders live somewhere else and were NOT backed up.';
      }
      lines.push(line);
    }
    lines.push('Find where these folders really are and copy them by hand before Windows is reinstalled.');
    return lines.join('\n');
  }

  // A private note on the ticket is the record of what is held and when it has
  // to go. No folder or account names: Syncro already knows whose ticket it is.
  // The data job's "Check the backup is all there": right after a complete
  // file backup, count each folder on the NAS against the backup's manifest.
  // Only while that job is running (it is the only one with the step).
  async function checkBackupAllThere(d, job) {
    const a = window.TMJobs && window.TMJobs.active && window.TMJobs.active();
    if (!a || a.id !== 'data' || !(window.backup && window.backup.navCount) || !d || !d.stamp) return;
    const logEl = activeLog;
    const run = logEl ? logRun.get(logEl) : undefined;
    const say = (line) => { if (logEl && logRun.get(logEl) === run) appendLog(logEl, line); };
    try {
      const res = await window.backup.navCount({ stamp: String(d.stamp), job });
      const c = res && res.ok ? res.data : null;
      if (!c) { say('The backup could not be counted on the NAS. Tick “Check the backup is all there” by hand once you have looked.'); return; }
      if (c.matched) {
        const n = Number(c.files || 0).toLocaleString('en-GB');
        say('Checked on the NAS: ' + n + ' files, every folder matches the backup’s manifest.');
        window.TMJobs.signal('bkcheck', { text: n + ' files match', kind: 'ok' });
      } else {
        const short = (c.items || []).filter((x) => x.manifest != null && (x.nas == null || x.nas < x.manifest)).length;
        say('Checked on the NAS: ' + short + ' folder' + (short === 1 ? ' has' : 's have') + ' fewer files than the backup’s manifest. Run the backup again: it carries on and copies what is missing.');
        window.TMJobs.signal('bkcheck', { text: short + (short === 1 ? ' folder' : ' folders') + ' not all there', kind: 'warn', done: false });
      }
    } catch { say('The backup could not be counted on the NAS. Tick “Check the backup is all there” by hand once you have looked.'); }
  }

  // Posts the delete-by note itself (rather than through tmSyncroPost, which
  // gives no answer back) so the backup log always says whether the note was
  // added. A backup nobody is reminded to delete stays on the NAS for good.
  // marks: { gaps, infected: [reasons], skipExtensions } from this run.
  async function noteBackupOnTicket(isImage, d, job, marks) {
    if (!d.deleteAfter || !(window.syncro && window.syncro.postNote)) return;
    const logEl = activeLog; // the caller clears activeLog once this returns
    // Only this run's log gets the line: a backup started while the note is
    // still posting has cleared the box and owns it now.
    const run = logEl ? logRun.get(logEl) : undefined;
    const say = (line) => { if (logEl && logRun.get(logEl) === run) { appendLog(logEl, line); return true; } return false; };
    const t = currentTicket();
    if (!t || !t.id) return;
    const byHand = ' Add one by hand: backup taken ' + ukDate(d.takenAt) + ', delete by ' + ukDate(d.deleteAfter) + '.';
    if (String(t.number || '') !== String((job && job.ticketNumber) || '')) {
      say('The ticket was changed while the backup ran, so no note was added to it.' + byHand);
      return;
    }
    const esc = window.tmEsc || ((x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const m = marks || {};
    const what = isImage ? 'Full system image' : ((d.timedOut || d.stopped) ? 'Customer files' : ('Customer files, ' + fmt(d.totalBytes || 0) + ' in ' + (Number(d.totalFiles) || 0) + ' files' + (d.resumed ? ' (the whole backup, all runs)' : '')));
    const extra = [];
    if (!isImage && d.resumed) {
      // Counts only, like the rest of the note.
      extra.push('Continued run' + (Number(d.runCount) > 1 ? ' (run ' + Number(d.runCount) + ')' : '') + ': carried on from the backup started ' + stampWhen(d.stamp)
        + '. Files already on the NAS were skipped' + ((d.summaryKnown === true && !d.timedOut) ? ' (' + plural(d.runCopied, 'file') + ' copied this run, ' + plural(d.runSkipped, 'file') + ' already there)' : '') + '.');
    }
    if (!isImage && d.gentle) extra.push('Copied in gentle mode (one file at a time, no retries) because the drive may be failing.');
    if (d.partial) {
      // Counts only: folder and file names stay on the technician's screen.
      if (d.timedOut) extra.push('NOT COMPLETE: stopped after 24 hours. Do not rely on it.');
      else if (d.stopped) extra.push('NOT COMPLETE: it stopped before it finished, and part of it may be on the NAS. Do not rely on it.');
      else if (isImage) extra.push('NOT COMPLETE: the image did not finish. Do not rely on it.');
      else {
        const f = folderCounts(d);
        const nf = Math.max(Number(d.failedCount) || 0, list(d.failedFiles).length);
        extra.push('NOT COMPLETE: ' + f.ok + ' of ' + f.total + ' folders copied' + (nf ? '; ' + nf + ' file' + (nf === 1 ? '' : 's') + ' could not be copied (the list was shown on screen when the backup finished)' : '') + '.');
      }
    }
    const gaps = Array.isArray(m.gaps) ? m.gaps : [];
    if (gaps.length) {
      for (const line of gapNoteLines(d, gaps)) extra.push('CHECK BEFORE WIPING THIS PC: ' + line);
      extra.push('Find where these folders really are and copy them by hand before Windows is reinstalled.');
      const by = copiedByProfile(d);
      const per = noteAccounts(d).map((name, i) => {
        const items = by[name];
        const files = Object.keys(items).reduce((n, k) => n + items[k].files, 0);
        const bytes = Object.keys(items).reduce((n, k) => n + items[k].bytes, 0);
        return 'account ' + (i + 1) + ', ' + files + ' files, ' + fmt(bytes);
      });
      if (per.length) extra.push('Copied for each Windows account: ' + per.join('; ') + '.');
    }
    if (Array.isArray(m.infected) && m.infected.length) {
      extra.push('Taken from a PC that may be infected (' + m.infected.join(', and ') + ').'
        + (isImage ? '' : (m.skipExtensions ? ' Browser extension folders were left out.' : ' Browser extension folders were included.'))
        + ' Scan it before restoring anything from it.');
    }
    const html = '<p><strong>Customer backup held on the workshop NAS</strong></p><ul>'
      + '<li>What: ' + esc(what) + '</li>'
      + extra.map((x) => '<li>' + esc(x) + '</li>').join('')
      + '<li>Taken: ' + esc((!isImage && d.resumed && stampDay(d.stamp)) ? ukDate(stampDay(d.stamp)) + ' (latest run ' + ukDate(d.takenAt) + ')' : ukDate(d.takenAt)) + '</li>'
      + '<li>Delete by: ' + esc(ukDate(d.deleteAfter)) + '</li>'
      + '<li>Backup reference: ' + esc((isImage ? 'Image ' : 'Files ') + (String(d.stamp || '') || 'not known (stopped before it finished)')) + '</li></ul>';
    // Customer view is checked when the toast is shown: it can be turned on
    // while the question is open or Syncro answers.
    const quiet = () => (window.tmPresent ? window.tmPresent.on() : !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]'));
    let posted = false;
    try {
      // Wrong-customer fail-safe (thispc-ui.js): asks first while the amber warning is showing.
      const go = window.tmTicketGuard ? await window.tmTicketGuard.confirm('Send this to the ticket') : true;
      const now = currentTicket();
      if (go && now && String(now.id) === String(t.id)) {
        const res = await window.syncro.postNote({ ticketId: t.id, subject: 'TM Toolset — Backup held on NAS', body: html, hidden: true });
        posted = !!(res && res.ok);
      }
    } catch (e) { posted = false; }
    if (posted) {
      say('A private note with the delete-by date was added to ticket #' + t.number + '.');
      if (!quiet()) toast('Posted to ticket #' + t.number + ' as a private note.');
    } else {
      // When a newer backup has taken over the log, the toast carries the dates.
      const logged = say('No note was added to ticket #' + t.number + '.' + byHand);
      if (!quiet()) toast(logged ? 'The delete-by note was not added to the ticket. See the backup log.' : 'The delete-by note was not added to ticket #' + t.number + '.' + byHand);
    }
  }

  // ---------- sub-nav ----------
  function showSub(name) {
    for (const b of document.querySelectorAll('#panel-backup .subtab')) {
      const on = b.dataset.bsub === name;
      b.classList.toggle('subtab--active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const sections = { nas: 'bk-nas', stored: 'bk-stored', restorefiles: 'bk-restorefiles', map: 'bk-map', create: 'bk-create', mount: 'bk-mount', restore: 'bk-restore' };
    for (const key of Object.keys(sections)) {
      const s = document.getElementById(sections[key]);
      if (s) s.hidden = key !== name;
    }
    // Stored backups and Restore files read the NAS when first shown.
    try { window.dispatchEvent(new CustomEvent('tm-backup-sub', { detail: name })); } catch { /* ignore */ }
  }
  // Other parts of the app open a sub-tab of Backup (the start-up line, the
  // Stored backups list's "Restore…").
  function openSub(name) {
    if (window.tmStorage) window.tmStorage.show('backup');
    const tab = document.querySelector('.tab[data-tab="storage"]');
    if (tab) tab.click();
    setTimeout(() => showSub(name), 40);
  }
  window.TMBackup = { openSub, showSub, isBusy: () => busy };

  function wire() {
    els.disks = $('#bkDisks');
    els.mapStatus = $('#bkMapStatus');
    els.mapError = $('#bkMapError');
    els.mapErrorDetail = $('#bkMapErrorDetail');
    els.srcVol = $('#bkSrcVol');
    els.target = $('#bkTarget');
    els.targetLabel = $('#bkTargetLabel');
    els.name = $('#bkName');
    els.createHint = $('#bkCreateHint');
    els.createRunner = $('#bkCreateRunner');
    els.createTitle = $('#bkCreateTitle');
    els.createState = $('#bkCreateState');
    els.createLog = $('#bkCreateLog');
    els.mountPath = $('#bkMountPath');
    els.mountGo = $('#bkMountGo');
    els.mounts = $('#bkMounts');
    els.applyImg = $('#bkApplyImg');
    els.applyDest = $('#bkApplyDest');
    els.applyIndex = $('#bkApplyIndex');
    els.applyRunner = $('#bkApplyRunner');
    els.applyTitle = $('#bkApplyTitle');
    els.applyState = $('#bkApplyState');
    els.applyLog = $('#bkApplyLog');
    els.modal = $('#bkModal');
    els.modalTitle = $('#bkModalTitle');
    els.modalMsg = $('#bkModalMsg');
    els.modalFields = $('#bkModalFields');
    els.modalOk = $('#bkModalOk');
    els.modalCancel = $('#bkModalCancel');
    // One-click NAS backup
    els.nasTargetPath = $('#bkNasTargetPath');
    els.nasTargetSub = $('#bkNasTargetSub');
    els.nasTestResult = $('#bkNasTestResult');
    els.nasTest = $('#bkNasTest');
    els.nasEdit = $('#bkNasEdit');
    els.nasJob = $('#bkNasJob');
    els.nasFilesStart = $('#bkNasFilesStart');
    els.nasFilesRunner = $('#bkNasFilesRunner');
    els.nasFilesTitle = $('#bkNasFilesTitle');
    els.nasFilesState = $('#bkNasFilesState');
    els.nasFilesLog = $('#bkNasFilesLog');
    els.nasImageStart = $('#bkNasImageStart');
    els.nasImageRunner = $('#bkNasImageRunner');
    els.nasImageTitle = $('#bkNasImageTitle');
    els.nasImageState = $('#bkNasImageState');
    els.nasImageLog = $('#bkNasImageLog');
    if (!els.disks) return;

    for (const b of document.querySelectorAll('#panel-backup .subtab')) {
      b.addEventListener('click', () => showSub(b.dataset.bsub));
      b.setAttribute('aria-pressed', String(b.classList.contains('subtab--active')));
    }
    $('#bkRefresh').addEventListener('click', loadMap);
    for (const r of document.querySelectorAll('input[name="bkMode"]')) r.addEventListener('change', syncCreateMode);
    $('#bkTargetPick').addEventListener('click', pickCreateTarget);
    $('#bkCreateStart').addEventListener('click', startCreate);
    $('#bkMountPick').addEventListener('click', () => window.backup.pickImage().then((p) => { if (p) { els.mountPath.value = p; els.mountGo.disabled = busy; } }));
    $('#bkMountGo').addEventListener('click', doMount);
    $('#bkApplyPick').addEventListener('click', () => window.backup.pickImage().then((p) => { if (p) els.applyImg.value = p; }));
    $('#bkApplyStart').addEventListener('click', startApply);
    // The question is asked by the main process in a window of its own.
    $('#bkBootRecovery').addEventListener('click', () => {
      window.backup.bootRecovery().then((r) => {
        if (r && r.cancelled) return;
        // Refused while a boot repair runs: say that, not "restart another way".
        if (r && r.refused && r.error) { toast(r.error); return; }
        if (!r || !r.ok) toast('The PC could not be restarted into recovery. Hold Shift and choose Restart from the Start menu instead.');
      }).catch(() => toast('The PC could not be restarted into recovery. Hold Shift and choose Restart from the Start menu instead.'));
    });
    for (const b of document.querySelectorAll('#panel-backup [data-openurl]')) {
      b.addEventListener('click', () => window.sys && window.sys.openUrl(b.dataset.openurl));
    }
    els.modalCancel.addEventListener('click', closeModal);
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeModal(); });
    // Escape closes it and Tab stays inside it (shared rules in ui-prompt.js).
    if (window.tmModal) window.tmModal.attach(els.modal, closeModal);

    // One-click NAS backup
    if (els.nasTest) els.nasTest.addEventListener('click', testNasTarget);
    if (els.nasEdit) els.nasEdit.addEventListener('click', editNasTarget);
    if (els.nasFilesStart) els.nasFilesStart.addEventListener('click', () => startNasStage('files'));
    if (els.nasImageStart) els.nasImageStart.addEventListener('click', () => startNasStage('image'));
    if (window.activeTicket && window.activeTicket.onChange) window.activeTicket.onChange(updateNasJob);
    updateNasJob();
    // The virus clean-up warning: each time Backup is shown, and when a job is picked up.
    updateVirusWarn();
    window.addEventListener('tm-job-ready', updateVirusWarn);
    const bkPanel = document.getElementById('panel-backup');
    if (bkPanel && window.MutationObserver) new MutationObserver(() => { if (!bkPanel.hidden) updateVirusWarn(); }).observe(bkPanel, { attributes: true, attributeFilter: ['hidden'] });

    if (window.backup && window.backup.onProgress) {
      window.backup.onProgress((msg) => {
        if (activeLog) { appendLog(activeLog, msg); window.TMActivity && window.TMActivity.update(curActKey, String(msg)); }
        // Restore files (restore-files-ui.js) shows its own progress.
        else if (window.TMRestore && window.TMRestore.isBusy()) { try { window.TMRestore.progress(msg); } catch { /* ignore */ } }
      });
    }
    syncCreateMode();

    // Loaded lazily when the Storage hub shows the Backup & Clone sub-tab.
    window.addEventListener('tm-storage-show', (e) => {
      if (e.detail === 'backup' && !loadedOnce) {
        loadedOnce = true;
        loadMap();
        loadNasTarget();
        updateNasJob();
      }
    });
  }

  window.addEventListener('DOMContentLoaded', wire);
})();
