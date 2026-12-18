'use strict';

// Boot drive tab: the Windows installers (ISOs) kept on the stick, or in a library
// folder when TM Toolset runs from a PC. Everything shown comes from main as plain
// data and is put on the page with textContent; nothing is inserted as HTML.
window.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('panel-bootdrive');
  if (!panel || !window.bootdrive) return;
  const $ = (id) => document.getElementById(id);
  const els = { lead: $('bdLead'), status: $('bdStatus'), error: $('bdError'), body: $('bdBody'), where: $('bdWhere'), job: $('bdJob'), jobTxt: $('bdJobTxt'), jobBar: $('bdJobBar'), jobCancel: $('bdJobCancel'), listHead: $('bdListHead'), list: $('bdList'), get: $('bdGet'), refresh: $('bdRefresh'), add: $('bdAdd'), home: $('bdHome'), tools: $('bdTools'), toolsHead: $('bdToolsHead'), toolFound: $('bdToolFound'), check: $('bdCheck'), sticks: $('bdSticks'), sticksHead: $('bdSticksHead') };

  let loaded = false;
  let loading = false;
  let pending = null;     // a reload asked for while one was running (true = a fresh check)
  let busy = false;       // an ISO is being checked or copied
  let cancelling = false; // Cancel was pressed; ignore progress lines until the job ends
  let state = null;
  let wantFocus = null;   // installer to give the keyboard focus back to after the next reload
  let wantToolFocus = null; // the same for a boot tool card ('add': the add button)
  let toolFocusAfter = null; // label of the button in the add-tool box to focus after it is redrawn

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // Text where `backticks` mark something to type: becomes text nodes and <code>.
  function rich(parent, text) {
    String(text || '').split('`').forEach((part, i) => {
      if (!part) return;
      parent.appendChild(i % 2 ? el('code', null, part) : document.createTextNode(part));
    });
    return parent;
  }
  function btn(label, cls, onClick) {
    const b = el('button', 'btn ' + (cls || 'btn--ghost'), label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function toast(msg, isError) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, 4200);
  }
  const gb = (n) => (n == null ? '?' : (Math.round(n * 10) / 10) + ' GB');

  function setBusy(on) {
    busy = on;
    els.add.disabled = on || !!(state && state.ctx.dirError);
    els.refresh.disabled = on;
    els.job.hidden = !on;
    panel.querySelectorAll('[data-bd-lock]').forEach((b) => { b.disabled = on; });
  }

  // ----- your USB sticks -----
  // Each stick plugged in: whether it boots, which TM Toolset is on it, and whether
  // its saved keys and settings match this PC's. Adding or updating never erases.
  let sticks = null;          // { sticks, ventoy, app } from main; null until the first look
  let sticksErr = '';
  let sticksLoading = false;
  let sticksAgain = false;
  let stickFocus = null;      // the stick whose card gets the keyboard focus back after a job
  const bytesGb = (n) => (n == null ? '?' : (Math.round((n / 1073741824) * 10) / 10) + ' GB');
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const stickName = (s) => (s.label || s.model) + (s.letters.length ? ' (' + s.letters.map((l) => l + ':').join(', ') + ')' : ' (Disk ' + s.number + ')');
  const canCopy = (s) => !!(s.files && s.files.ok);
  // What a stick still needs from this PC: 'add', 'update', 'finish' or null.
  function need(s) {
    if (!canCopy(s)) return null;
    const t = s.toolset.state;
    return t === 'partial' ? (s.toolset.newer ? null : 'finish') : t === 'old' ? 'update' : (t === 'none' && s.ours) ? 'add' : null;
  }
  const oldLoader = (s) => !!(s.ventoy && s.loaderOld && s.offered && s.action === 'update');
  // Storage drivers on a TM boot stick (TM-Tools\Drivers\Storage): 'update' when they are
  // missing, older than the library, damaged, or their automatic loading is out of date.
  const drvLibReady = () => !!(sticks && sticks.driversLib && sticks.driversLib.state === 'ready');
  function drvNeed(s) {
    const d = s.drivers;
    if (!d || !s.ours || !s.ventoy || !canCopy(s) || !drvLibReady()) return null;
    if (d.state === 'none') return 'none';
    return d.state === 'old' || d.damaged || d.autoLoadOld ? 'update' : null;
  }
  const openMake = (s) => document.dispatchEvent(new CustomEvent('tm-bootdrive-make', { detail: { key: s.key } }));

  // Copy TM Toolset and/or the saved settings to one stick.
  // Returns 'ok', 'failed', 'cancelled' or 'declined' (the technician said no, nothing ran).
  // The saved keys are never put on a stick without a question that names the stick,
  // or a button that says so.
  async function stickCopy(s, wantApp, wantKeys, quiet) {
    if (busy) return 'declined';
    if (!quiet && wantApp && (wantKeys || (s.toolset.state === 'none' && !s.ours))) {
      const ok = await window.tmConfirm('Add TM Toolset ' + sticks.pc + ' to ' + stickName(s) + '?\n\n' + (wantKeys ? 'Your saved keys and settings are copied with it, so only do this on a stick of your own. ' : '') + 'Nothing on the stick is erased.');
      if (!ok) return 'declined';
    }
    if (!quiet && wantKeys && s.settings.state === 'stickNewer') {
      const ok = await window.tmConfirm('The settings on ' + stickName(s) + " were changed more recently than the ones on this PC.\n\nReplace them with this PC's keys and settings?");
      if (!ok) return 'declined';
    }
    stickFocus = s.key;
    const r = await runJob(wantApp ? 'Copying TM Toolset to a stick' : 'Copying settings to a stick', 'Looking at the stick…', () => window.bootdrive.toolset(s.key, wantApp, wantKeys));
    if (!r.ok) { toast(r.error, !r.cancelled); return r.cancelled ? 'cancelled' : 'failed'; }
    const d = r.data;
    toast((d.app ? 'TM Toolset ' + d.version + ' is on ' + d.letter + ':' + (d.keys ? ', with your keys and settings.' : '.') : d.keys ? 'Your keys and settings were copied to ' + d.letter + ':.' : 'Nothing needed copying.'));
    return 'ok';
  }
  // Copy the library's storage drivers to a TM boot stick (and rebuild its automatic
  // loading when that is on). Returns 'ok', 'failed' or 'cancelled'.
  async function drvUpdate(s) {
    if (busy) return 'declined';
    stickFocus = s.key;
    const r = await runJob('Updating the storage drivers on a stick', 'Checking the storage drivers…', () => window.bootdrive.driversCopy({ key: s.key }));
    if (!r.ok) { toast(r.error, !r.cancelled); return r.cancelled ? 'cancelled' : 'failed'; }
    toast(r.data.toast, !!r.data.autoFailed);
    return 'ok';
  }
  // The settings go with a first copy of the app only (never with an update), and only
  // from that stick's own button, which asks first.
  const keysWithApp = (s) => s.toolset.state === 'none' && s.settings.state === 'none' && !!s.settings.pc;

  function renderStick(s) {
    const a = sticks.app || {};
    const n = need(s);
    const ts = s.toolset.state;
    const card = el('div', 'drv-panel bd-usb' + (n || oldLoader(s) || drvNeed(s) ? ' bd-usb--amber' : ts === 'ok' || ts === 'newer' ? ' bd-usb--ok' : ''));
    card.dataset.bdStick = s.key;
    const left = el('div');
    const h = el('h3', null, stickName(s));
    h.appendChild(el('span', 'drv-tag ' + (s.ventoy ? 'drv-tag--ok' : 'drv-tag--ghost'), s.ventoy ? 'Bootable' : 'Not bootable'));
    if (n === 'add') h.appendChild(el('span', 'drv-tag drv-tag--fix', 'No TM Toolset'));
    else if (n === 'update') h.appendChild(el('span', 'drv-tag drv-tag--fix', 'TM Toolset update'));
    else if (ts === 'partial') h.appendChild(el('span', 'drv-tag drv-tag--fix', 'Copy not finished'));
    else if (ts === 'ok') h.appendChild(el('span', 'drv-tag drv-tag--ok', 'Up to date'));
    if (oldLoader(s)) h.appendChild(el('span', 'drv-tag drv-tag--fix', 'Boot loader update'));
    left.appendChild(h);
    const kv = el('dl', 'bd-kv');
    const row = (k, mark, text, dim) => {
      kv.appendChild(el('dt', null, k));
      const dd = el('dd', mark ? null : 'muted');
      if (mark) { dd.appendChild(el('span', mark === 'ok' ? 'bd-g-ok' : 'bd-g-warn', mark === 'ok' ? '✓' : '!')); dd.appendChild(document.createTextNode(' ')); }
      dd.appendChild(document.createTextNode(text));
      if (dim) dd.appendChild(el('span', 'muted', ' · ' + dim));
      kv.appendChild(dd);
    };
    row('Stick', null, s.model + ', ' + bytesGb(s.sizeBytes) + (canCopy(s) ? ' · ' + bytesGb(s.files.freeBytes) + ' free' : ''));
    if (s.ventoy) row('Boot loader', oldLoader(s) ? 'warn' : 'ok', 'Ventoy' + (s.ventoyVersion ? ' ' + s.ventoyVersion : ', not made by TM Toolset'), oldLoader(s) ? 'Ventoy ' + sticks.ventoy.version + ' is available' : '');
    else row('Boot loader', null, 'None. This is an ordinary stick.');
    if (s.ventoy && s.installers != null) row('Installers', s.installers ? 'ok' : null, s.installers ? plural(s.installers, 'Windows installer', 'Windows installers') : 'None yet');
    if (s.ventoy && s.bootTools) row('Boot tools', 'ok', plural(s.bootTools, 'tool', 'tools'));
    const dv = s.drivers;
    if (s.ventoy && dv) {
      const auto = dv.autoLoad ? (dv.autoLoadOld ? 'automatic loading needs updating' : 'loaded automatically') : '';
      if (dv.damaged) row('Storage drivers', 'warn', 'Their list is damaged', drvLibReady() ? 'update them to fix it' : '');
      else if (dv.state === 'same') row('Storage drivers', dv.autoLoadOld ? 'warn' : 'ok', 'Up to date', auto);
      else if (dv.state === 'old') row('Storage drivers', 'warn', "Older than this PC's", auto);
      else if (dv.state === 'none') row('Storage drivers', drvLibReady() && s.ours ? 'warn' : null, 'Not on this stick');
      else row('Storage drivers', null, 'On this stick', auto);
    }
    if (canCopy(s)) {
      if (ts === 'none') row('TM Toolset', s.ours ? 'warn' : null, 'Not on this stick');
      else if (ts === 'partial') row('TM Toolset', 'warn', 'Only part-copied');
      else if (ts === 'old') row('TM Toolset', 'warn', s.toolset.version, 'this PC has ' + sticks.pc);
      else if (ts === 'newer') row('TM Toolset', 'ok', s.toolset.version, 'newer than this PC (' + sticks.pc + ')');
      else if (ts === 'ok') row('TM Toolset', 'ok', s.toolset.version, 'same as this PC');
      const st = s.settings.state;
      const when = s.settings.when ? new Date(s.settings.when).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
      if (st === 'same') row('Keys & settings', 'ok', 'Same as this PC');
      else if (st === 'pcNewer') row('Keys & settings', 'warn', "Not the same as this PC's", "this PC's are newer");
      else if (st === 'stickNewer') row('Keys & settings', 'warn', 'Changed on the stick' + (when ? ' on ' + when : ''), "newer than this PC's");
      else if (st === 'stickOnly') row('Keys & settings', 'ok', 'On the stick', 'this PC has none saved');
      else if (st === 'none' && ts !== 'none') row('Keys & settings', 'warn', 'Not on this stick');
    }
    left.appendChild(kv);
    card.appendChild(left);

    const acts = el('div', 'bd-usb__acts');
    const add = (label, cls, fn, off) => { const b = btn(label, cls, fn); if (off) b.disabled = true; else { b.dataset.bdLock = '1'; b.disabled = busy; } acts.appendChild(b); return b; };
    const note = (text, cls) => acts.appendChild(el('p', (cls || 'muted') + ' bd-usb__note', text));
    const after = async (res) => { if (res !== 'declined') await loadSticks(); };
    const stuck = ts === 'partial' && s.toolset.newer;   // part-copied by a newer TM Toolset than this PC's
    if (!canCopy(s)) {
      if (s.offered && !s.ventoy) add('Make this stick bootable…', 'btn--ghost', () => openMake(s));
      note(s.files && s.files.why ? s.files.why : "This stick can't be used.");
    } else {
      const mb = a.available ? Math.max(1, Math.round(a.bytes / 1048576)) : 0;
      if (!s.ventoy && s.offered) add('Make this stick bootable…', 'btn--ghost', () => openMake(s));
      if ((ts === 'none' || ts === 'old' || ts === 'partial') && !stuck) {
        const label = ts === 'old' ? 'Update TM Toolset to ' + sticks.pc : ts === 'partial' ? 'Finish copying TM Toolset' : s.ventoy ? 'Add TM Toolset to this stick' : 'Add TM Toolset only (keeps files)';
        add(label, s.ventoy || ts !== 'none' ? 'btn--action' : 'btn--ghost btn--sm', async () => after(await stickCopy(s, true, keysWithApp(s), false)), !a.available);
      }
      if (oldLoader(s)) add('Update boot loader…', 'btn--ghost btn--sm', () => openMake(s));
      if (drvNeed(s)) add('Update storage drivers', 'btn--ghost btn--sm', async () => after(await drvUpdate(s)));
      const st = s.settings.state;
      if (ts !== 'none' && s.settings.pc && (st === 'none' || st === 'pcNewer' || st === 'stickNewer')) {
        add(st === 'none' ? 'Copy my keys and settings' : 'Copy my keys and settings again', 'btn--ghost btn--sm', async () => after(await stickCopy(s, false, true, false)));
      }
      if (stuck) note('A newer TM Toolset (' + s.toolset.version + ') was being copied to this stick and did not finish. Finish it from a PC that has that version or newer.', 'bd-g-warn');
      else if ((ts === 'none' || ts === 'old' || ts === 'partial') && !a.available) note('TM Toolset cannot be copied from here. ' + (a.why || ''), 'bd-g-warn');
      else if (ts === 'none') note('Adds ' + sticks.pc + ' (about ' + mb + ' MB). Nothing on the stick is erased.' + (keysWithApp(s) ? ' Your keys and settings are copied too, after you confirm.' : ''));
      else if (ts === 'old' || ts === 'partial') note('Saved builds and other data on the stick are kept.');
      else if (ts === 'newer') note('This stick has a newer TM Toolset than this PC. Update this PC from the Settings tab.');
    }
    card.appendChild(acts);
    return card;
  }

  function renderSticks() {
    const act = document.activeElement;
    const had = act && els.sticks.contains(act) ? act.closest('[data-bd-stick]') : null;
    const hadKey = had ? had.dataset.bdStick : stickFocus;
    stickFocus = null;
    els.sticks.textContent = '';
    if (!sticks) {
      els.sticksHead.textContent = 'Your USB sticks';
      els.sticks.appendChild(el('p', (sticksErr ? 'bd-g-bad' : 'muted') + ' bd-empty', sticksErr ? "The USB sticks couldn't be listed. " + sticksErr + ' Press Check for updates to try again.' : 'Looking for USB sticks…'));
      return;
    }
    const list = sticks.sticks;
    els.sticksHead.textContent = 'Your USB sticks' + (list.length ? ' (' + list.length + ')' : '');
    if (sticksErr) els.sticks.appendChild(el('p', 'bd-g-warn bd-empty', "The USB sticks couldn't be listed again, so this list may be out of date. " + sticksErr + ' Press Check for updates to try again.'));
    if (!list.length) els.sticks.appendChild(el('p', 'muted bd-empty', 'No USB stick is plugged in. Plug one in and it shows here, or press Make a bootable stick to set one up.'));
    list.forEach((s) => els.sticks.appendChild(renderStick(s)));
    if (hadKey) {
      const card = [...els.sticks.querySelectorAll('[data-bd-stick]')].find((c) => c.dataset.bdStick === hadKey);
      const b = (card && card.querySelector('button:not(:disabled)')) || els.refresh;
      if (b && !b.disabled) b.focus();
    }
  }

  // The things-to-do summary: what "Check for updates" found on the sticks and installers.
  function renderCheck() {
    const box = els.check;
    box.textContent = '';
    const lines = [];
    const todo = [];
    if (sticks) {
      const a = sticks.app || {};
      sticks.sticks.forEach((s) => {
        const n = need(s);
        if (n === 'add') lines.push([stickName(s), ' does not have TM Toolset on it.']);
        else if (n === 'update') lines.push([stickName(s), ' has TM Toolset ' + s.toolset.version + '. This PC has ' + sticks.pc + '.']);
        else if (n === 'finish') lines.push([stickName(s), ': TM Toolset was only part-copied.']);
        if (n) todo.push(s);
        if (oldLoader(s)) lines.push([stickName(s), ' has an older boot loader (Ventoy ' + s.ventoyVersion + '). Press Update boot loader on its card.']);
        const dn = drvNeed(s);
        if (dn === 'none') lines.push([stickName(s), " doesn't have the storage drivers. Press Update storage drivers on its card."]);
        else if (dn) lines.push([stickName(s), ' needs the storage drivers updating. Press Update storage drivers on its card.']);
      });
    }
    const newer = !!(state && state.items.some((it) => it.canGetNewer));
    if (newer) lines.push(['', 'A newer Windows 11 is out. See “Get the latest Windows 11” further down.']);
    box.hidden = !lines.length;
    if (!lines.length) return;
    const left = el('div');
    left.appendChild(el('strong', null, plural(lines.length, 'thing', 'things') + ' to do:'));
    const ul = el('ul');
    lines.forEach(([name, text]) => { const li = el('li'); if (name) li.appendChild(el('span', 'bd-g-warn', name)); li.appendChild(document.createTextNode(text)); ul.appendChild(li); });
    if (!newer && state && state.items.length && !state.offline) ul.appendChild(el('li', 'muted', 'Your Windows installers are up to date.'));
    if (todo.length && !(sticks.app && sticks.app.available)) ul.appendChild(el('li', 'muted', 'TM Toolset cannot be copied from here. ' + ((sticks.app && sticks.app.why) || '')));
    left.appendChild(ul);
    box.appendChild(left);
    if (todo.length && sticks.app && sticks.app.available) {
      const b = btn(todo.length === 1 ? 'Update the stick' : todo.length === 2 ? 'Update both sticks' : 'Update all ' + todo.length + ' sticks', 'btn--action', async () => {
        // Keys are never copied from here: each stick's own button does that, and asks.
        let done = 0; let bad = 0;
        for (const s of todo) {
          const res = await stickCopy(s, true, false, true);
          if (res === 'cancelled' || res === 'declined') break;
          if (res === 'ok') done++; else bad++;
        }
        if (bad) toast(plural(done, 'stick was', 'sticks were') + ' updated. ' + plural(bad, 'stick', 'sticks') + " couldn't be: see its card and try it again.", true);
        else if (done > 1) toast('TM Toolset is up to date on ' + done + ' sticks.');
        loadSticks();
      });
      b.dataset.bdLock = '1';
      b.disabled = busy;
      box.appendChild(b);
    }
  }

  async function loadSticks() {
    if (sticksLoading) { sticksAgain = true; return; }
    sticksLoading = true;
    if (!sticks) renderSticks();
    let r;
    try { r = await window.bootdrive.sticks(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    sticksLoading = false;
    if (sticksAgain) { sticksAgain = false; return loadSticks(); }
    if (r.ok) { sticks = r.data; sticksErr = ''; } else sticksErr = r.error || 'Windows did not answer.';
    renderSticks();
    renderCheck();
    // The Storage drivers section says which sticks have the drivers.
    document.dispatchEvent(new CustomEvent('tm-bootdrive-sticks', { detail: sticks }));
  }

  // ----- where the installers live -----
  function renderWhere(d) {
    const c = d.ctx;
    const box = els.where;
    box.textContent = '';
    const left = el('div');
    const h = el('h3');
    const stick = c.mode === 'stick';
    h.appendChild(document.createTextNode(stick ? 'This stick (' + c.drive.letter + ':)' : 'Installer library on this PC'));
    if (stick) h.appendChild(el('span', 'drv-tag ' + (c.ventoy.detected ? 'drv-tag--ok' : 'drv-tag--ghost'), c.ventoy.detected ? 'Bootable' : 'Not bootable yet'));
    left.appendChild(h);
    const kv = el('dl', 'bd-kv');
    const row = (k, v) => { kv.appendChild(el('dt', null, k)); kv.appendChild(el('dd', null, v)); };
    if (stick) row('Stick', (c.drive.disk.model || 'USB stick') + ' · ' + gb(c.drive.disk.sizeGB));
    row('Folder', c.dir);
    row('Installers', d.items.length + (d.items.length === 1 ? ' installer · ' : ' installers · ') + gb(d.usedGB));
    left.appendChild(kv);
    let note = null;
    if (stick && !c.ventoy.detected) note = 'This stick can hold the installers but a PC cannot boot from it yet. Making sticks bootable from this tab is coming in a later version.';
    else if (!stick) note = 'TM Toolset is running from a PC, so installers are kept in this folder until they go on a stick.';
    if (c.dirError) note = "This folder can't be reached. " + (stick ? 'Check the stick is still plugged in, then press Check for updates.' : 'Plug the drive in and press Check for updates, or press Change folder to choose another.');
    if (note) left.appendChild(el('p', (c.dirError ? 'bd-g-bad' : 'muted') + ' bd-note', note));
    box.appendChild(left);

    const right = el('div');
    if (c.space) {
      const used = Math.max(0, c.space.sizeGB - c.space.freeGB);
      right.appendChild(el('div', 'muted', gb(c.space.freeGB) + ' free of ' + gb(c.space.sizeGB)));
      const bar = el('progress', 'bd-space');
      bar.max = Math.max(1, c.space.sizeGB);
      bar.value = used;
      bar.setAttribute('aria-label', 'Space used on this drive');
      right.appendChild(bar);
    }
    const acts = el('div', 'bk-actions');
    acts.appendChild(btn('Open the folder', 'btn--ghost btn--sm', async () => { const r = await window.bootdrive.openDir(); if (!r.ok) toast(r.error, true); }));
    if (!stick) {
      const ch = btn('Change folder…', 'btn--ghost btn--sm', async () => {
        const r = await window.bootdrive.chooseDir();
        if (!r.ok) return toast(r.error, true);
        if (r.data) { toast('Installers are now kept in ' + r.data + '.'); load(false); }
      });
      ch.dataset.bdLock = '1';
      acts.appendChild(ch);
    }
    right.appendChild(acts);
    box.appendChild(right);
  }

  // ----- one installer -----
  function renderItem(it) {
    const card = el('div', 'bd-iso bd-iso--' + (it.stripe || 'grey'));
    card.dataset.bdFile = it.file;
    const head = el('div', 'bd-iso__head');
    const main = el('div');
    main.appendChild(el('div', 'bd-iso__name', it.title));
    main.appendChild(el('p', 'bd-iso__meta muted', it.unchecked ? [it.file, it.meta].filter(Boolean).join(' · ') : it.meta));
    const tags = el('div', 'bd-iso__tags');
    (it.tags || []).forEach((t) => tags.appendChild(el('span', 'drv-tag drv-tag--' + t.kind, t.text)));
    main.appendChild(tags);
    head.appendChild(main);

    const acts = el('div', 'bd-iso__acts');
    if (it.unchecked) {
      const b = btn('Check this ISO', 'btn--action btn--sm', () => addIso(state.ctx.dir + '\\Windows\\' + it.file));
      b.dataset.bdLock = '1';
      acts.appendChild(b);
    }
    else {
      const again = btn('Check again', 'btn--ghost btn--sm', () => addIso(state.ctx.dir + '\\Windows\\' + it.file));
      again.title = 'Read this ISO again and re-check its checksum';
      again.dataset.bdLock = '1';
      acts.appendChild(again);
    }
    if (it.canGetNewer) acts.appendChild(btn('Get the newer one', 'btn--action btn--sm', () => { els.get.scrollIntoView({ behavior: 'smooth', block: 'center' }); }));
    const rm = btn('Remove', 'btn--ghost btn--sm', async () => {
      const ok = await window.tmConfirm('Remove ' + it.file + ' (' + gb(it.sizeGB) + ') from the boot folder?\n\nThe file is deleted. You can add it again later if you still have a copy.');
      if (!ok) return;
      const r = await window.bootdrive.remove(it.file);
      if (!r.ok) return toast(r.error, true);
      toast('Removed ' + it.file + '.');
      load(false);
    });
    rm.dataset.bdLock = '1';
    acts.appendChild(rm);
    head.appendChild(acts);
    card.appendChild(head);

    if (it.gotchas && it.gotchas.length) {
      const ul = el('ul', 'bd-gotchas');
      it.gotchas.forEach((g) => ul.appendChild(renderGotcha(it, g)));
      card.appendChild(ul);
    }
    return card;
  }

  function renderGotcha(it, g) {
    const li = el('li');
    li.appendChild(el('span', 'bd-gotchas__k', g.key));
    const text = el('span');
    if (g.mark) { text.appendChild(el('span', 'bd-g-' + g.mark.kind, g.mark.text)); text.appendChild(document.createTextNode(' ')); }
    rich(text, g.text);
    li.appendChild(text);
    const side = el('span', 'bd-gotchas__side');
    if (g.canBench) {
      side.appendChild(el('span', 'drv-tag ' + (g.bench.result === 'works' ? 'drv-tag--ok' : g.bench.result === 'fails' ? 'drv-tag--bad' : 'drv-tag--ghost'), g.bench.text));
      const rec = el('button', 'bd-link', g.bench.result ? 'Change' : 'Record result');
      rec.type = 'button';
      rec.addEventListener('click', () => benchForm(it, li, side));
      side.appendChild(rec);
    }
    li.appendChild(side);
    return li;
  }

  // Record what happened when OOBE\BYPASSNRO was tried on the bench.
  function benchForm(it, li, side) {
    const form = el('span', 'bd-bench');
    const lab = el('label', 'muted', 'Edition ');
    const sel = el('select', 'bd-bench__sel');
    ['Home', 'Pro'].forEach((e) => { const o = el('option', null, e); o.value = e; sel.appendChild(o); });
    lab.appendChild(sel);
    form.appendChild(lab);
    const save = async (result) => {
      const r = await window.bootdrive.bench(it.file, result, sel.value);
      if (!r.ok) return toast(r.error, true);
      toast(result === 'clear' ? 'Bench result cleared.' : 'Bench result saved.');
      load(false);
    };
    form.appendChild(btn('It worked', 'btn--ghost btn--sm', () => save('works')));
    form.appendChild(btn("It didn't work", 'btn--ghost btn--sm', () => save('fails')));
    form.appendChild(btn('Clear', 'btn--ghost btn--sm', () => save('clear')));
    form.appendChild(btn('Cancel', 'btn--ghost btn--sm', () => { li.replaceChild(side, form); const b = side.querySelector('button'); if (b) b.focus(); }));
    li.replaceChild(form, side);
    sel.focus();
  }

  // ----- get the latest Windows 11 -----
  async function renderGet(d) {
    const box = els.get;
    box.textContent = '';
    const L = d.latest;
    const text = el('div', 'bd-get__text');
    const title = L.known ? 'Windows 11, version ' + L.version : 'Windows 11';
    text.appendChild(el('h3', null, title));
    const p = el('p', 'muted');
    p.textContent = L.known
      ? "Microsoft's newest release. The latest update is build " + L.build + (L.latestDate ? ' (' + new Date(L.latestDate + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) + ')' : '') + '. Microsoft only gives out its ISO from its own download page, so that page opens in a window here and TM Toolset does the rest.'
      : "TM Toolset couldn't reach Microsoft to see what the newest release is. You can still try the download.";
    text.appendChild(p);
    const ol = el('ol', 'bd-get__steps');
    ['Press Get Windows 11. Microsoft\'s page opens in its own window.', 'Scroll to "Download Windows 11 Disk Image (ISO)". Choose Windows 11, then English International, then press 64-bit Download.', 'The window closes and the download shows here. When it finishes, TM Toolset checks it against Microsoft\'s checksum and files it for you.']
      .forEach((s) => ol.appendChild(el('li', null, s)));
    text.appendChild(ol);
    if (d.offline) text.appendChild(el('p', 'bd-g-warn bd-note', "Couldn't reach Microsoft just now, so the update information on this tab may be out of date."));
    else if (d.partial) text.appendChild(el('p', 'bd-g-warn bd-note', "Some of Microsoft's pages couldn't be read just now, so some update or checksum information may be missing."));
    box.appendChild(text);
    const acts = el('div', 'bd-get__acts');
    const get = btn('Get Windows 11…', 'btn--primary', getWindows);
    get.dataset.bdLock = '1';
    acts.appendChild(get);
    const pick = el('button', 'bd-link', 'or add an ISO I already have…');
    pick.type = 'button';
    pick.dataset.bdLock = '1';
    pick.addEventListener('click', pickIso);
    acts.appendChild(pick);
    const web = el('button', 'bd-link', "or open Microsoft's page in my browser");
    web.type = 'button';
    web.addEventListener('click', () => window.sys.openUrl(L.url));
    acts.appendChild(web);
    box.appendChild(acts);

    const found = el('div', 'bd-found');
    found.id = 'bdFound';
    box.appendChild(found);
    refreshDownloads();
  }

  async function refreshDownloads() {
    const found = document.getElementById('bdFound');
    if (!found) return;
    const r = await window.bootdrive.downloads();
    found.textContent = '';
    if (!r.ok || !r.data || !r.data.length) return;
    found.appendChild(el('div', 'bd-found__t', r.data.length === 1 ? 'Found in your Downloads folder' : 'Found in your Downloads folder (' + r.data.length + ')'));
    r.data.slice(0, 6).forEach((f) => {
      const row = el('div', 'bd-found__row');
      row.appendChild(el('span', null, f.name + ' · ' + gb(f.sizeGB)));
      const b = btn('Check and add', 'btn--action btn--sm', () => addIso(f.path));
      b.dataset.bdLock = '1';
      b.disabled = busy;
      row.appendChild(b);
      found.appendChild(row);
    });
  }

  // ----- other boot tools -----
  // The catalogue comes from main; each card opens the maker's own page in the browser.
  function renderTools(d) {
    const box = els.tools;
    const act = document.activeElement;
    const had = act && box.contains(act) ? act.closest('[data-bd-tool]') : null;
    const hadId = wantToolFocus || (had ? had.dataset.bdTool : null);
    wantToolFocus = null;
    box.textContent = '';
    const cat = d.catalogue || [];
    const lib = d.tools || [];
    const known = new Set(cat.map((c) => c.id));
    const inLib = cat.filter((c) => !c.windows && lib.some((t) => t.id === c.id)).length;
    els.toolsHead.textContent = 'Other boot tools' + (inLib || lib.length ? ' (' + lib.length + ' in your library)' : '');
    const groups = [];
    cat.forEach((c) => { if (!groups.includes(c.group)) groups.push(c.group); });
    const card = (c, files) => {
      const has = files.length > 0;
      const n = el('div', 'bd-tool' + (has && files.every((t) => t.checked) ? ' bd-tool--ok' : ''));
      n.dataset.bdTool = c ? c.id : 'file:' + files[0].file;
      const h = el('div', 'bd-tool__head');
      h.appendChild(el('span', 'bd-tool__name', c ? c.name : files[0].name));
      if (has) h.appendChild(files.every((t) => t.checked) ? el('span', 'drv-tag drv-tag--ok', 'In your library') : el('span', 'drv-tag drv-tag--fix', 'Changed since it was added'));
      n.appendChild(h);
      if (c) {
        const p = el('p', 'muted', c.blurb);
        if (c.danger) { p.appendChild(document.createTextNode(' ')); p.appendChild(el('span', 'bd-g-warn', c.danger)); }
        n.appendChild(p);
      }
      files.forEach((t) => n.appendChild(el('p', null, t.file + ' · ' + (t.size >= 1073741824 ? gb(t.sizeGB) : Math.max(1, Math.round(t.size / 1048576)) + ' MB') + ' · added ' + new Date(t.added).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))));
      if (has && !files.every((t) => t.checked)) n.appendChild(el('p', 'bd-g-warn', 'This file has changed since it was added, so a copy on a stick cannot be checked against it. Remove it and add it again.'));
      if (c && c.how && !has) n.appendChild(el('p', 'muted', c.how));
      const acts = el('div', 'bd-tool__acts');
      if (c) acts.appendChild(btn('Open download page', has ? 'btn--ghost btn--sm' : 'btn--action btn--sm', () => window.sys.openUrl(c.url)));
      files.forEach((t) => {
        const rm = btn(files.length > 1 ? 'Remove ' + t.file : 'Remove', 'btn--ghost btn--sm', async () => {
          const ok = await window.tmConfirm('Remove ' + t.file + ' from the tools library?\n\nThe file is deleted. Sticks you have already made keep their copy.');
          if (!ok) return;
          const r = await window.bootdrive.toolRemove(t.file);
          if (!r.ok) return toast(r.error, true);
          toast('Removed ' + t.file + '.');
          wantToolFocus = c ? n.dataset.bdTool : 'add';
          load(false);
        });
        rm.dataset.bdLock = '1';
        acts.appendChild(rm);
      });
      n.appendChild(acts);
      return n;
    };
    groups.forEach((g) => {
      box.appendChild(el('div', 'bd-cat', g));
      const grid = el('div', 'bd-tools');
      cat.filter((c) => c.group === g).forEach((c) => grid.appendChild(card(c, c.windows ? [] : lib.filter((t) => t.id === c.id))));
      box.appendChild(grid);
    });
    const other = lib.filter((t) => !t.id || !known.has(t.id));
    if (other.length) {
      box.appendChild(el('div', 'bd-cat', 'Your other ISOs'));
      const grid = el('div', 'bd-tools');
      other.forEach((t) => grid.appendChild(card(null, [t])));
      box.appendChild(grid);
    }
    toolFocusAfter = null;
    if (hadId) {
      const c = [...box.querySelectorAll('[data-bd-tool]')].find((x) => x.dataset.bdTool === hadId);
      const b = c && c.querySelector('button:not(:disabled)');
      if (b) b.focus(); else toolFocusAfter = 'Add any other ISO…';   // that card has gone: the add button instead
    }
    refreshToolDownloads();
  }

  async function refreshToolDownloads() {
    const box = els.toolFound;
    let r;
    try { r = await window.bootdrive.toolDownloads(); } catch (e) { r = { ok: false }; }
    const act = document.activeElement;
    const hadLabel = toolFocusAfter || (act && box.contains(act) ? act.textContent : null);
    toolFocusAfter = null;
    box.textContent = '';
    const found = r && r.ok ? r.data : [];
    box.appendChild(el('strong', null, found.length ? 'Found in your Downloads folder' : 'Add a boot tool'));
    found.forEach((f) => {
      const row = el('div', 'bd-toolfound__row');
      row.appendChild(el('span', 'muted', f.name + ' · ' + f.sizeMB + ' MB'));
      const b = btn('Add to library as ' + f.tool, 'btn--action btn--sm', () => addTool(f.path));
      b.dataset.bdLock = '1';
      b.disabled = busy;
      row.appendChild(b);
      box.appendChild(row);
    });
    const row = el('div', 'bd-toolfound__row');
    row.appendChild(el('span', 'muted', found.length ? 'Or choose an ISO from somewhere else.' : 'When you have downloaded a tool it shows here. You can also add any other bootable ISO.'));
    const pick = btn('Add any other ISO…', 'btn--ghost btn--sm', async () => {
      if (busy) return;
      const p = await window.bootdrive.toolPick();
      if (!p.ok) return toast(p.error, true);
      if (p.data) addTool(p.data);
    });
    pick.dataset.bdLock = '1';
    pick.disabled = busy;
    row.appendChild(pick);
    box.appendChild(row);
    if (hadLabel) {
      const all = [...box.querySelectorAll('button')];
      const b = all.find((x) => x.textContent === hadLabel) || all[all.length - 1];
      if (b) b.focus();
    }
  }

  async function addTool(p) {
    if (busy) return;
    const r = await runJob('Adding a boot tool', 'Getting ready…', () => window.bootdrive.toolAdd(p));
    if (!r.ok) { toast(r.error, true); toolFocusAfter = 'Add any other ISO…'; }
    else { toast('Added ' + r.data.name + ' to the tools library.'); wantToolFocus = r.data.id || 'file:' + r.data.file; }
    load(false);
  }

  // ----- actions -----
  async function pickIso() {
    if (busy) return;
    const r = await window.bootdrive.pick();
    if (!r.ok) return toast(r.error, true);
    if (r.data) addIso(r.data);
  }

  // Run one job (add, check or download) with the progress strip showing.
  async function runJob(label, firstText, start) {
    cancelling = false;
    els.jobCancel.disabled = false;
    setBusy(true);
    els.jobTxt.textContent = firstText;
    els.jobBar.removeAttribute('value');
    els.job.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (window.TMActivity) window.TMActivity.start('bootdrive:job', label, 'bootdrive');
    let r;
    try { r = await start(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (window.TMActivity) window.TMActivity.end('bootdrive:job');
    setBusy(false);
    return r;
  }

  async function addIso(path) {
    if (busy) return;
    const r = await runJob('Checking a Windows installer', 'Reading the Windows version…', () => window.bootdrive.add(path));
    if (!r.ok) toast(r.error, true); else toast((r.data.inPlace ? 'Checked ' : 'Added ') + r.data.file + '.');
    wantFocus = r.ok ? r.data.file : String(path).split('\\').pop();
    load(false);
  }

  // Microsoft's download page opens in its own window; the download comes back here.
  async function getWindows() {
    if (busy) return;
    const r = await runJob('Getting Windows 11 from Microsoft', "Opening Microsoft's download page…", () => window.bootdrive.getWindows());
    if (!r.ok) toast(r.error, true);
    else if (r.data) { toast('Added ' + r.data.file + '.'); wantFocus = r.data.file; }
    load(false);
  }

  window.bootdrive.onProgress((p) => {
    if (!p || p.phase === 'done' || cancelling) return;
    if (p.text) els.jobTxt.textContent = p.text;
    if (typeof p.pct === 'number' && p.pct >= 0) els.jobBar.value = p.pct; else els.jobBar.removeAttribute('value');
  });

  async function load(fresh) {
    if (loading) { pending = pending || !!fresh; return; }
    loading = true;
    if (!loaded) els.status.hidden = false;
    els.error.hidden = true;
    if (fresh) els.refresh.textContent = 'Checking…';
    let r;
    try { r = await window.bootdrive.list(fresh); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    loading = false;
    if (pending !== null) { const f = pending; pending = null; return load(f || fresh); }
    els.status.hidden = true;
    els.refresh.textContent = 'Check for updates';
    if (!r.ok) {
      els.error.textContent = "The boot drive couldn't be read. " + (r.error || '') + ' Press Check for updates to try again.';
      els.error.hidden = false;
      return;
    }
    loaded = true;
    state = r.data;
    const d = r.data;
    els.body.hidden = false;
    els.lead.textContent = d.ctx.mode === 'stick'
      ? 'Your USB sticks, and the Windows installers on this stick: how current they are and what to watch for with each.'
      : 'Your USB sticks, and the Windows installers kept on this PC: how current they are and what to watch for with each.';
    renderWhere(d);
    els.listHead.textContent = 'Windows installers' + (d.items.length ? ' (' + d.items.length + ')' : '');
    // Remember which installer had the keyboard focus so it can be given back.
    const act = document.activeElement;
    const hadCard = act && act.closest ? act.closest('[data-bd-file]') : null;
    const focusFile = wantFocus || (hadCard ? hadCard.dataset.bdFile : null);
    const focusLost = !!wantFocus || !!hadCard || (act && els.get.contains(act));
    wantFocus = null;
    els.list.textContent = '';
    if (!d.items.length) els.list.appendChild(el('p', 'muted bd-empty', 'No Windows installers yet. Get the latest one below, or press Add a Windows ISO to file one you already have.'));
    d.items.forEach((it) => els.list.appendChild(renderItem(it)));
    renderGet(d);
    renderTools(d);
    renderCheck();
    loadSticks();
    // The Storage drivers section (bootdrive-drivers-ui.js) draws itself from d.drivers.
    document.dispatchEvent(new CustomEvent('tm-bootdrive-list', { detail: d }));
    setBusy(busy || d.busy);
    if (focusLost) {
      const card = focusFile ? [...els.list.querySelectorAll('[data-bd-file]')].find((c) => c.dataset.bdFile === focusFile) : null;
      const target = (card && card.querySelector('button:not(:disabled)')) || els.add;
      if (target && !target.disabled) target.focus();
    }
    // Only say how the check went when one was asked for, so the result of an add or
    // remove isn't replaced on screen. The offline note also stays on the page.
    if (fresh) toast(d.offline ? "Couldn't reach Microsoft. Check the internet connection and try again." : d.partial ? "Checked, but some of Microsoft's pages couldn't be read." : 'Checked against Microsoft just now.', d.offline);
  }

  // For the Storage drivers section: the same job strip, busy state and toast.
  window.tmBootdrive = { runJob, reload: () => load(false), reloadSticks: () => loadSticks(), isBusy: () => busy, toast };

  els.refresh.addEventListener('click', () => load(true));
  els.add.addEventListener('click', pickIso);
  els.jobCancel.addEventListener('click', async () => {
    cancelling = true;
    els.jobCancel.disabled = true;
    els.jobTxt.textContent = 'Cancelling…';
    els.jobBar.removeAttribute('value');
    await window.bootdrive.cancel();
  });

  // Load the first time the tab is opened; look for finished downloads whenever the
  // window comes back to the front while the tab is showing.
  const open = () => { if (!panel.hidden && !loaded) load(false); };
  new MutationObserver(open).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  open();
  window.addEventListener('focus', () => { if (!panel.hidden && loaded && !busy) { refreshDownloads(); refreshToolDownloads(); if (!els.home.hidden) loadSticks(); } });
  // Coming back from the Make a bootable stick screen: the sticks may have changed.
  document.addEventListener('tm-bootdrive-home', () => { if (loaded) loadSticks(); });
});
