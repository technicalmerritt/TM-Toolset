'use strict';

// Boot drive tab: the Windows installers (ISOs) kept on the stick, or in a library
// folder when TM Toolset runs from a PC. Everything shown comes from main as plain
// data and is put on the page with textContent; nothing is inserted as HTML.
window.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('panel-bootdrive');
  if (!panel || !window.bootdrive) return;
  const $ = (id) => document.getElementById(id);
  const els = { lead: $('bdLead'), status: $('bdStatus'), error: $('bdError'), body: $('bdBody'), where: $('bdWhere'), job: $('bdJob'), jobTxt: $('bdJobTxt'), jobBar: $('bdJobBar'), jobCancel: $('bdJobCancel'), listHead: $('bdListHead'), list: $('bdList'), get: $('bdGet'), refresh: $('bdRefresh'), add: $('bdAdd') };

  let loaded = false;
  let loading = false;
  let pending = null;     // a reload asked for while one was running (true = a fresh check)
  let busy = false;       // an ISO is being checked or copied
  let cancelling = false; // Cancel was pressed; ignore progress lines until the job ends
  let state = null;
  let wantFocus = null;   // installer to give the keyboard focus back to after the next reload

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
      ? 'The Windows installers on this stick, how current they are and what to watch for with each.'
      : 'The Windows installers kept on this PC, how current they are and what to watch for with each.';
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
  window.addEventListener('focus', () => { if (!panel.hidden && loaded && !busy) refreshDownloads(); });
});
