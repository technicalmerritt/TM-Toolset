'use strict';

// The part-swap steps of a Repair job ("Part being swapped: Yes").
//
//   window.tmPartSwap.choose()       "Which part did you fit?": pick a line on
//                                    the ticket, or Something else, and the kind
//                                    of part. TMJobs.recordPart keeps the kind
//                                    on the stick and the name for this session.
//   window.tmPartSwap.updateAsset()  "Update the asset for <PC>?": updates the
//                                    PC's Syncro asset straight away only when
//                                    exactly one asset with this PC's serial
//                                    belongs to the ticket's customer, none
//                                    belongs to anyone else, and the Syncro
//                                    agent does not look after it. Otherwise it
//                                    opens "Save this PC to Syncro" to choose.
//
// Ticket lines and the customer's name are shown on screen only. Nothing here
// is logged or written to the stick except the kind of part (by jobs-ui.js).
// Prices are never read or shown: the ticket detail carries none.
(function () {
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  const ticket = () => (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null;
  const D = () => window.TMJobsData || {};
  function toast(msg, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, 4200);
  }
  function openTab(tab) { const b = document.querySelector('.tab[data-tab="' + tab + '"]'); if (b) b.click(); }

  // One dialog at a time, built each time and removed when it closes.
  let open = null;   // { overlay, release }
  function closeDialog() {
    if (!open) return;
    const o = open; open = null;
    try { o.release(); } catch { /* ignore */ }
    o.overlay.remove();
    // The step list is drawn again when a step is ticked, so the button that
    // opened the dialog may have gone: the keyboard goes to its replacement,
    // or to the job's title, never to the top of the page.
    setTimeout(() => {
      if (open) return;
      const at = document.activeElement;
      if (at && at !== document.body && document.contains(at)) return;
      let n = o.fkey ? document.querySelector('[data-fkey="' + CSS.escape(o.fkey) + '"]') : null;
      if (!n || n.offsetParent === null) n = document.getElementById('jobPlanTitle');
      if (n && n.offsetParent !== null) { try { n.focus(); } catch { /* ignore */ } }
    }, 60);
  }
  function dialog(id, title) {
    closeDialog();
    const from = document.activeElement;
    const fkey = from && from.dataset ? (from.dataset.fkey || '') : '';
    const overlay = el('div', 'modal psw-modal'); overlay.id = id;
    const panel = el('div', 'modal__panel psw');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    const h = el('h2', null, title); h.id = id + 'Title';
    panel.setAttribute('aria-labelledby', h.id);
    panel.appendChild(h);
    overlay.appendChild(panel);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeDialog(); });
    document.body.appendChild(overlay);
    const release = window.tmModal ? window.tmModal.trap(overlay, closeDialog) : () => {};
    open = { overlay, release, fkey };
    return { overlay, panel, h };
  }
  const isOpen = (overlay) => !!open && open.overlay === overlay;

  // ---------- Which part did you fit? ----------
  async function choose() {
    const tk = ticket();
    if (!tk) { toast('Pick the ticket first, in the box at the top.', 'error'); return; }
    const kinds = Array.isArray(D().PART_KINDS) ? D().PART_KINDS : [];
    const guess = typeof D().guessKind === 'function' ? D().guessKind : () => '';
    const { overlay, panel } = dialog('partSwapPick', 'Which part did you fit?');
    const sub = el('p', 'muted psw__msg', 'Lines on ticket #' + tk.number + (tk.customerName ? ' · ' + tk.customerName : ''));
    panel.appendChild(sub);
    const status = el('p', 'muted psw__status', 'Reading the lines on the ticket…');
    status.setAttribute('role', 'status');
    panel.appendChild(status);
    const list = el('div', 'psw-lines'); list.setAttribute('role', 'radiogroup'); list.setAttribute('aria-labelledby', 'partSwapPickTitle');
    panel.appendChild(list);

    const kindRow = el('div', 'psw-kind');
    const kindLabel = el('label', 'muted', 'Kind of part:'); kindLabel.htmlFor = 'partSwapKind';
    const kindSel = el('select', 'psw-kind__sel'); kindSel.id = 'partSwapKind';
    for (const k of kinds) { const o = el('option', null, k.label); o.value = k.id; kindSel.appendChild(o); }
    const kindNote = el('span', 'psw-kind__note', 'Guessed from the name. Change it if it’s wrong.');
    kindNote.hidden = true;
    kindRow.append(kindLabel, kindSel, kindNote);
    panel.appendChild(kindRow);

    const err = el('p', 'psw__error'); err.setAttribute('role', 'alert'); err.hidden = true;
    panel.appendChild(err);
    const foot = el('div', 'modal__actions');
    const cancel = btn('btn btn--ghost', 'Cancel');
    const ok = btn('btn btn--primary', 'Record this part');
    ok.disabled = true;
    foot.append(cancel, ok);
    panel.appendChild(foot);
    cancel.addEventListener('click', closeDialog);
    setTimeout(() => { if (isOpen(overlay)) try { cancel.focus(); } catch { /* ignore */ } }, 20);

    let chosen = null;   // { name, kind }
    let touchedKind = false;
    kindSel.addEventListener('change', () => { touchedKind = true; kindNote.hidden = true; });
    function pick(item) {
      chosen = item;
      ok.disabled = false;
      err.hidden = true;
      for (const r of list.querySelectorAll('.psw-line')) r.classList.toggle('psw-line--pick', r.dataset.idx === String(item.idx));
      if (!touchedKind) {
        const g = item.guess && item.guess !== 'labour' ? item.guess : '';
        kindSel.value = g || (kinds.some((k) => k.id === 'other') ? 'other' : (kinds[0] && kinds[0].id) || '');
        kindNote.hidden = !g;
      }
    }
    function line(item, idx) {
      const row = el('label', 'psw-line' + (item.labour ? ' psw-line--off' : ''));
      row.dataset.idx = String(idx);
      const r = el('input'); r.type = 'radio'; r.name = 'partSwapLine'; r.value = String(idx);
      if (item.labour) r.disabled = true;
      const txt = el('span', 'psw-line__text');
      txt.appendChild(el('span', 'psw-line__name', item.name));
      txt.appendChild(el('small', null, item.small));
      row.append(r, txt);
      const k = kinds.find((x) => x.id === item.guess);
      row.appendChild(k ? el('span', 'bk-badge', k.label) : el('span'));
      r.addEventListener('change', () => { if (r.checked) pick(Object.assign({ idx }, item)); });
      list.appendChild(row);
    }

    let lines = [];
    let readError = '';
    try {
      const res = window.syncroTicket && window.syncroTicket.detail ? await window.syncroTicket.detail(tk.id) : null;
      if (res && res.ok && res.data && Array.isArray(res.data.lineItems)) lines = res.data.lineItems;
      else readError = (res && res.error) || 'Syncro did not answer.';
    } catch { readError = 'Syncro did not answer.'; }
    if (!isOpen(overlay)) return;
    const now = ticket();
    if (!now || String(now.id) !== String(tk.id)) { closeDialog(); toast('The ticket in the top bar changed. Press Choose the part again.', 'error'); return; }

    if (readError) status.textContent = 'The lines on the ticket could not be read. ' + readError + ' You can still choose Something else, or close this and try again.';
    else if (!lines.length) status.textContent = 'There are no lines on this ticket yet. Add the part to the ticket in Syncro, or choose Something else.';
    else { status.textContent = ''; status.hidden = true; }

    lines.forEach((li, i) => {
      const g = guess(li.name);
      line({ name: li.name, small: g === 'labour' ? 'Labour' : (li.quantity != null ? 'Quantity ' + li.quantity : ''), guess: g, labour: g === 'labour' }, i);
    });
    line({ name: 'Something else', small: 'Type its name in the summary yourself', guess: '', labour: false, other: true }, lines.length);

    ok.addEventListener('click', () => {
      if (!chosen) { err.textContent = 'Choose the part you fitted, then press Record this part.'; err.hidden = false; return; }
      const kind = kindSel.value;
      if (!kinds.some((k) => k.id === kind)) { err.textContent = 'Choose the kind of part, then try again.'; err.hidden = false; kindSel.focus(); return; }
      const name = chosen.other ? '' : chosen.name;
      const done = window.TMJobs && window.TMJobs.recordPart ? window.TMJobs.recordPart(kind, name) : false;
      if (!done) { err.textContent = 'The part could not be recorded. Make sure the Repair job is still running, then try again.'; err.hidden = false; return; }
      closeDialog();
      toast('Recorded: ' + (kinds.find((k) => k.id === kind) || {}).label + '.');
    });
  }

  // ---------- Update the asset ----------
  // The Information tab's facts, reading this PC first if it has not yet.
  function facts(waitMs) {
    const I = window.TMInform;
    if (!I || !I.facts) return Promise.resolve(null);
    const now = I.facts();
    if (now) return Promise.resolve(now);
    try { I.ensure(); } catch { /* ignore */ }
    return new Promise((resolve) => {
      const done = () => { window.removeEventListener('tm-inform', on); clearTimeout(t); resolve(I.facts() || null); };
      const on = () => { if (I.facts()) done(); };
      const t = setTimeout(done, waitMs);
      window.addEventListener('tm-inform', on);
    });
  }
  // Rows of the asset that the part could change, with the fitted kind's row marked.
  const ROW_OF = { storage: 'Disks', memory: 'RAM', graphics: 'Video', motherboard: 'Board' };
  function rowsFor(props, kind) {
    const keys = ['Disks', 'RAM', 'CPU'];
    const mine = ROW_OF[kind];
    if (mine && !keys.includes(mine)) keys.push(mine);
    return keys.filter((k) => props[k]).map((k) => ({ key: k, value: props[k], fitted: k === mine }));
  }
  function fallback(why) {
    closeDialog();
    openTab('information');
    toast(why);
    const I = window.TMInform;
    if (I && I.openAssetSave) setTimeout(() => { try { I.openAssetSave(); } catch { /* ignore */ } }, 60);
  }

  async function updateAsset() {
    const tk = ticket();
    if (!tk) { toast('Pick the ticket first, in the box at the top.', 'error'); return; }
    if (!window.syncro || !window.syncro.findAssets || !window.syncro.saveAsset) { toast('Syncro is not available in this version.', 'error'); return; }
    const { overlay, panel, h } = dialog('partSwapAsset', 'Update the Syncro asset');
    const status = el('p', 'muted psw__status', 'Reading this PC and looking for its asset in Syncro…');
    status.setAttribute('role', 'status');
    panel.appendChild(status);
    const foot = el('div', 'modal__actions');
    const cancel = btn('btn btn--ghost', 'Cancel');
    cancel.addEventListener('click', closeDialog);
    foot.appendChild(cancel);
    panel.appendChild(foot);
    setTimeout(() => { if (isOpen(overlay)) try { cancel.focus(); } catch { /* ignore */ } }, 20);

    const f = await facts(90000);
    if (!isOpen(overlay)) return;
    const serial = f && f.computer && f.computer.serial;
    if (!f) { fallback('This PC has not been read yet. Information is open: save the asset there when it has finished.'); return; }
    let found = null;
    try { found = await window.syncro.findAssets({ ticketId: tk.id, serial }); } catch { found = null; }
    if (!isOpen(overlay)) return;
    const now = ticket();
    if (!now || String(now.id) !== String(tk.id)) { closeDialog(); toast('The ticket in the top bar changed. Nothing was saved. Press Open on the step again.', 'error'); return; }
    if (!found || !found.ok) {
      status.textContent = 'Syncro could not be searched. ' + ((found && found.error) || 'Check the internet connection, then try again.');
      status.setAttribute('role', 'alert');
      return;
    }
    const d = found.data || {};
    const same = Array.isArray(d.sameCustomer) ? d.sameCustomer : [];
    if (!d.serialKnown) { fallback('This PC has no serial number Syncro can search on, so choose the asset in Save this PC to Syncro.'); return; }
    if (d.otherCustomerCount > 0) { fallback('This serial number is also on another customer’s asset, so choose in Save this PC to Syncro.'); return; }
    if (same.length !== 1) { fallback(same.length ? 'More than one asset has this serial number, so choose one in Save this PC to Syncro.' : 'This PC is not in Syncro yet. Save it in Save this PC to Syncro.'); return; }
    const asset = same[0];
    if (asset.managed) { fallback('The Syncro agent looks after this asset, so it is updated from Save this PC to Syncro, where you can confirm.'); return; }

    const part = window.TMJobs && window.TMJobs.kept ? window.TMJobs.kept('part') : null;
    const kind = part && part.kind;
    const props = window.TMInform.assetProperties(f);
    h.textContent = 'Update the asset for ' + (asset.name || 'this PC') + '?';
    status.textContent = 'Found in Syncro by its serial number, under ' + (tk.customerName || 'the ticket’s customer') + '.';
    status.removeAttribute('role');

    const dl = el('dl', 'psw-diff');
    for (const r of rowsFor(props, kind)) {
      const row = el('div', r.fitted ? 'psw-diff__row psw-diff__row--new' : 'psw-diff__row');
      row.appendChild(el('dt', null, r.key));
      const dd = el('dd');
      dd.appendChild(el('span', null, r.value));
      if (r.fitted) dd.appendChild(el('span', 'bk-badge bk-badge--ok psw-diff__mark', 'New part'));
      row.appendChild(dd);
      dl.appendChild(row);
    }
    panel.insertBefore(dl, foot);

    const info = window.TMJobs && window.TMJobs.stepInfo ? window.TMJobs.stepInfo('retest') : null;
    if (info) {
      let cls = 'bk-result--warn', title = 'Not re-tested yet', text = 'Re-test the new part before the asset is updated, or update it now and test after.';
      const test = { storage: 'Drive health', memory: 'Memory test', battery: 'Battery health', fan: 'Temperatures' }[kind] || '';
      if (info.st === 'done' && info.kind !== 'bad') { cls = 'bk-result--ok'; title = 'Re-test passed'; text = info.note ? (test ? test + ': ' : '') + info.note : 'The re-test step is ticked.'; }
      else if (info.kind === 'bad') { cls = 'bk-result--bad'; title = 'Re-test found a problem'; text = info.note || 'Look at the re-test before handing it back.'; }
      else if (info.st === 'skip') { title = 'Re-test skipped'; text = 'The re-test step was skipped.'; }
      const box = el('div', 'bk-panel bk-result psw-result ' + cls);
      box.append(el('h4', null, title), el('p', null, text));
      panel.insertBefore(box, foot);
    }
    const row = el('div', 'psw-foot');
    row.appendChild(el('span', 'muted psw-foot__note', 'The asset keeps its name and type. Its details are refreshed from this PC.'));
    panel.insertBefore(row, foot);
    const err = el('p', 'psw__error'); err.setAttribute('role', 'alert'); err.hidden = true;
    panel.insertBefore(err, foot);
    const go = btn('btn btn--primary', 'Update asset');
    foot.appendChild(go);

    go.addEventListener('click', async () => {
      if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Update the Syncro asset'))) return;
      if (!isOpen(overlay)) return;
      const t2 = ticket();
      if (!t2 || String(t2.id) !== String(tk.id)) { closeDialog(); toast('The ticket in the top bar changed. Nothing was saved.', 'error'); return; }
      go.disabled = true; cancel.disabled = true; go.textContent = 'Updating…';
      let res = null;
      try {
        res = await window.syncro.saveAsset({ ticketId: tk.id, expectCustomerId: tk.customerId, assetId: asset.id, name: asset.name || 'PC', serial, properties: props, checkedOther: false, createUnchecked: false, confirmedManaged: false, kind: 'pc' });
      } catch { res = null; }
      if (res && res.ok) {
        if (window.TMJobs) window.TMJobs.signal('asset', { text: 'Saved to Syncro', kind: 'ok' });
        if (isOpen(overlay)) closeDialog();
        toast('The asset for ' + (asset.name || 'this PC') + ' is updated in Syncro' + (res.data && res.data.warning ? '. ' + res.data.warning : '.'), res.data && res.data.warning ? 'error' : undefined);
        return;
      }
      if (res && res.managed) { fallback('The Syncro agent looks after this asset, so confirm the update in Save this PC to Syncro.'); return; }
      if (!isOpen(overlay)) { toast('The asset was not updated. ' + ((res && res.error) || 'Syncro did not answer.'), 'error'); return; }
      go.disabled = false; cancel.disabled = false; go.textContent = 'Update asset';
      err.textContent = 'The asset was not updated. ' + ((res && res.error) || 'Syncro did not answer. Check the internet connection, then try again.');
      err.hidden = false;
    });
  }

  window.tmPartSwap = Object.freeze({ choose, updateAsset, _rowsFor: rowsFor });
})();
