'use strict';

// Shared in-app prompt/confirm dialogs. Electron blocks the native
// window.prompt() entirely (it returns null), and native confirm() looks
// foreign, so these render as styled, accessible modals and return a Promise.
//
//   const v = await window.tmPrompt({ title, message, value, placeholder, password });
//     → resolves the entered string, or null if cancelled.
//   const ok = await window.tmConfirm({ title, message, danger });
//     → resolves true / false. Cancel has the focus when it opens, so a held
//       or repeated Enter can never confirm by accident. (focusCancel: true is
//       still accepted; it is now the default for every question.)
//     items: [{ title, detail }] lists exactly what the question acts on (for
//       a delete, every folder that goes), and note: adds a line under it.
//     checks: [{ label, checked, disabled, hint, detail }] adds a tick box
//       under the message for each one. When the question closes, each one's
//       `checked` says whether it was ticked. `disabled` greys it out (it
//       cannot be ticked); `hint` adds a short line under its label saying
//       why. A check with `detail` shows its label in bold with the detail on
//       a dim line under it.
//     deleteStyle: true draws OK as the red Delete button (for a confirm that
//       deletes something, as the approved Group C drawings show).
//     okLabelFor(checks): called whenever a box changes; returns the OK
//       button's text, or '' to turn OK off until something else is ticked.
//
// The app's other modal dialogs (the ones written into index.html) share the
// same keyboard rules through window.tmModal: Tab stays inside the dialog,
// Escape closes it, focus starts on the first field or Cancel and goes back to
// where it was afterwards.
//   window.tmModal.attach(overlayEl, onClose)   once, for a dialog shown and
//     hidden with its `hidden` attribute. Leave onClose out when the dialog
//     already handles Escape itself.
//   const release = window.tmModal.trap(overlayEl, onClose)   for a dialog that
//     is built and removed each time; call release() just before removing it.
(function () {
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---------- shared keyboard rules for modal dialogs ----------
  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
  const openModals = [];   // { overlay, onClose, prevFocus }, the one on top last
  let lastOutside = null;  // the last thing focused that was not inside a dialog

  const panelOf = (overlay) => overlay.querySelector('.modal__panel') || overlay;
  const onScreen = (n) => !!n && n.isConnected && !n.disabled && n.getClientRects().length > 0;
  // Only what Tab can actually land on (a control with tabindex="-1" is skipped by Tab).
  const focusables = (overlay) => Array.from(panelOf(overlay).querySelectorAll(FOCUSABLE)).filter((n) => onScreen(n) && n.tabIndex >= 0);
  const dialogOf = (n) => (n && n.closest ? n.closest('.modal, [aria-modal="true"]') : null);
  // True while a dialog other than `closing` is on screen.
  const dialogShowing = (closing) => Array.from(document.querySelectorAll('.modal, [aria-modal="true"]'))
    .some((d) => d !== closing && !(closing && closing.contains(d)) && d.getClientRects().length > 0);
  // Where focus should go back to: the given element if it can still take it.
  // If it cannot (removed, hidden or disabled while the dialog was open), focus
  // goes into the dialog that is still open underneath, or, when no dialog is
  // open, to the last control used on the page. It is never dropped onto the
  // page behind an open dialog: Enter or Space there would press a button the
  // user cannot see.
  function focusBack(target, closing) {
    let t = onScreen(target) ? target : null;
    if (!t) {
      const top = openModals[openModals.length - 1];
      if (top && top.overlay !== closing && !top.overlay.hidden && top.overlay.isConnected) t = focusables(top.overlay)[0] || null;
      else if (!dialogShowing(closing) && onScreen(lastOutside)) t = lastOutside;
    }
    if (t && typeof t.focus === 'function') { try { t.focus(); } catch { /* ignore */ } }
  }
  document.addEventListener('focusin', (e) => { if (!dialogOf(e.target)) lastOutside = e.target; }, true);

  function modalShown(overlay, onClose) {
    if (openModals.some((m) => m.overlay === overlay)) return;
    const ae = document.activeElement;
    // Opened from inside another dialog: focus goes back into that dialog afterwards.
    openModals.push({ overlay, onClose, prevFocus: ae && ae !== document.body && !overlay.contains(ae) ? ae : lastOutside });
    if (panelOf(overlay).contains(ae)) return;   // the dialog's own code already chose a field
    if (document.getElementById('tmPromptModal')) return;   // a question is open on top: leave the focus in it
    const nodes = focusables(overlay);
    const field = nodes.find((n) => /^(INPUT|SELECT|TEXTAREA)$/.test(n.tagName));
    const cancel = nodes.find((n) => n.tagName === 'BUTTON' && n.classList.contains('btn--ghost') && n.closest('.modal__actions'));
    const first = field || cancel || nodes[0];
    if (first) { try { first.focus(); } catch { /* ignore */ } }
  }
  function modalHidden(overlay) {
    const i = openModals.findIndex((m) => m.overlay === overlay);
    if (i < 0) return;
    const m = openModals.splice(i, 1)[0];
    const ae = document.activeElement;
    // Leave focus alone if the page has already moved it somewhere else on purpose.
    if (ae && ae !== document.body && !overlay.contains(ae)) return;
    focusBack(m.prevFocus, overlay);
  }
  document.addEventListener('keydown', (e) => {
    if ((e.key !== 'Escape' && e.key !== 'Tab') || !openModals.length) return;
    if (document.getElementById('tmPromptModal')) return;   // a prompt on top handles its own keys
    const m = openModals[openModals.length - 1];
    if (m.overlay.hidden || !m.overlay.isConnected) { modalHidden(m.overlay); return; }
    const ae = document.activeElement;
    const host = dialogOf(ae);
    if (host && !m.overlay.contains(host) && !host.contains(m.overlay)) return;   // another dialog is in front
    if (e.key === 'Escape') {
      if (!m.onClose) return;
      e.preventDefault(); e.stopPropagation(); m.onClose();
      return;
    }
    const nodes = focusables(m.overlay);
    if (!nodes.length) { e.preventDefault(); return; }
    const first = nodes[0], last = nodes[nodes.length - 1];
    const inside = panelOf(m.overlay).contains(ae);
    if (e.shiftKey && (ae === first || !inside)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (ae === last || !inside)) { e.preventDefault(); first.focus(); }
  }, true);

  window.tmModal = {
    attach(overlay, onClose) {
      if (!overlay || overlay.tmModalAttached) return;
      overlay.tmModalAttached = true;
      const sync = () => { if (overlay.hidden) modalHidden(overlay); else modalShown(overlay, onClose); };
      new MutationObserver(sync).observe(overlay, { attributes: true, attributeFilter: ['hidden'] });
      if (!overlay.hidden) sync();
    },
    trap(overlay, onClose) {
      if (!overlay) return () => {};
      modalShown(overlay, onClose);
      return () => modalHidden(overlay);
    },
  };

  function openModal(opts) {
    const o = opts || {};
    const isConfirm = o.kind === 'confirm';
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const overlay = el('div', 'modal'); overlay.id = 'tmPromptModal';
      const panel = el('div', 'modal__panel');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');

      const titleEl = el('h2', null, o.title || (isConfirm ? 'Please confirm' : 'Enter a value'));
      titleEl.id = 'tmPromptTitle';
      panel.setAttribute('aria-labelledby', 'tmPromptTitle');
      panel.appendChild(titleEl);

      if (o.message) panel.appendChild(el('p', 'muted tmprompt-msg', o.message));

      // A confirm can list exactly what it acts on (items: [{ title, detail }])
      // and add a line under the list (note). Always set as text.
      if (isConfirm && Array.isArray(o.items) && o.items.length) {
        const ul = el('ul', 'tmprompt-items');
        for (const it of o.items) {
          if (!it || !it.title) continue;
          const li = el('li');
          li.appendChild(el('span', 'tmprompt-items__title', String(it.title)));
          if (it.detail) li.appendChild(el('span', 'tmprompt-items__detail', String(it.detail)));
          ul.appendChild(li);
        }
        panel.appendChild(ul);
      }
      if (isConfirm && o.note) panel.appendChild(el('p', 'muted tmprompt-note', String(o.note)));

      const boxes = [];
      let hintN = 0;
      for (const c of (isConfirm && Array.isArray(o.checks) ? o.checks : [])) {
        if (!c || !c.label) continue;
        const row = el('label', 'drv-auto' + (c.disabled ? ' drv-auto--off' : '') + (c.detail ? ' tmprompt-check' : ''));
        const box = el('input');
        box.type = 'checkbox';
        box.disabled = !!c.disabled;
        box.checked = !c.disabled && !!c.checked;
        let text;
        if (c.detail) {
          text = el('span', 'tmprompt-check__text');
          text.append(el('strong', null, String(c.label)), el('span', 'tmprompt-check__detail', String(c.detail)));
        } else {
          text = el('span', null, String(c.label));
        }
        if (c.hint) {
          const hint = el('span', 'tmprompt-hint', String(c.hint));
          hint.id = 'tmPromptHint' + (++hintN);
          // Read once, as the box's description, not a second time as part of
          // its name (the hint sits inside the label so it shows under it).
          hint.setAttribute('aria-hidden', 'true');
          box.setAttribute('aria-describedby', hint.id);
          text.appendChild(hint);
        }
        row.append(box, text);
        panel.appendChild(row);
        boxes.push({ c, box });
      }

      let input = null;
      if (!isConfirm) {
        input = el('input', 'logs-search tmprompt-input');
        input.type = o.password ? 'password' : 'text';
        if (o.value != null) input.value = String(o.value);
        if (o.placeholder) input.placeholder = o.placeholder;
        input.setAttribute('aria-label', o.title || 'Value');
        panel.appendChild(input);
      }

      const foot = el('div', 'modal__actions');
      const cancel = el('button', 'btn btn--ghost', o.cancelLabel || 'Cancel');
      cancel.type = 'button';
      const ok = el('button', 'btn btn--primary' + (o.danger ? ' btn--danger' : '') + (o.deleteStyle ? ' btn--destroy' : ''), o.okLabel || 'OK');
      ok.type = 'button';
      foot.append(cancel, ok);
      panel.appendChild(foot);
      // The OK text can follow the ticks ("Add 3 steps"); '' turns OK off.
      if (isConfirm && typeof o.okLabelFor === 'function' && boxes.length) {
        const sync = () => {
          let label = '';
          try { label = o.okLabelFor(boxes.map((b) => Object.assign({}, b.c, { checked: b.box.checked }))); } catch { label = ''; }
          ok.textContent = label || o.okLabel || 'OK';
          ok.disabled = !label;
        };
        for (const b of boxes) b.box.addEventListener('change', sync);
        sync();
      }
      overlay.appendChild(panel);

      let keydown = null;
      function close(result) {
        for (const b of boxes) b.c.checked = b.box.checked;
        if (keydown) document.removeEventListener('keydown', keydown, true);
        overlay.remove();
        focusBack(prevFocus);
        resolve(result);
      }
      const cancelVal = isConfirm ? false : null;
      ok.addEventListener('click', () => { if (!ok.disabled) close(isConfirm ? true : input.value); });
      cancel.addEventListener('click', () => close(cancelVal));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(cancelVal); });

      keydown = (e) => {
        // Escape closes this prompt only, not a dialog that is open underneath it.
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(cancelVal); return; }
        // A held Enter (key repeat from the button that opened the prompt) does not submit it.
        if (e.key === 'Enter' && input && document.activeElement === input) { e.preventDefault(); if (!e.repeat) close(input.value); return; }
        if (e.key !== 'Tab') return;
        const nodes = Array.from(panel.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])'))
          .filter((n) => !n.disabled && n.offsetParent !== null);
        if (!nodes.length) return;
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      document.addEventListener('keydown', keydown, true);

      document.body.appendChild(overlay);
      // A question starts on Cancel: Enter on a focused button presses it, so
      // starting on OK would let a held or repeated Enter confirm the action.
      setTimeout(() => { try { (input || ((isConfirm || o.focusCancel) ? cancel : ok)).focus(); if (input) input.select(); } catch { /* ignore */ } }, 20);
    });
  }

  window.tmPrompt = function (opts) {
    if (typeof opts === 'string') opts = { message: opts };
    return openModal(Object.assign({ kind: 'prompt' }, opts));
  };
  window.tmConfirm = function (opts) {
    if (typeof opts === 'string') opts = { message: opts };
    return openModal(Object.assign({ kind: 'confirm' }, opts));
  };

  // Copy to clipboard that works from file://. The app denies the clipboard
  // permission, so navigator.clipboard.writeText throws NotAllowedError; fall
  // back to a hidden-textarea execCommand('copy'), which needs no permission.
  // Returns a Promise<boolean>.
  window.tmCopy = async function (text) {
    const s = String(text == null ? '' : text);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(s);
        return true;
      }
    } catch { /* denied on file:// — fall back */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch { return false; }
  };
})();
