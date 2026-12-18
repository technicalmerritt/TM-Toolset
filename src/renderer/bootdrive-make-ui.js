// Boot drive tab: the "Make a bootable stick" screen.
// Lists the USB sticks plugged in, lets the technician choose one and what goes on it,
// and asks main to make it. Erasing needs the phrase shown on screen to be typed.
// All text is set with textContent; nothing from a drive is inserted as HTML.
'use strict';

window.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('panel-bootdrive');
  if (!panel || !window.bootdrive) return;
  const $ = (id) => document.getElementById(id);
  const els = {
    home: $('bdHome'), view: $('bdMakeView'), open: $('bdMake'), back: $('bmBack'), rescan: $('bmRescan'), lead: $('bmLead'),
    status: $('bmStatus'), error: $('bmError'), body: $('bmBody'), sticks: $('bmSticks'), items: $('bmItems'), total: $('bmTotal'),
    local: $('bmLocal'), skip: $('bmSkip'), brand: $('bmBrand'), warn: $('bmWarn'), confirm: $('bmConfirm'), typeLabel: $('bmTypeLabel'), type: $('bmType'),
    go: $('bmGo'), note: $('bmNote'), prog: $('bmProg'), progTxt: $('bmProgTxt'), progBar: $('bmProgBar'), cancel: $('bmCancel'), done: $('bmDone'),
  };

  let data = null;        // { sticks, ventoy, app, elevated, busy }
  let items = [];         // the installers in the library
  let selKey = null;      // the chosen stick
  let lastSeen = null;    // what that stick looked like when it was chosen or last listed
  let picked = null;      // Set of chosen installer file names (null = not chosen yet)
  let tools = [];         // the boot tools in the library
  let pickedTools = null; // Set of chosen tool file names (null = not chosen yet)
  let wantApp = null;
  let wantKeys = true;    // your saved keys and settings: on by default, a tick to leave them off
  let busy = false;
  let loading = false;
  let again = false;      // a reload was asked for while one was running
  let wantKey = null;     // a stick chosen on the home page, to select once the list is in
  let drv = null;         // the storage drivers in the library (bootdrive:list data.drivers)
  let wantDrivers = null; // Storage drivers: ticked by default when they are ready
  let wantAuto = null;    // Load them automatically: null = not touched, so it follows the stick
  let rsc = null;         // the TM Rescue build main would put on (bootdrive:list data.rescue)
  let wantRescue = null;  // TM Rescue: ticked by default when there is a build

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const gb = (bytes) => (Math.round((bytes / 1073741824) * 10) / 10) + ' GB';
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const sel = () => (data && data.sticks.find((s) => s.key === selKey && s.offered)) || null;
  const stickName = (s) => s.model + (s.letters.length ? ' (' + s.letters.map((l) => l + ':').join(', ') + ')' : ' (Disk ' + s.number + ', no drive letter)');
  const lost = (s) => (!s.known ? 'Anything on it will be lost. ' : s.items ? 'All ' + plural(s.items, 'item', 'items') + ' on it will be lost. ' : '');
  function toast(msg, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.className = 'toast'; }, isError ? 8000 : 4200);
  }

  function renderSticks() {
    els.sticks.textContent = '';
    if (!data.sticks.length) {
      els.sticks.appendChild(el('p', 'muted bd-empty', 'No USB stick found. Plug one in (8 GB or more), then press Look again.'));
      return;
    }
    data.sticks.forEach((s) => {
      const row = el('label', s.offered ? (s.key === selKey ? 'is-on' : '') : 'is-off');
      const r = el('input');
      r.type = 'radio'; r.name = 'bmStick'; r.disabled = !s.offered || busy; r.checked = s.offered && s.key === selKey;
      r.addEventListener('change', () => { selKey = s.key; lastSeen = s.seen; els.type.value = ''; els.done.hidden = true; render(); const again = els.sticks.querySelector('input:checked'); if (again) again.focus(); });
      const mid = el('span');
      mid.appendChild(el('strong', null, stickName(s)));
      mid.appendChild(document.createTextNode(' · ' + gb(s.sizeBytes) + ' · USB'));
      let small; let tag; let tagCls;
      if (!s.offered) { small = s.why; tag = 'Not offered'; tagCls = 'drv-tag drv-tag--ghost'; }
      else if (s.action === 'erase') {
        small = !s.known ? "TM Toolset can't see what is on this stick (it may be locked, or not in a Windows format). Everything on it will be erased."
          : s.items ? 'Has ' + plural(s.items, 'item', 'items') + ' on it now (' + gb(s.usedBytes) + '). Everything on it will be erased.' : 'Nothing on it now. It will be erased and set up from scratch.';
        tag = 'Will be wiped'; tagCls = 'drv-tag drv-tag--fix';
      } else {
        const newer = s.ventoyVersion && s.ventoyVersion !== data.ventoy.version;
        small = s.ours
          ? 'Already a TM boot stick' + (s.ventoyVersion ? ' (Ventoy ' + s.ventoyVersion + ')' : '') + '. ' + (newer ? 'Its boot loader is brought up to Ventoy ' + data.ventoy.version + ' if that is newer. ' : '') + 'Nothing on it is erased.'
          : 'Already a Ventoy stick, not made by TM Toolset. Installers are added in the TM-Boot folder; nothing is erased and its own boot settings are left alone, so the two switches in step 2 do not apply.';
        tag = 'Add to it, keep files'; tagCls = 'drv-tag drv-tag--ok';
      }
      mid.appendChild(el('small', null, small));
      row.appendChild(r); row.appendChild(mid); row.appendChild(el('span', tagCls, tag));
      els.sticks.appendChild(row);
    });
  }

  function checkRow(checked, disabled, title, small, right, onChange) {
    const row = el('label', disabled ? 'is-off' : (checked ? 'is-on' : ''));
    const c = el('input');
    c.type = 'checkbox'; c.checked = checked && !disabled; c.disabled = disabled || busy;
    c.addEventListener('change', () => { onChange(c.checked); renderTotals(); row.className = c.checked ? 'is-on' : ''; });
    const mid = el('span');
    mid.appendChild(el('strong', null, title));
    if (small) mid.appendChild(el('small', null, small));
    row.appendChild(c); row.appendChild(mid); row.appendChild(el('span', 'muted', right || ''));
    return row;
  }

  // ----- storage drivers (two rows at the end of the list) -----
  const drvReady = () => !!(drv && drv.state === 'ready' && drv.bytes > 0);
  const driversOn = () => drvReady() && !!wantDrivers;
  const mbText = (n) => Math.max(1, Math.round((Number(n) || 0) / 1048576)) + ' MB';
  // Why automatic loading can't be ticked for the chosen stick, or ''.
  function autoWhy() {
    const s = sel();
    if (!drvReady()) return 'Needs the storage drivers.';
    if (!(drv.injectBytes > 0)) return 'There is no Intel VMD or AMD RAID driver among them to load automatically.';
    if (s && s.action === 'update' && !s.ours) return 'Only on sticks TM Toolset made.';
    return '';
  }
  // Untouched, it follows the stick: an existing TM boot stick keeps what it has.
  function autoWanted() {
    if (wantAuto !== null) return wantAuto;
    const s = sel();
    if (s && s.action === 'update' && s.ours && s.drivers && s.drivers.state !== 'none') return !!s.drivers.autoLoad;
    return true;
  }
  const autoOn = () => driversOn() && !autoWhy() && autoWanted();

  function driversRow() {
    const ready = drvReady();
    const small = ready ? null : (drv && drv.state === 'damaged' ? 'They need fetching again. Press Get the storage drivers on the Boot drive page first.' : 'Not fetched yet. Press Get the storage drivers on the Boot drive page first.');
    const row = checkRow(driversOn(), !ready, 'Storage drivers' + (ready ? ' (' + mbText(drv.bytes) + ')' : ''), small, '', (on) => {
      wantDrivers = on;
      const old = els.items.querySelector('[data-bm-auto]');
      if (old) old.replaceWith(autoRow());
    });
    row.dataset.bmDrivers = '1';
    if (ready) {
      const sm = el('small');
      sm.appendChild(document.createTextNode('Into '));
      sm.appendChild(el('code', null, 'TM-Tools\\Drivers\\Storage'));
      sm.appendChild(document.createTextNode(', with a read-me that says how to load them.'));
      row.querySelector('span').appendChild(sm);
    }
    return row;
  }

  function autoRow() {
    const why = driversOn() ? autoWhy() : 'Needs the storage drivers ticked.';
    const row = checkRow(autoOn(), !!why, 'Load them automatically when Windows Setup starts', null, '', (on) => { wantAuto = on; });
    row.dataset.bmAuto = '1';
    const strong = row.querySelector('strong');
    strong.appendChild(document.createTextNode(' '));
    strong.appendChild(el('span', 'drv-tag drv-tag--fix', 'Bench test first'));
    row.querySelector('span').appendChild(el('small', null, why && why !== 'Needs the storage drivers ticked.' ? why : 'Ventoy asks each time whether to use them, so you can always start Setup without them.'));
    return row;
  }

  function renderItems() {
    els.items.textContent = '';
    const a = data.app || {};
    els.items.appendChild(checkRow(!!wantApp, !a.available, 'TM Toolset' + (a.version ? ' ' + a.version : ''),
      a.available ? 'So the stick runs the toolkit as well as booting.' : 'Not available. ' + (a.why || ''),
      a.available ? gb(a.bytes) : '', (on) => { wantApp = on; }));
    els.items.appendChild(checkRow(wantKeys, false, 'Your saved keys and settings',
      "Your API keys and settings from this PC, so you don't type them in again. Replaces the copy already on the stick each time it is ticked. Only tick this for a stick you keep yourself.", '', (on) => { wantKeys = on; }));
    if (!items.length) els.items.appendChild(el('p', 'muted bd-empty', 'There are no Windows installers in the library yet. Press Back to installers and add one first, or make the stick now and add them later.'));
    items.forEach((it) => {
      els.items.appendChild(checkRow(picked.has(it.file), false, it.title, it.meta, it.sizeGB != null ? it.sizeGB + ' GB' : '', (on) => { if (on) picked.add(it.file); else picked.delete(it.file); }));
    });
    tools.forEach((t) => {
      const size = t.size >= 1073741824 ? t.sizeGB + ' GB' : Math.max(1, Math.round(t.size / 1048576)) + ' MB';
      els.items.appendChild(checkRow(pickedTools.has(t.file), false, t.name + (t.version ? ' ' + t.version : ''), 'Boot tool · ' + t.file, size, (on) => { if (on) pickedTools.add(t.file); else pickedTools.delete(t.file); }));
    });
    if (rsc) els.items.appendChild(rescueRow());
    if (drv) { els.items.appendChild(driversRow()); els.items.appendChild(autoRow()); }
  }

  // TM Rescue: main picks the build (the newest that passed on a real PC, 2023 first).
  const rescueOn = () => !!rsc && !!wantRescue;
  function rescueRow() {
    const tested = rsc.tested === 'bench' ? 'passed on a real PC' : 'not tested on a real PC yet';
    return checkRow(rescueOn(), false, 'TM Rescue', rsc.name + ' (' + rsc.variant + '), ' + tested + '. It goes in TM-Boot\\Rescue and is first in the boot menu.',
      rsc.size >= 1073741824 ? Math.round((rsc.size / 1073741824) * 10) / 10 + ' GB' : Math.max(1, Math.round(rsc.size / 1048576)) + ' MB', (on) => { wantRescue = on; });
  }

  function chosenBytes() {
    let n = 0;
    items.forEach((it) => { if (picked.has(it.file)) n += (it.sizeGB || 0) * 1073741824; });
    tools.forEach((t) => { if (pickedTools.has(t.file)) n += t.size || 0; });
    if (wantApp && data.app && data.app.available) n += data.app.bytes || 0;
    if (driversOn()) n += drv.bytes || 0;
    if (rescueOn()) n += rsc.size || 0;
    if (autoOn()) n += drv.injectBytes || 0;
    return n;
  }

  function renderTotals() {
    const s = sel();
    const bytes = chosenBytes();
    els.total.textContent = '';
    els.total.appendChild(el('strong', null, gb(bytes)));
    // Copying, then reading it back to check it: about 12 MB a second all told on a USB 3 stick.
    const mins = Math.max(1, Math.round(bytes / (12 * 1048576) / 60));
    let rest = ' to copy' + (bytes > 200 * 1048576 ? ' and check · roughly ' + plural(mins, 'minute', 'minutes') + ' on a USB 3 stick' : '');
    let over = false;
    if (s) {
      const room = s.action === 'erase' ? s.sizeBytes - 300 * 1048576 : (s.freeBytes != null ? s.freeBytes : s.sizeBytes);
      over = bytes > room && s.action === 'erase';
      const tight = bytes > room && s.action !== 'erase';
      rest += over ? ' · more than this stick can hold: untick something'
        : s.action === 'erase' ? ' · about ' + gb(Math.max(0, room - bytes)) + ' left free on the stick'
          : ' · ' + gb(room) + ' free on the stick now' + (tight ? ': this will only fit if some of it is already on the stick' : '');
    }
    els.total.appendChild(el('span', over ? 'bd-g-bad' : 'muted', rest));
    renderConfirm(over);
  }

  function renderConfirm(over) {
    const s = sel();
    els.warn.textContent = '';
    els.note.textContent = '';
    if (!s) {
      els.warn.className = 'bd-note';
      els.warn.appendChild(el('p', 'muted', data.sticks.some((x) => x.offered) ? 'Choose a stick in step 1.' : 'No stick to use yet.'));
      els.confirm.hidden = true;
      return;
    }
    els.confirm.hidden = false;
    const erase = s.action === 'erase';
    els.warn.className = erase ? 'cap-warn' : 'bd-note';
    if (erase) {
      els.warn.appendChild(el('strong', null, 'This erases ' + stickName(s) + ', ' + gb(s.sizeBytes) + '.'));
      els.warn.appendChild(el('p', null, lost(s) + "Check it's the right stick before you carry on. It cannot be undone."));
    } else {
      els.warn.appendChild(el('p', null, 'Nothing on ' + stickName(s) + ' is erased. Installers and tools already on it are left alone; the ones ticked above are added.'));
    }
    els.typeLabel.hidden = !erase;
    els.type.hidden = !erase;
    els.typeLabel.textContent = '';
    if (erase) {
      els.typeLabel.appendChild(document.createTextNode('Type '));
      els.typeLabel.appendChild(el('code', null, s.phrase));
      els.typeLabel.appendChild(document.createTextNode(' to confirm'));
    }
    els.go.textContent = erase ? 'Erase and make the stick' : 'Update the stick';
    els.go.className = erase ? 'btn bd-danger' : 'btn btn--primary';
    const typed = els.type.value.trim().replace(/\s+/g, ' ').toUpperCase();
    let why = '';
    if (!data.elevated) why = 'TM Toolset is not running as administrator, which making a stick needs. Close it and start it again as administrator.';
    else if (data.busy && !busy) why = 'Something else is still running on this tab. Wait for it to finish, then press Look again.';
    else if (over) why = '';
    els.go.disabled = busy || !!why || over || (erase && typed !== s.phrase);
    els.type.disabled = busy;
    const v = data.ventoy;
    els.note.textContent = why || ('The stick is made bootable with Ventoy ' + v.version + ', a free boot loader.' + (v.cached ? '' : ' It is downloaded from its GitHub page (17 MB) the first time and checked before use.'));
    els.note.className = why ? 'bd-g-bad bd-step__note' : 'muted bd-step__note';
  }

  function render() {
    renderSticks();
    renderItems();
    renderTotals();
    els.local.disabled = busy; els.skip.disabled = busy; if (els.brand) els.brand.disabled = busy;
    els.rescan.disabled = busy; els.back.disabled = busy;
  }

  async function load() {
    if (busy) return;
    if (loading) { again = true; return; }
    loading = true;
    if (!data) els.status.hidden = false;
    els.error.hidden = true;
    els.rescan.textContent = 'Looking…';
    let rs; let rl;
    try { [rs, rl] = await Promise.all([window.bootdrive.sticks(), window.bootdrive.list(false)]); }
    catch (e) { rs = { ok: false, error: String((e && e.message) || e) }; }
    loading = false;
    if (again) { again = false; return load(); }
    els.status.hidden = true;
    els.rescan.textContent = 'Look again';
    if (!rs.ok) {
      els.error.textContent = "The USB sticks couldn't be listed. " + (rs.error || '') + ' Press Look again to retry.';
      els.error.hidden = false;
      els.body.hidden = !data;
      return;
    }
    data = rs.data;
    const libOk = !!(rl && rl.ok && !rl.data.ctx.dirError);
    if (libOk) {
      items = rl.data.items;
      const names = new Set(items.map((i) => i.file));
      if (picked === null) picked = new Set(items.filter((i) => i.stripe !== 'red').map((i) => i.file));
      else [...picked].forEach((f) => { if (!names.has(f)) picked.delete(f); });
      tools = Array.isArray(rl.data.tools) ? rl.data.tools : [];
      drv = rl.data.drivers || null;
      rsc = rl.data.rescue && typeof rl.data.rescue.name === 'string' ? rl.data.rescue : null;
      if (wantRescue === null) wantRescue = !!rsc;
      if (wantDrivers === null) wantDrivers = drvReady();
      const tnames = new Set(tools.map((t) => t.file));
      if (pickedTools === null) pickedTools = new Set(tools.map((t) => t.file));
      else [...pickedTools].forEach((f) => { if (!tnames.has(f)) pickedTools.delete(f); });
    } else {
      if (picked === null) picked = new Set();
      if (pickedTools === null) pickedTools = new Set();
      els.error.textContent = "The installer library couldn't be read" + (rl && rl.ok ? ' (' + rl.data.ctx.dir + ')' : '') + ', so installers can’t be chosen just now. Press Look again to retry.';
      els.error.hidden = false;
    }
    if (wantApp === null) wantApp = !!(data.app && data.app.available);
    const offered = data.sticks.filter((s) => s.offered);
    if (wantKey) { if (offered.some((s) => s.key === wantKey)) { selKey = wantKey; lastSeen = null; } wantKey = null; }
    if (!offered.some((s) => s.key === selKey)) { selKey = offered.length === 1 ? offered[0].key : null; els.type.value = ''; }
    // Anything typed is thrown away when the chosen stick no longer looks the same.
    const cur = offered.find((s) => s.key === selKey) || null;
    if ((cur ? cur.seen : null) !== lastSeen) els.type.value = '';
    lastSeen = cur ? cur.seen : null;
    if (libOk) {
      const c = rl.data.ctx;
      els.lead.textContent = (c.mode === 'stick' ? 'TM Toolset is running from a stick. Its installers' : 'TM Toolset is running from this PC. Your Windows installers') + ' are kept in ' + c.dir + ' (' + plural(items.length, 'installer', 'installers') + ', ' + rl.data.usedGB + ' GB), so every stick you make is the same.';
    }
    els.body.hidden = false;
    render();
  }

  function setBusy(on) {
    busy = on;
    els.prog.hidden = !on;
    els.cancel.disabled = false;
    if (data) render();
  }

  function showDone(d) {
    els.done.textContent = '';
    els.done.className = 'bd-done';
    els.done.appendChild(el('strong', null, 'The stick (' + d.letter + ':) is ready.'));
    const bits = [];
    bits.push(d.mode === 'erase' ? 'It was erased and made bootable with Ventoy ' + d.ventoy + '.' : d.upgraded ? 'Its boot loader was updated to Ventoy ' + d.ventoy + '.' : 'Its boot loader was left as it is.');
    bits.push(plural(d.copied, 'file was', 'files were') + ' copied and checked' + (d.skipped ? ', ' + d.skipped + ' already there' : '') + '; ' + plural(d.onStick, 'Windows installer', 'Windows installers') + (d.toolsOnStick ? ' and ' + plural(d.toolsOnStick, 'boot tool', 'boot tools') : '') + ' on it now.');
    if (d.app) bits.push('TM Toolset was copied to the TM-Toolset folder.');
    if (d.rescue) bits.push('TM Rescue is in TM-Boot\\Rescue' + (d.rescue.first ? ' and starts first in the boot menu.' : '.') + (d.rescue.removed ? ' The older TM Rescue on the stick was taken off.' : ''));
    if (d.drivers && d.drivers.failed) {
      bits.push('The storage drivers were not copied: ' + String(d.drivers.error || 'something went wrong. Try again.'));
    } else if (d.drivers) {
      bits.push((d.drivers.upToDate ? 'The storage drivers in TM-Tools\\Drivers\\Storage were already up to date.' : 'The storage drivers were copied to TM-Tools\\Drivers\\Storage.') + (d.drivers.keptOld ? ' ' + plural(d.drivers.keptOld, 'older driver folder was', 'older driver folders were') + ' kept.' : ''));
      if (d.drivers.autoLoad) bits.push("Windows Setup can load the Intel VMD and AMD RAID drivers automatically: after choosing the installer, pick the TM-storage-drivers line in Ventoy's question.");
      const code = d.drivers.autoLoadCode ? ' (' + d.drivers.autoLoadCode + ')' : '';
      if (d.drivers.autoLoadFailed === 'off') bits.push("Automatic loading couldn't be switched off" + code + '. Choose the stick again to try again.');
      else if (d.drivers.autoLoadFailed) bits.push("Automatic loading couldn't be set up" + code + ", so Windows Setup won't offer the drivers by itself. They are still in TM-Tools\\Drivers\\Storage for Load driver. Choose the stick again to try again.");
    }
    if (d.keys) bits.push('Your saved keys and settings were copied across, so you won\'t need to type them in on this stick. This stick now holds your API keys. Keep it with you.');
    if (!d.menu) bits.push('Its own boot menu settings were left alone.');
    els.done.appendChild(el('p', null, bits.join(' ')));
    const ul = el('ul');
    ul.appendChild(el('li', null, 'To use it: plug it into the PC, switch on and press the boot menu key (often F12, F9 or Esc), then choose the USB stick.'));
    const li = el('li', null, "The first time on each PC with Secure Boot on, a blue screen asks you to enrol Ventoy's key. It is done once per PC. ");
    const a = el('button', 'bd-link', "Ventoy's steps for that");
    a.type = 'button';
    a.addEventListener('click', () => window.sys.openUrl('https://www.ventoy.net/en/doc_secure.html'));
    li.appendChild(a);
    ul.appendChild(li);
    ul.appendChild(el('li', null, 'Use Safely Remove before unplugging it.'));
    els.done.appendChild(ul);
    els.done.hidden = false;
  }

  async function go() {
    const s = sel();
    if (!s || busy) return;
    els.done.hidden = true;
    els.progTxt.textContent = 'Getting ready…';
    els.progBar.removeAttribute('value');
    setBusy(true);
    els.prog.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (window.TMActivity) window.TMActivity.start('bootdrive:make', 'Making a boot stick', 'bootdrive');
    let r;
    try {
      r = await window.bootdrive.make({ key: s.key, seen: s.seen, confirm: els.type.value, files: items.filter((i) => picked.has(i.file)).map((i) => i.file), tools: tools.filter((t) => pickedTools.has(t.file)).map((t) => t.file), app: !!wantApp, keys: !!wantKeys, drivers: driversOn(), autoLoad: autoOn(), rescue: rescueOn(), localAccount: els.local.checked, skipChecks: els.skip.checked, brandMenu: els.brand ? els.brand.checked : true });
    } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (window.TMActivity) window.TMActivity.end('bootdrive:make');
    els.type.value = '';
    setBusy(false);
    if (r.ok) { showDone(r.data); toast('The boot stick is ready.'); }
    else {
      toast(r.error, !r.cancelled);
      els.done.textContent = '';
      els.done.className = 'bd-done bd-done--bad';
      els.done.appendChild(el('strong', null, r.cancelled ? 'Stopped' : "The stick wasn't finished"));
      els.done.appendChild(el('p', null, r.error || 'Something went wrong.'));
      els.done.hidden = false;
    }
    await load();
    if (r.ok) { els.done.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }

  window.bootdrive.onProgress((p) => {
    if (!busy || !p || p.phase !== 'make') return;
    if (p.text) els.progTxt.textContent = p.text;
    if (typeof p.pct === 'number' && p.pct >= 0) els.progBar.value = p.pct; else els.progBar.removeAttribute('value');
    els.cancel.disabled = !!p.noCancel;
  });

  function show(on) {
    els.view.hidden = !on;
    els.home.hidden = on;
    els.type.value = '';
    els.done.hidden = true;
    if (!on) wantKey = null;
    // Ticks start again each time, so an installer or tool added since is ticked too.
    if (on) { picked = null; pickedTools = null; wantDrivers = null; wantAuto = null; wantRescue = null; }
    if (on) { data = null; selKey = null; els.body.hidden = true; load(); els.back.focus(); } else { els.open.focus(); document.dispatchEvent(new CustomEvent('tm-bootdrive-home')); }
  }

  els.open.addEventListener('click', () => { wantKey = null; show(true); });
  // "Make this stick bootable" or "Update boot loader" on a stick's card on the home page.
  document.addEventListener('tm-bootdrive-make', (e) => { if (busy || !els.view.hidden) return; wantKey = e && e.detail && typeof e.detail.key === 'string' ? e.detail.key : null; show(true); });
  els.back.addEventListener('click', () => { if (!busy) show(false); });
  els.rescan.addEventListener('click', () => load());
  els.type.addEventListener('input', () => renderTotals());
  els.type.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !els.go.disabled) go(); });
  els.go.addEventListener('click', go);
  // A stick plugged in, swapped or changed while the window was in the background.
  window.addEventListener('focus', () => { if (!panel.hidden && !els.view.hidden && data && !busy) load(); });
  els.cancel.addEventListener('click', async () => {
    els.cancel.disabled = true;
    els.progTxt.textContent = 'Stopping…';
    await window.bootdrive.cancel();
  });
});
