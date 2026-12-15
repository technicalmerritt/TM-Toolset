'use strict';

// Shared in-app prompt/confirm dialogs. Electron blocks the native
// window.prompt() entirely (it returns null), and native confirm() looks
// foreign, so these render as styled, accessible modals and return a Promise.
//
//   const v = await window.tmPrompt({ title, message, value, placeholder, password });
//     → resolves the entered string, or null if cancelled.
//   const ok = await window.tmConfirm({ title, message, danger });
//     → resolves true / false.
//     focusCancel: true puts the keyboard on Cancel, for questions where Enter must not mean yes.
(function () {
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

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
      const ok = el('button', 'btn btn--primary' + (o.danger ? ' btn--danger' : ''), o.okLabel || 'OK');
      ok.type = 'button';
      foot.append(cancel, ok);
      panel.appendChild(foot);
      overlay.appendChild(panel);

      let keydown = null;
      function close(result) {
        if (keydown) document.removeEventListener('keydown', keydown, true);
        overlay.remove();
        if (prevFocus && typeof prevFocus.focus === 'function') { try { prevFocus.focus(); } catch { /* ignore */ } }
        resolve(result);
      }
      const cancelVal = isConfirm ? false : null;
      ok.addEventListener('click', () => close(isConfirm ? true : input.value));
      cancel.addEventListener('click', () => close(cancelVal));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(cancelVal); });

      keydown = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(cancelVal); return; }
        if (e.key === 'Enter' && input && document.activeElement === input) { e.preventDefault(); close(input.value); return; }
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
      setTimeout(() => { try { (input || (o.focusCancel ? cancel : ok)).focus(); if (input) input.select(); } catch { /* ignore */ } }, 20);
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
