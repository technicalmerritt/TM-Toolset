// Boot drive tab, "TM Rescue" heading: the Menu sticks card (approved sample, frames
// 2a Choose, 2b Making, 2c Done). Lists the USB sticks with why each can or can't be
// used, the certificate, the two ISOs and what goes on the data part, then asks main
// to make the stick once the phrase shown is typed. Main checks everything again.
// All text is set with textContent; nothing from a drive or a file is inserted as HTML.
'use strict';

window.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('panel-bootdrive');
  const card = document.getElementById('mstkCard');
  if (!panel || !card || !window.menuStick) return;
  const $ = (id) => document.getElementById(id);
  const els = {
    body: $('bdBody'), lead: $('msLead'), look: $('msLook'), acts: $('msActs'), state: $('msState'),
    choose: $('msChoose'), sticks: $('msSticks'), certs: $('msCerts'), win: $('msWin'), res: $('msRes'), items: $('msItems'),
    part1: $('msPart1'), part2: $('msPart2'), p1Name: $('msP1Name'), p1Size: $('msP1Size'), p2Name: $('msP2Name'), p2Size: $('msP2Size'),
    total: $('msTotal'), warn: $('msWarn'), typeLabel: $('msTypeLabel'), type: $('msType'), go: $('msGo'), note: $('msNote'),
    making: $('msMaking'), prog: $('msProg'), progTxt: $('msProgTxt'), progBar: $('msProgBar'), cancel: $('msCancel'),
    done: $('msDone'), doneTitle: $('msDoneTitle'), doneSub: $('msDoneSub'), doneKv: $('msDoneKv'), tipLabel: $('msTipLabel'), tipText: $('msTipText'),
    act: $('msAct'), actList: $('msActList'), eject: $('msEject'), again: $('msAgain'), wbmList: $('msWbmList'), wbmTime: $('msWbmTime'),
  };
  const LEAD = els.lead.textContent;

  let data = null;          // menustick:status
  let mode = 'choose';      // 'choose' | 'making' | 'done'
  let loading = false; let loaded = false; let again = false;
  let selKey = null;
  let variant = '2023';
  let winFile = ''; let resFile = '';
  let want = { app: null, tools: null, keys: false, drivers: null };
  let plan = null;          // menustick:plan for what is chosen
  let planSeq = 0;
  let cancelling = false;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const gb = (bytes) => (Math.round((Number(bytes) / 1073741824) * 10) / 10) + ' GB';
  const mb = (bytes) => Math.max(1, Math.round((Number(bytes) || 0) / 1048576)) + ' MB';
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const stickName = (s) => s.model + (s.letters.length ? ' (' + s.letters.map((l) => l + ':').join(', ') + ')' : ' (Disk ' + s.number + ', no drive letter)');
  const sel = () => (data && data.sticks.find((s) => s.key === selKey && s.offered)) || null;
  const TAG = { fix: 'drv-tag drv-tag--fix', bad: 'drv-tag drv-tag--bad', ok: 'drv-tag drv-tag--ok', ghost: 'drv-tag drv-tag--ghost' };
  function toast(msg, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.className = 'toast'; }, isError ? 8000 : 4200);
  }
  function setState(text, kind) {
    els.state.textContent = '';
    if (!text) { els.state.hidden = true; return; }
    els.state.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
    const s = el('span');
    if (kind === 'bad') s.appendChild(el('b', null, "Couldn't make the stick. "));
    s.appendChild(document.createTextNode(text));
    els.state.appendChild(s);
    els.state.hidden = false;
  }
  function show(m) {
    mode = m;
    els.choose.hidden = m !== 'choose' || !data;
    els.making.hidden = m !== 'making';
    els.done.hidden = m !== 'done';
    els.acts.hidden = m !== 'choose';
    els.lead.hidden = m === 'done';
    if (m === 'choose') els.lead.textContent = LEAD;
  }

  // ---------- Choose (2a) ----------

  function renderSticks() {
    els.sticks.textContent = '';
    if (!data.sticks.length) {
      els.sticks.appendChild(el('p', 'muted bd-empty', 'No USB stick found. Plug one in (16 GB or more), then press Look again.'));
      return;
    }
    data.sticks.forEach((s, i) => {
      const row = el('label', s.offered ? (s.key === selKey ? 'is-on' : '') : 'is-off');
      const r = el('input');
      r.type = 'radio'; r.name = 'msStick'; r.disabled = !s.offered; r.checked = s.offered && s.key === selKey;
      r.addEventListener('change', () => { selKey = s.key; els.type.value = ''; renderAll(); const c = els.sticks.querySelector('input:checked'); if (c) c.focus(); });
      const mid = el('span');
      mid.appendChild(el('strong', null, stickName(s)));
      mid.appendChild(document.createTextNode(' · ' + gb(s.sizeBytes) + ' · USB'));
      let small;
      if (!s.offered) small = s.why;
      else if (!s.known) small = "TM Toolset can't see what is on this stick (it may be locked, or not in a Windows format). Everything on it will be erased.";
      else small = s.items ? 'Has ' + plural(s.items, 'item', 'items') + ' on it now (' + gb(s.usedBytes) + '). Everything on it will be erased.' : 'Nothing on it now. It will be erased and set up from scratch.';
      if (s.offered && s.warn) small += ' ' + s.warn;
      const sm = el('small', null, small);
      if (!s.offered) { sm.id = 'msWhy' + i; r.setAttribute('aria-describedby', sm.id); }
      mid.appendChild(sm);
      row.appendChild(r); row.appendChild(mid); row.appendChild(el('span', TAG[s.tag && s.tag.kind] || TAG.ghost, (s.tag && s.tag.text) || ''));
      els.sticks.appendChild(row);
    });
  }

  function renderCerts() {
    for (const lab of els.certs.querySelectorAll('label')) {
      const r = lab.querySelector('input');
      r.checked = r.value === variant;
      lab.className = r.checked ? 'is-on' : '';
    }
  }

  function option(value, text, disabled) {
    const o = el('option', null, text);
    o.value = value;
    o.disabled = !!disabled;
    return o;
  }
  const testedText = (t) => (t === 'bench' ? 'passed bench' : t === 'vm' ? 'passed VM' : 'not tested yet');
  function renderSources() {
    const wins = data.windows.filter((w) => w.ok);
    if (!wins.some((w) => w.file === winFile)) winFile = wins.length ? wins[0].file : '';
    els.win.textContent = '';
    if (!wins.length) els.win.appendChild(option('', data.libraryError ? "The installer library can't be reached" : 'No Windows 11 ISO in the library yet: add one below', true));
    for (const w of data.windows) els.win.appendChild(option(w.file, w.title + ' · ' + gb(w.sizeBytes) + (w.ok ? '' : ' · ' + w.why), !w.ok));
    els.win.value = winFile;

    const mine = data.rescue.filter((r) => r.ok && r.variant === variant);
    if (!mine.some((r) => r.file === resFile)) resFile = mine.length ? mine[0].file : '';
    els.res.textContent = '';
    if (!mine.length) els.res.appendChild(option('', 'No TM Rescue (' + variant + ') build in the library yet', true));
    for (const r of data.rescue) {
      if (r.ok && r.variant !== variant) continue;
      els.res.appendChild(option(r.file, r.title + ' · ' + gb(r.sizeBytes) + (r.ok ? ' · ' + testedText(r.tested) : ' · ' + r.why), !r.ok));
    }
    els.res.value = resFile;
  }

  // What can be ticked, and what is ticked.
  const s0 = () => sel();
  const appOk = () => !!(data.app && data.app.available);
  const toolsWhy = () => {
    if (!data.tools.found) return 'No stick with a TM-Tools folder is plugged in. Plug in your TMBOOT stick and press Look again.';
    const s = s0();
    if (s && s.toolsSource) return "That's the stick being erased, so its tools can't be copied from it.";
    return '';
  };
  const drvOk = () => !!(data.drivers && data.drivers.state === 'ready' && data.drivers.bytes > 0);
  const on = {
    app: () => appOk() && want.app !== false,
    tools: () => !toolsWhy() && want.tools !== false,
    keys: () => !!data.keys.pc && want.keys === true,
    drivers: () => drvOk() && want.drivers !== false,
  };

  function checkRow(key, checked, disabled, title, small, right) {
    const row = el('label', disabled ? 'is-off' : (checked ? 'is-on' : ''));
    const c = el('input');
    c.type = 'checkbox'; c.checked = checked && !disabled; c.disabled = !!disabled;
    c.addEventListener('change', () => { want[key] = c.checked; row.className = c.checked ? 'is-on' : ''; if (key === 'drivers') renderItems(); renderPlan(); });
    const mid = el('span');
    mid.appendChild(el('strong', null, title));
    if (small) mid.appendChild(typeof small === 'string' ? el('small', null, small) : small);
    row.appendChild(c); row.appendChild(mid); row.appendChild(el('span', 'muted', right || ''));
    return row;
  }

  function renderItems() {
    els.items.textContent = '';
    const a = data.app || {};
    els.items.appendChild(checkRow('app', on.app(), !appOk(), 'TM Toolset' + (a.version ? ' ' + a.version : ''),
      appOk() ? 'So the stick runs the toolkit inside TM Rescue.' : 'Not available. ' + (a.why || ''), appOk() ? gb(a.bytes) : ''));
    const tw = toolsWhy();
    const t = data.tools;
    els.items.appendChild(checkRow('tools', on.tools(), !!tw, 'Your tools from TM-Tools',
      tw || 'Copied from ' + t.name + ". TM-Tools\\Keys is not copied. A tool that keeps its licence in its own folder may bring it with it, so check each one on the new stick (the last screen lists the ones licensed per stick).",
      t.found && !tw ? gb(t.bytes - (on.drivers() ? t.storageBytes : 0)) : ''));
    els.items.appendChild(checkRow('keys', on.keys(), !data.keys.pc, 'Your saved keys and settings',
      data.keys.pc ? "Your API keys and settings from this PC, so you don't type them in again. Replaces the copy already on the stick each time it is ticked. Only tick this for a stick you keep yourself." : 'There are no saved keys or settings on this PC yet.', ''));
    let drvSmall;
    if (drvOk()) {
      drvSmall = el('small');
      drvSmall.appendChild(document.createTextNode('Into '));
      drvSmall.appendChild(el('code', null, 'TM-Tools\\Drivers\\Storage'));
      drvSmall.appendChild(document.createTextNode(", to load by hand when Windows Setup can't see the drive."));
    } else drvSmall = data.drivers && data.drivers.state === 'damaged' ? 'They need fetching again. Press Get the storage drivers on this page first.' : 'Not fetched yet. Press Get the storage drivers on this page first.';
    els.items.appendChild(checkRow('drivers', on.drivers(), !drvOk(), 'Storage drivers' + (drvOk() ? ' (' + mb(data.drivers.bytes) + ')' : ''), drvSmall, ''));
  }

  const choice = () => ({ key: selKey, windows: winFile, rescue: resFile, app: on.app(), tools: on.tools(), keys: on.keys(), drivers: on.drivers() });

  async function renderPlan() {
    const L = data.labels[variant];
    els.p1Name.textContent = 'Part 1: ' + L.p1;
    els.p2Name.textContent = 'Part 2: ' + L.p2;
    const seq = ++planSeq;
    let r = null;
    if (selKey && winFile && resFile) { try { r = await window.menuStick.plan(choice()); } catch { r = null; } }
    if (seq !== planSeq) return;
    plan = r && r.ok ? r.data : null;
    const p1 = plan && plan.ok ? plan.p1Bytes : data.p1Default;
    const s = sel();
    const p2 = plan && plan.ok ? plan.p2Bytes : (s ? Math.max(0, s.sizeBytes - p1) : 0);
    els.part1.textContent = L.p1 + ' · ' + gb(p1);
    els.part2.textContent = L.p2 + (p2 ? ' · ' + gb(p2) : '');
    els.p1Size.textContent = 'FAT32 · ' + gb(p1);
    els.p2Size.textContent = 'exFAT' + (p2 ? ' · ' + gb(p2) : '');
    els.total.textContent = '';
    if (plan && plan.copyBytes) {
      els.total.appendChild(el('strong', null, gb(plan.copyBytes)));
      // Writing at about 20 MB a second on a USB 3 stick, then a size check of every file.
      const mins = Math.max(1, Math.round(plan.copyBytes / (20 * 1048576) / 60));
      els.total.appendChild(el('span', 'muted', ' to copy and check · about ' + plural(mins, 'minute', 'minutes') + ' on a USB 3 stick'));
    }
    if (plan && !plan.ok && plan.why && s && winFile && resFile) els.total.appendChild(el('span', 'bd-g-bad', (plan.copyBytes ? ' · ' : '') + plan.why));
    renderConfirm();
  }

  function renderConfirm() {
    const s = sel();
    els.go.textContent = 'Erase and make the ' + variant + ' stick';
    els.warn.textContent = s
      ? 'Everything on ' + stickName(s) + ' will be erased' + (s.known && s.items ? ': ' + plural(s.items, 'item', 'items') + ', ' + gb(s.usedBytes) : '') + ". This can't be undone." + (s.warn ? ' ' + s.warn : '')
      : 'Choose a stick in step 1 first.';
    els.typeLabel.textContent = s ? 'Type ' + s.phrase + ' to confirm' : 'Type the phrase shown to confirm';
    els.type.disabled = !s;
    let why = '';
    if (!data.elevated) why = 'Making a menu stick needs TM Toolset to be running as administrator. Close it and start it again as administrator.';
    else if (data.busy) why = 'Something else is running on this tab. Wait for it to finish, then press Look again.';
    else if (!winFile) why = 'Add a Windows 11 ISO to the library first.';
    else if (!resFile) why = 'There is no TM Rescue (' + variant + ') build in the library yet.';
    els.note.textContent = why;
    els.note.hidden = !why;
    const typed = els.type.value.trim().replace(/\s+/g, ' ').toUpperCase();
    els.go.disabled = !s || !!why || !(plan && plan.ok) || typed !== s.phrase;
  }

  function renderAll() {
    renderSticks(); renderCerts(); renderSources(); renderItems(); renderPlan();
  }

  async function load() {
    if (loading) { again = true; return; }
    loading = true;
    els.look.disabled = true;
    els.look.textContent = 'Looking…';
    let r;
    try { r = await window.menuStick.status(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    loading = false;
    els.look.disabled = false;
    els.look.textContent = 'Look again';
    if (again) { again = false; return load(); }
    if (!r || !r.ok) {
      data = null;
      setState("The USB sticks couldn't be listed. " + ((r && r.error) || '') + ' Press Look again to try again.', 'bad');
      if (mode === 'choose') show('choose');
      return;
    }
    loaded = true;
    data = r.data;
    if (!data.sticks.some((s) => s.key === selKey && s.offered)) {
      const offered = data.sticks.filter((s) => s.offered);
      selKey = offered.length === 1 ? offered[0].key : null;
    }
    if (mode === 'choose') { show('choose'); renderAll(); }
  }

  // ---------- Making (2b) ----------

  function secsText(n) { return n == null ? '' : n < 90 ? n + ' s' : Math.round(n / 60) + ' min'; }
  function renderProgress(p) {
    if (p.text) els.progTxt.textContent = '';
    if (p.text) {
      els.progTxt.appendChild(el('b', 'rsc-strong', (typeof p.pct === 'number' ? p.pct : 0) + '%'));
      els.progTxt.appendChild(document.createTextNode(' · ' + p.text));
    }
    if (typeof p.pct === 'number' && p.pct >= 0) els.progBar.value = p.pct; else els.progBar.removeAttribute('value');
    els.cancel.disabled = !!p.noCancel || cancelling;
    if (Array.isArray(p.steps)) {
      els.prog.textContent = '';
      for (const s of p.steps) {
        const li = el('li', s.state === 'now' ? 'rsc-now' : s.state === 'wait' ? 'br-wait' : '');
        li.appendChild(el('span', 'br-st br-st--' + (s.state === 'done' ? 'done' : s.state === 'now' ? 'now' : 'wait'), s.state === 'done' ? '✓' : ''));
        li.lastChild.setAttribute('aria-hidden', 'true');
        const t = el('span');
        t.appendChild(el('span', 'tm-sr-only', s.state === 'done' ? 'Done: ' : s.state === 'now' ? 'In progress: ' : 'Not started: '));
        t.appendChild(document.createTextNode(s.label));
        li.appendChild(t);
        if (s.state === 'done' && s.secs != null) li.appendChild(el('small', null, secsText(s.secs)));
        els.prog.appendChild(li);
      }
    }
  }
  // Nothing has started yet: main checks the TM Rescue ISO and asks before it erases.
  function startSteps() {
    renderProgress({ pct: 0, text: 'Starting…', steps: [
      { label: 'Erase and partition', state: 'wait' }, { label: 'Copy the boot menu', state: 'wait' }, { label: 'Copy TM Rescue', state: 'wait' },
      { label: 'Split and copy the Windows installer', state: 'wait' }, { label: 'Copy TM-Toolset and TM-Tools', state: 'wait' }, { label: 'Check every file', state: 'wait' },
    ] });
  }

  window.menuStick.onProgress((p) => {
    if (!p || mode !== 'making' || p.phase !== 'make') return;
    renderProgress(p);
  });

  async function make() {
    const s = sel();
    if (!s || els.go.disabled) return;
    const opts = Object.assign(choice(), { seen: s.seen, variant, confirm: els.type.value });
    setState('');
    cancelling = false;
    els.cancel.textContent = 'Cancel';
    show('making');
    els.lead.textContent = 'Making the ' + variant + ' stick on ' + stickName(s) + ". Don't unplug it until it says it's ready.";
    startSteps();
    let r;
    try { r = await window.menuStick.make(opts); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    els.type.value = '';
    if (r && r.ok) { renderDone(r.data); show('done'); return; }
    show('choose');
    if (r && r.cancelled) setState(r.error || 'Cancelled.', 'note'); else setState((r && r.error) || 'Something went wrong. Try again.', 'bad');
    load();
  }

  // ---------- Done (2c) ----------

  function kvRow(dt, text, kind) {
    els.doneKv.appendChild(el('dt', null, dt));
    const dd = el('dd');
    dd.appendChild(el('span', kind === 'bad' ? 'bd-g-bad' : kind === 'warn' ? 'bd-g-warn' : 'bd-g-ok', kind === 'bad' || kind === 'warn' ? '!' : '✓'));
    dd.appendChild(document.createTextNode(' ' + text));
    els.doneKv.appendChild(dd);
  }
  function renderDone(x) {
    els.doneTitle.textContent = 'Stick ready: ' + x.label;
    els.doneSub.textContent = x.stick + ' · every file checked · took ' + plural(x.minutes, 'minute', 'minutes') + '.';
    els.doneKv.textContent = '';
    kvRow('Start-up menu', 'TM Rescue first, after ' + x.menu.timeout + ' seconds');
    kvRow('TM Rescue', String(x.rescue).replace(/^TM Rescue\s*/, '') || x.rescue);
    kvRow('Windows', x.windows);
    const parts = [x.app ? 'TM-Toolset ' + x.app : '', x.tools ? 'TM-Tools' : '', 'TM-Jobs'].filter(Boolean);
    kvRow(x.dataLabel, parts.join(', '));
    if (x.drivers && x.drivers.failed) kvRow('Storage drivers', x.drivers.error, 'bad');
    if (!x.bios) kvRow('Older PCs', "The BIOS start-up code couldn't be written, so this stick may only start on UEFI PCs. Make it again to retry.", 'warn');
    const is11 = x.variant === '2011';
    els.tipLabel.className = 'rsc-label ' + (is11 ? 'rsc-label--11' : 'rsc-label--23');
    els.tipLabel.textContent = 'TM Rescue ' + x.variant;
    els.tipText.textContent = '';
    els.tipText.appendChild(document.createTextNode('Put ' + (is11 ? 'a blue' : 'an orange') + ' label on the stick and write '));
    els.tipText.appendChild(el('b', null, 'TM Rescue ' + x.variant));
    els.tipText.appendChild(document.createTextNode(" on it, so it isn't mixed up with a " + (is11 ? '2023' : '2011') + ' stick.'));
    els.actList.textContent = '';
    for (const a of x.activations || []) {
      const lab = el('label', 'drv-auto');
      const c = el('input'); c.type = 'checkbox';
      const t = el('span', null, a.product);
      t.appendChild(el('small', null, a.how));
      lab.appendChild(c); lab.appendChild(t);
      els.actList.appendChild(lab);
    }
    els.act.hidden = !(x.activations && x.activations.length);
    els.wbmList.textContent = '';
    x.menu.entries.forEach((e, i) => els.wbmList.appendChild(el('li', i === 0 ? 'is-hi' : '', e)));
    els.wbmTime.textContent = 'Seconds until the highlighted choice will be started automatically: ' + x.menu.timeout;
    els.eject.disabled = false;
  }

  // ---------- Wiring ----------

  els.look.addEventListener('click', () => { setState(''); load(); });
  els.certs.addEventListener('change', (e) => {
    if (e.target && e.target.name === 'msCert') { variant = e.target.value === '2011' ? '2011' : '2023'; renderCerts(); renderSources(); renderPlan(); }
  });
  els.win.addEventListener('change', () => { winFile = els.win.value; renderPlan(); });
  els.res.addEventListener('change', () => { resFile = els.res.value; renderPlan(); });
  els.type.addEventListener('input', renderConfirm);
  els.type.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !els.go.disabled) make(); });
  els.go.addEventListener('click', make);
  els.cancel.addEventListener('click', async () => {
    cancelling = true;
    els.cancel.disabled = true;
    els.cancel.textContent = 'Stopping…';
    try { await window.menuStick.cancel(); } catch { /* the make call reports what happened */ }
  });
  els.eject.addEventListener('click', async () => {
    els.eject.disabled = true;
    let r;
    try { r = await window.menuStick.eject(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (r && r.ok && r.data.ejected) toast('The stick can be unplugged now.');
    else if (r && r.ok) { toast("Windows didn't eject the stick. Close any window showing it, or use Safely Remove Hardware in the taskbar.", true); els.eject.disabled = false; }
    else { toast((r && r.error) || "The stick couldn't be ejected.", true); els.eject.disabled = false; }
  });
  els.again.addEventListener('click', () => { setState(''); show('choose'); load(); });
  // The Rescue builder's "Copy to sticks": list the ISOs again so a new build shows here.
  document.addEventListener('tm-rescue-copy', () => { if (loaded && mode === 'choose') load(); });

  // Load the first time the Boot drive page is on screen with its body showing.
  const visible = () => !panel.hidden && els.body && !els.body.hidden;
  const kick = () => { if (!loaded && !loading && visible()) load(); };
  const mo = new MutationObserver(kick);
  mo.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  if (els.body) mo.observe(els.body, { attributes: true, attributeFilter: ['hidden'] });
  show('choose');
  kick();
});
