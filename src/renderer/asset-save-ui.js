'use strict';

// "Save this PC to Syncro" without making duplicates: the part of the dialog that
// says whether this serial number is already in Syncro, shared by the Information
// tab (inform.js, #assetModal) and the Apple devices tab (idevice-ui.js,
// #idevAssetModal).
//
// When the dialog opens, main is asked (window.syncro.findAssets) with the ticket id
// and the serial number only. The answer decides one of these states:
//   new     Not in Syncro yet                      -> "Create and link"
//   same    Already saved for this customer        -> "Update and link" (or "Update")
//   other   Under a different customer             -> button off until "I have checked"
//   failed  Syncro could not be checked            -> "Create anyway", after saying so
//   noserial No usable serial number               -> "Create and link", with a note
//   blocked The ticket's customer changed in Syncro -> no button
// Another customer's name or asset is never shown: main only sends a count.
// Nothing here is stored or logged. All text goes in with textContent.
(function () {
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function niceDate(iso) {
    const ms = Date.parse(String(iso || ''));
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const o = { day: 'numeric', month: 'long' };
    if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    try { return d.toLocaleDateString('en-GB', o); } catch { return d.toDateString(); }
  }

  // What the dialog (or, once it is closed, a toast) says after a save. The ticket is
  // the one the save was made for, never whatever is in the top bar now.
  function resultText(d, ticket) {
    const tk = ticket || {};
    const r = d || {};
    const num = tk.number != null && tk.number !== '' ? '#' + tk.number : 'the loaded ticket';
    let t = r.updated ? 'Updated in Syncro' : 'Created in Syncro';
    if (!r.updated && tk.customerName) t += ' under ' + tk.customerName;
    if (r.linked) t += r.updated ? '. It is on ticket ' + num + '.' : ' and linked to ticket ' + num + '.';
    else t += '. It is not on ticket ' + num + ' yet.';
    return t;
  }

  let uid = 0;

  // opts: { overlay, primary, cancel, typeSelect, nameInput, kind: 'pc' | 'device' }
  function attach(opts) {
    const o = opts || {};
    const overlay = o.overlay;
    const primary = o.primary;
    const cancel = o.cancel;
    const typeSelect = o.typeSelect;
    const nameInput = o.nameInput || null;
    if (!overlay || !primary) return null;
    const panel = overlay.querySelector('.modal__panel') || overlay;
    const kind = o.kind === 'device' ? 'device' : 'pc';
    const noun = kind === 'device' ? 'device' : 'PC';
    const This = kind === 'device' ? 'This device' : 'This PC';
    const n = ++uid;
    const cancelLabel = cancel ? cancel.textContent : 'Cancel';

    // ---- build the block once, just above the first field ----
    const box = el('div', 'asv');
    const state = el('div', 'asv__state');
    const msg = el('div', 'asv__msg');
    msg.setAttribute('role', 'status');
    msg.setAttribute('aria-live', 'polite');
    const cap = el('p', 'asv__cap');
    const text = el('p', 'asv__text');
    msg.append(cap, text);
    const choices = el('fieldset', 'asv__choices');
    const legend = el('legend', 'asv__legend', 'Choose which one to update');
    choices.appendChild(legend);
    const list = el('div', 'asv__list');
    choices.appendChild(list);
    const note = el('p', 'asv__note');
    const check = el('label', 'asv__check');
    const tick = el('input');
    tick.type = 'checkbox';
    tick.id = 'asvTick' + n;
    check.append(tick, el('span', null, 'I have checked, and it belongs to this ticket’s customer'));
    state.append(msg, choices, note, check);
    // Nothing to choose or tick until the first check has drawn a state.
    choices.hidden = true;
    check.hidden = true;
    const err = el('p', 'asv__err');
    err.setAttribute('role', 'alert');
    box.append(state, err);
    const firstField = panel.querySelector('.field');
    if (firstField) panel.insertBefore(box, firstField); else panel.insertBefore(box, panel.querySelector('.modal__actions'));

    // The asset type: the list from Syncro, or a typed name when the list could not be read.
    const typeLabel = typeSelect ? typeSelect.closest('.field') : null;
    let typeInput = null;
    let typeHint = null;
    if (typeLabel) {
      typeInput = el('input');
      typeInput.type = 'text';
      typeInput.id = (typeSelect.id || 'asvType' + n) + 'Name';
      typeInput.maxLength = 100;
      typeInput.autocomplete = 'off';
      typeInput.placeholder = 'For example Computer';
      typeInput.setAttribute('aria-label', 'Asset type');
      typeInput.hidden = true;
      typeHint = el('small', 'asv__hint', 'The list of asset types could not be read from Syncro. Type the name of the asset type exactly as it is in Syncro.');
      typeHint.id = typeInput.id + 'Hint';
      typeHint.hidden = true;
      typeInput.setAttribute('aria-describedby', typeHint.id);
      typeSelect.insertAdjacentElement('afterend', typeInput);
      typeInput.insertAdjacentElement('afterend', typeHint);
    }

    const fields = Array.from(panel.querySelectorAll('.field'));
    // The asset name: when an existing asset will be updated, its own name in Syncro is
    // offered (so a name the shop chose is not replaced by the make and model), unless
    // the technician has typed a name of their own.
    let nameDefault = '';
    let nameTouched = false;
    if (nameInput) nameInput.addEventListener('input', () => { nameTouched = true; });
    let seq = 0;
    let cur = { state: 'checking', same: [], other: 0, picked: '', ticket: null, done: false, saving: false };

    function sel() { return cur.same.find((a) => String(a.id) === cur.picked) || null; }

    function render() {
      const tk = cur.ticket || {};
      const who = tk.customerName || 'this customer';
      const num = tk.number != null && tk.number !== '' ? '#' + tk.number : 'the loaded ticket';
      state.className = 'asv__state';
      choices.hidden = true;
      check.hidden = true;
      note.hidden = true;
      note.textContent = '';
      text.textContent = '';
      if (cur.done) return; // showResult() owns the text
      const s = cur.state;
      const pick = sel();
      if (nameInput && !nameTouched) {
        nameInput.value = ((s === 'same' || s === 'other') && pick && pick.name) ? pick.name : nameDefault;
      }
      const linkTail = (a) => (a && a.linked ? 'It is already on ticket ' + num + '.' : 'It will be linked to ticket ' + num + '.');
      const sameText = (a) => {
        const when = niceDate(a && a.updatedAt);
        text.append('Already in Syncro for ', el('b', null, who), (when ? ', last updated ' + when : '') + '. ' +
          (kind === 'device' ? 'Today’s details will replace the old ones. ' : 'Today’s specification will replace the old one. ') + linkTail(a));
      };
      const newText = () => text.append(This + ' is not in Syncro. It will be added under ', el('b', null, who), ' and linked to ticket ' + num + '.');
      if (s === 'checking') {
        cap.textContent = 'Checking Syncro…';
        text.textContent = 'Looking for this serial number in Syncro.';
      } else if (s === 'new') {
        state.classList.add('asv__state--ok');
        cap.textContent = 'Not in Syncro yet';
        newText();
      } else if (s === 'same') {
        state.classList.add('asv__state--ok');
        cap.textContent = 'Already saved for this customer';
        sameText(pick);
      } else if (s === 'other') {
        state.classList.add('asv__state--warn');
        cap.textContent = 'Under a different customer';
        text.textContent = 'Syncro has this serial number under a different customer. Check in Syncro before saving.';
        if (cur.same.length) {
          note.hidden = false;
          note.textContent = 'It is also saved for this ticket’s customer' + (pick && niceDate(pick.updatedAt) ? ', last updated ' + niceDate(pick.updatedAt) : '') + '. Saving will update that one. ' + linkTail(pick);
        }
        check.hidden = false;
      } else if (s === 'failed') {
        state.classList.add('asv__state--warn');
        cap.textContent = 'Could not check Syncro';
        text.textContent = (cur.why ? cur.why + ' ' : '') + 'The app cannot tell whether this ' + noun + ' is already in Syncro, so creating it could make a duplicate.';
      } else if (s === 'noserial') {
        state.classList.add('asv__state--warn');
        cap.textContent = 'No serial number';
        text.append(This + ' has no usable serial number, so the app cannot check Syncro for it or recognise it next time. It will be added under ', el('b', null, who), ' and linked to ticket ' + num + '.');
      } else if (s === 'blocked') {
        state.classList.add('asv__state--warn');
        cap.textContent = 'The ticket’s customer has changed';
        text.textContent = 'In Syncro, ticket ' + num + ' is now under a different customer from the one in the top bar. Load the ticket again in the top bar, then try again.';
      }
      if (pick && pick.managed && (s === 'same' || s === 'other')) {
        note.hidden = false;
        note.textContent = (note.textContent ? note.textContent + ' ' : '') + 'Your Syncro agent looks after this asset. The app will ask before it changes it.';
      }
      if (cur.same.length > 1 && (s === 'same' || s === 'other')) {
        choices.hidden = false;
        if (!list.childElementCount) buildChoices(num);
      }
      buttons();
    }

    function buildChoices(num) {
      list.textContent = '';
      cur.same.slice(0, 10).forEach((a, i) => {
        const row = el('label', 'asv__choice');
        const r = el('input');
        r.type = 'radio';
        r.name = 'asvPick' + n;
        r.value = String(a.id);
        r.checked = String(a.id) === cur.picked;
        r.addEventListener('change', () => { if (r.checked) { cur.picked = r.value; render(); } });
        const when = niceDate(a.updatedAt);
        const label = el('span', null, (a.name || 'Asset #' + a.id) + (when ? ' · updated ' + when : '') + (a.linked ? ' · on ticket ' + num : '') + (i === 0 ? ' · newest' : ''));
        row.append(r, label);
        list.appendChild(row);
      });
    }

    function plan() {
      if (cur.done || cur.saving) return null;
      const s = cur.state;
      const pick = sel();
      if (s === 'checking' || s === 'blocked') return null;
      if (s === 'other' && !tick.checked) return null;
      if ((s === 'same' || s === 'other') && pick) {
        return { update: true, assetId: pick.id, checkedOther: s === 'other', createUnchecked: false, managed: !!pick.managed };
      }
      if (s === 'same') return null;
      return { update: false, assetId: null, checkedOther: s === 'other', createUnchecked: s === 'failed', managed: false };
    }

    function buttons() {
      const s = cur.state;
      const pick = sel();
      let label = 'Create and link';
      if ((s === 'same' || s === 'other') && pick) label = pick.linked ? 'Update' : 'Update and link';
      else if (s === 'failed') label = 'Create anyway';
      primary.textContent = cur.saving ? 'Saving…' : label;
      primary.hidden = cur.done;
      primary.disabled = cur.saving || !plan();
      const update = (s === 'same' || s === 'other') && !!pick;
      // After saving, the form is done with: only the result and Close stay.
      for (const f of fields) f.hidden = cur.done || (f === typeLabel && update);
      if (cancel) cancel.textContent = cur.done ? 'Close' : cancelLabel;
    }

    tick.addEventListener('change', buttons);

    return {
      // Start the check for this ticket and serial number. Shows "Checking Syncro…" at once.
      open(ticket, serial) {
        const my = ++seq;
        cur = { state: 'checking', same: [], other: 0, picked: '', ticket: ticket ? Object.assign({}, ticket) : null, done: false, saving: false, why: '' };
        tick.checked = false;
        nameDefault = nameInput ? nameInput.value : '';
        nameTouched = false;
        list.textContent = '';
        err.textContent = '';
        render();
        const tid = ticket && ticket.id;
        const ask = window.syncro && window.syncro.findAssets;
        const p = ask ? Promise.resolve().then(() => ask({ ticketId: tid, serial: String(serial == null ? '' : serial) })) : Promise.resolve({ ok: false, error: 'This copy of the app cannot check Syncro first.' });
        return p.then((res) => {
          if (my !== seq) return;
          const now = window.activeTicket && window.activeTicket.get();
          if (!now || String(now.id) !== String(tid)) return; // the dialog is closed when the ticket changes
          if (!res || !res.ok) { cur.state = 'failed'; cur.why = (res && res.error) || 'Syncro did not answer.'; render(); return; }
          const d = res.data || {};
          if (!d.serialKnown) { cur.state = 'noserial'; render(); return; }
          if (d.ticketCustomerId != null && ticket && String(d.ticketCustomerId) !== String(ticket.customerId)) { cur.state = 'blocked'; render(); return; }
          cur.same = Array.isArray(d.sameCustomer) ? d.sameCustomer.filter((a) => a && /^\d{1,12}$/.test(String(a.id))) : [];
          cur.same.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
          cur.other = Number(d.otherCustomerCount) || 0;
          cur.picked = cur.same.length ? String(cur.same[0].id) : '';
          cur.state = cur.other > 0 ? 'other' : (cur.same.length ? 'same' : 'new');
          render();
        }).catch(() => {
          if (my !== seq) return;
          cur.state = 'failed'; cur.why = 'Syncro could not be checked.'; render();
        });
      },
      close() { seq++; cur.saving = false; },
      // Which opening of the dialog this is. A save that finishes after the dialog was
      // closed (or closed and opened again) must not write its result into it.
      session: () => seq,
      plan,
      // Fill the asset type list, or switch to a typed name when the list could not be read.
      setTypes(types) {
        if (!typeSelect) return;
        const typed = !Array.isArray(types);
        typeSelect.textContent = '';
        if (!typed) {
          for (const t of types) {
            const op = document.createElement('option');
            op.value = String(t.id);
            op.textContent = t.name;
            typeSelect.appendChild(op);
          }
        }
        typeSelect.hidden = typed;
        if (typeInput) { typeInput.hidden = !typed; typeInput.value = ''; }
        if (typeHint) typeHint.hidden = !typed;
      },
      // { assetTypeId } or { assetTypeName }, or null when nothing usable is chosen.
      typeChoice() {
        if (typeInput && !typeInput.hidden) {
          const v = typeInput.value.trim();
          return v ? { assetTypeName: v.slice(0, 100) } : null;
        }
        const id = parseInt(typeSelect && typeSelect.value, 10);
        return id > 0 ? { assetTypeId: id } : null;
      },
      focusType() { try { (typeInput && !typeInput.hidden ? typeInput : typeSelect).focus(); } catch { /* ignore */ } },
      saving(on) { cur.saving = !!on; if (on) err.textContent = ''; buttons(); },
      showError(t) { err.textContent = String(t || ''); },
      // After a save: say whether it was created or updated, and whether it is on the ticket.
      showResult(d) {
        const r = d || {};
        cur.done = true;
        cur.saving = false;
        render();
        state.className = 'asv__state ' + (r.linked && !r.warning ? 'asv__state--ok' : 'asv__state--warn');
        cap.textContent = r.updated ? 'Updated in Syncro' : 'Saved to Syncro';
        const t = resultText(r, cur.ticket);
        text.textContent = t;
        if (r.warning) { note.hidden = false; note.textContent = String(r.warning); }
        err.textContent = '';
        buttons();
        if (cancel) { try { cancel.focus(); } catch { /* ignore */ } }
        return t;
      },
      state: () => cur.state,
    };
  }

  // PC Builder's Customer view: the customer is looking, so no result toast names a
  // customer or a ticket (the dialogs themselves are hidden there by styles.css).
  function quiet() {
    const p = document.getElementById('panel-pcbuilder');
    return (window.tmPresent ? window.tmPresent.on() : !!(p && !p.hidden && p.getAttribute('data-view') === 'customer'));
  }

  window.tmAssetSave = Object.freeze({ attach, niceDate, resultText, quiet });
})();
