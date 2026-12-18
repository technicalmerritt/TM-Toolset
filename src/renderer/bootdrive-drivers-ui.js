'use strict';

// Boot drive tab: the Storage drivers section (drivers Windows Setup needs to see NVMe
// and RAID drives) and the laptop look-up. Drawn from bootdrive:list's data.drivers and
// the drivers handlers' results. Everything from main is put on the page with
// textContent; nothing is inserted as HTML. Jobs use the tab's own job strip
// (window.tmBootdrive.runJob), so Cancel and the busy state work as for the installers.
window.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('panel-bootdrive');
  const sec = document.getElementById('bdDrv');
  if (!panel || !sec || !window.bootdrive || !window.bootdrive.driversFetch) return;
  const $ = (id) => document.getElementById(id);
  const els = { acts: $('bdDrvActs'), state: $('bdDrvState'), packs: $('bdDrvPacks'), own: $('bdDrvOwn'), form: $('bdDrvLookForm'), query: $('bdDrvQuery'), look: $('bdDrvLookBtn'), result: $('bdDrvResult') };

  let drivers = null;     // data.drivers from main
  let ownPicking = false; // the folder/zip choice is showing
  let looking = false;
  let focusAfter = null;  // 'get' | 'check' | 'add' after the next draw

  const tm = () => window.tmBootdrive || {};
  const busy = () => !!(tm().isBusy && tm().isBusy());
  function toast(msg, isError) {
    if (tm().toast) return tm().toast(msg, isError);
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
  }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(label, cls, onClick, lock) {
    const b = el('button', cls || 'btn btn--ghost btn--sm', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    if (lock) { b.dataset.bdLock = '1'; b.disabled = busy(); }
    return b;
  }
  // "Bold part" then the rest, as in the sample's state lines.
  function lead(parent, bold, rest) {
    const s = el('span');
    s.appendChild(el('b', null, bold));
    if (rest) s.appendChild(document.createTextNode(rest));
    parent.appendChild(s);
    return s;
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function day(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return '';
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '');
  }
  const mb = (n) => Math.max(1, Math.round((Number(n) || 0) / 1048576)) + ' MB';
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const onStick = () => drivers && drivers.where === 'stick';
  const DAY = 24 * 60 * 60 * 1000;

  // ----- the job strip -----
  async function job(label, first, start) {
    if (busy()) return null;
    if (tm().runJob) return tm().runJob(label, first, start);
    try { return await start(); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }

  async function fetchPacks(fresh) {
    focusAfter = fresh ? 'check' : 'get';
    const r = await job(fresh ? 'Checking for newer storage driver packs' : 'Getting the storage drivers', "Reading Dell's list of driver packs…", () => window.bootdrive.driversFetch(fresh));
    if (!r) return;
    const d = r.data || {};
    if (d.drivers) render(d.drivers);
    if (!r.ok) { toast(r.error, !r.cancelled); return; }
    const problems = Array.isArray(d.problems) ? d.problems : [];
    if (problems.length) toast((d.toast ? d.toast + ' ' : '') + problems.join(' '), true);
    else if (d.toast) toast(d.toast);
  }

  // ----- the state line and the two groups -----
  function render(d) {
    drivers = d;
    sec.hidden = !d;
    if (!d) return;
    renderState();
    renderPacks();
    renderOwn();
    const want = focusAfter; focusAfter = null;
    const target = want && sec.querySelector('[data-bdd-focus="' + want + '"]');
    if (target && !target.disabled) target.focus();
  }

  function getButton() {
    const b = btn('Get the storage drivers', 'btn btn--primary', () => fetchPacks(false), true);
    b.dataset.bddFocus = 'get';
    return b;
  }

  function renderState() {
    const d = drivers;
    const box = els.state;
    box.textContent = '';
    box.className = 'bdd-state';
    const dell = d.packs && d.packs.dell; const hp = d.packs && d.packs.hp;
    if (d.state === 'damaged') {
      box.classList.add('bdd-state--warn');
      lead(box, 'The storage drivers need fetching again.', ' Their list is missing or damaged, so they are not used until they are fetched again.');
      box.appendChild(getButton());
      return;
    }
    if (d.state !== 'ready' || (!dell && !hp)) {
      box.classList.add('bdd-state--new');
      lead(box, d.state === 'ready' ? 'No storage drivers from Dell and HP yet.' : 'No storage drivers yet.', ' Get them once and they go on every stick you make.');
      const row = el('div', 'bdd-row');
      row.appendChild(getButton());
      row.appendChild(el('span', 'bdd-note', 'About 129 MB to download from Dell and HP.'));
      box.appendChild(row);
      return;
    }
    const when = d.checkedAt ? ', checked ' + day(d.checkedAt) + '.' : '.';
    if (dell && hp) { lead(box, 'All storage drivers ready', when); return; }
    box.classList.add('bdd-state--warn');
    const have = dell ? 'Dell' : 'HP'; const miss = dell ? 'HP' : 'Dell';
    lead(box, 'Storage drivers from ' + have + ' ready', when + ' ' + miss + "'s pack couldn't be fetched last time. Press Check for newer packs to try again.");
  }

  function renderPacks() {
    const d = drivers;
    const box = els.packs;
    box.textContent = '';
    const dell = d.packs && d.packs.dell; const hp = d.packs && d.packs.hp;
    box.hidden = !(d.state === 'ready' && (dell || hp));
    if (box.hidden) return;
    const head = el('div', 'bdd-dclass__head');
    head.appendChild(el('span', 'bdd-dclass__name', 'Storage drivers from ' + (dell && hp ? 'Dell and HP' : dell ? 'Dell' : 'HP')));
    const recent = d.checkedAt && Date.now() - new Date(d.checkedAt).getTime() < 30 * DAY;
    head.appendChild(el('span', 'bdd-pill ' + (recent ? 'bdd-pill--ok' : 'bdd-pill--flat'), recent ? 'Up to date' : 'Checked ' + (day(d.checkedAt) || 'a while ago')));
    box.appendChild(head);
    const meta = [];
    if (dell) meta.push(dell.name + ' ' + dell.version);
    if (hp) meta.push(hp.name + ' ' + hp.version);
    meta.push(mb(d.packBytes != null ? d.packBytes : d.bytes) + (onStick() ? ' on the stick' : ''));
    meta.push("checksums match the makers' own lists");
    meta.push('signed by ' + (dell && hp ? 'Dell and HP' : dell ? 'Dell' : 'HP'));
    box.appendChild(el('p', 'bdd-meta', meta.join(' · ')));
    const finds = el('div', 'bdd-finds');
    for (const f of d.families || []) {
      const row = el('div', 'bdd-find');
      row.appendChild(el('span', 'bdd-find__name', f.name));
      const t = el('span', 'bdd-find__text', f.versions);
      if (f.blurb) t.appendChild(el('small', null, f.blurb));
      row.appendChild(t);
      const p = el('span', 'bdd-find__pill');
      p.appendChild(el('span', 'bdd-pill bdd-pill--ok', onStick() ? 'On the stick' : 'Ready'));
      row.appendChild(p);
      finds.appendChild(row);
    }
    if (finds.childNodes.length) box.appendChild(finds);
    const row = el('div', 'bdd-row');
    const check = btn('Check for newer packs', 'btn btn--ghost btn--sm', () => fetchPacks(true), true);
    check.dataset.bddFocus = 'check';
    row.appendChild(check);
    box.appendChild(row);
  }

  function renderOwn() {
    const d = drivers;
    const box = els.own;
    box.textContent = '';
    box.hidden = d.state === 'damaged';
    if (box.hidden) return;
    const own = Array.isArray(d.own) ? d.own : [];
    const head = el('div', 'bdd-dclass__head');
    head.appendChild(el('span', 'bdd-dclass__name', 'Your own drivers'));
    head.appendChild(el('span', 'bdd-pill ' + (own.length ? 'bdd-pill--ok' : 'bdd-pill--flat'), own.length ? plural(own.length, 'pack', 'packs') : 'None yet'));
    box.appendChild(head);
    const note = el('p', 'bdd-note', "A maker's storage driver (from the laptop look-up below, or one you've downloaded yourself), or any folder with ");
    note.appendChild(el('code', null, '.inf'));
    note.appendChild(document.createTextNode(' files in it.'));
    box.appendChild(note);
    for (const o of own) {
      const row = el('div', 'bdd-own');
      row.dataset.bddOwn = o.id;
      const bits = ['"' + o.title + '"'];
      if (o.added) bits.push('added ' + day(o.added));
      bits.push(plural(Number(o.drivers) || 0, 'driver', 'drivers') + ' inside');
      row.appendChild(el('p', 'bdd-meta', bits.join(' · ')));
      const rm = btn('Remove', 'bd-link', () => removeOwn(o), true);
      rm.setAttribute('aria-label', 'Remove ' + o.title);
      row.appendChild(rm);
      box.appendChild(row);
    }
    const row = el('div', 'bdd-row');
    if (!ownPicking) {
      const add = btn('Add a folder or zip…', 'btn btn--ghost btn--sm', () => { ownPicking = true; focusAfter = 'folder'; render(drivers); }, true);
      add.dataset.bddFocus = 'add';
      row.appendChild(add);
    } else {
      row.appendChild(el('span', 'bdd-note', 'Add:'));
      const f = btn('A folder…', 'btn btn--ghost btn--sm', () => addOwn('folder'), true);
      f.dataset.bddFocus = 'folder';
      row.appendChild(f);
      row.appendChild(btn('A zip file…', 'btn btn--ghost btn--sm', () => addOwn('zip'), true));
      row.appendChild(btn('Cancel', 'bd-link', () => { ownPicking = false; focusAfter = 'add'; render(drivers); }));
    }
    box.appendChild(row);
  }

  // ----- your own drivers -----
  async function addOwn(kind) {
    if (busy()) return;
    let r;
    try { r = await window.bootdrive.driversPickOwn(kind); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r.ok) { toast(r.error, true); return; }
    if (!r.data) return;
    const title = await window.tmPrompt({ title: 'Name this driver', message: 'A short name to know it by in Your own drivers, such as the laptop it is for.', value: r.data.name });
    if (title === null || title === undefined) return;
    ownPicking = false;
    focusAfter = 'add';
    const res = await job('Adding your own storage driver', kind === 'zip' ? 'Unpacking the zip…' : 'Looking at the folder…', () => window.bootdrive.driversAddOwn(r.data.path, String(title).trim() || r.data.name));
    if (!res) return;
    if (res.data && res.data.drivers) render(res.data.drivers); else render(drivers);
    if (!res.ok) toast(res.error, !res.cancelled); else toast(res.data.toast);
  }

  async function removeOwn(o) {
    if (busy()) return;
    const yes = await window.tmConfirm({ title: 'Remove this driver?', message: 'Remove "' + o.title + '" from Your own drivers? Sticks you have already made keep their copy.', okLabel: 'Remove', deleteStyle: true });
    if (!yes) return;
    focusAfter = 'add';
    const res = await job('Removing a storage driver', 'Removing the driver…', () => window.bootdrive.driversRemoveOwn(o.id));
    if (!res) return;
    if (res.data && res.data.drivers) render(res.data.drivers); else render(drivers);
    if (!res.ok) toast(res.error, true); else toast(res.data.toast);
  }

  // ----- the look-up -----
  const RESULT_CLS = { 'result result--ok': 'bdd-result bdd-result--ok', 'result result--warn': 'bdd-result bdd-result--warn' };

  function showCard(card) {
    els.result.textContent = '';
    const box = el('div', RESULT_CLS[card.cls] || 'bdd-result');
    box.appendChild(el('h4', null, card.title));
    box.appendChild(el('p', null, card.text));
    const row = el('div', 'bdd-row');
    const b = card.button;
    if (b && b.action === 'add' && b.token) {
      row.appendChild(btn(b.label, 'btn btn--primary btn--sm', () => addFound(b.token), true));
    } else if (b && b.action === 'support' && b.url) {
      row.appendChild(btn(b.label, 'btn btn--ghost btn--sm', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl(b.url); }));
    }
    for (const c of card.choices || []) row.appendChild(btn(c.label, 'btn btn--ghost btn--sm', () => lookUp(null, c.token)));
    if (row.childNodes.length) box.appendChild(row);
    els.result.appendChild(box);
    return box;
  }

  function showProblem(title, text) {
    els.result.textContent = '';
    const box = el('div', 'bdd-result bdd-result--warn');
    box.appendChild(el('h4', null, title));
    box.appendChild(el('p', null, text));
    els.result.appendChild(box);
  }

  async function lookUp(text, token) {
    if (looking) return;
    looking = true;
    els.look.disabled = true;
    els.look.textContent = 'Looking up…';
    els.result.textContent = '';
    els.result.appendChild(el('p', 'bdd-note bdd-result--busy', "Looking in the makers' lists…"));
    let r;
    try { r = await window.bootdrive.driversLookup(text, token); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    looking = false;
    els.look.disabled = false;
    els.look.textContent = 'Look up';
    if (!r.ok) { showProblem("The look-up didn't finish", r.error || 'Try again.'); return; }
    const box = showCard(r.data.card);
    const first = box.querySelector('button:not(:disabled)');
    if (token && first) first.focus();
  }

  async function addFound(token) {
    if (busy()) return;
    focusAfter = 'add';
    const r = await job("Adding the maker's storage driver", "Downloading the maker's driver…", () => window.bootdrive.driversAddFound(token));
    if (!r) return;
    if (r.ok) {
      render(r.data.drivers);
      toast(r.data.toast);
      els.result.textContent = '';
      return;
    }
    if (r.card) showCard(r.card);
    toast(r.error, !r.cancelled);
  }

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.query.value.trim();
    if (!text) { els.query.focus(); return; }
    lookUp(text, null);
  });

  document.addEventListener('tm-bootdrive-list', (e) => {
    const d = e.detail;
    render(d && d.drivers ? d.drivers : null);
  });
});
