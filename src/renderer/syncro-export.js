'use strict';

// Shared helper so every diagnostic tab can post its findings to the active
// Syncro ticket as a private note. Uses the app's own Syncro token (Settings).
(function () {
  function toast(msg, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3600);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  window.tmEsc = esc;

  // A post on its way, per button (or, when no button is passed, per note: the same
  // subject and text), so a second press while the first is still going does not post
  // the same note twice. A different note with no button is never held back.
  const sendingBtns = new WeakSet();
  const sendingNotes = new Set();

  function customerView() {
    return (window.tmPresent ? window.tmPresent.on() : !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]'));
  }

  // subject: ticket comment subject; html: comment body (HTML)
  // Resolves to { ok: true } when Syncro accepted the note, or { ok: false } when it
  // was refused, failed, cancelled at the wrong-customer question, or not sent at all
  // (no ticket, nothing to send, or the same button's post, or the same note, already
  // on its way: busy: true).
  // Callers that ignore the result still get the same messages as before.
  window.tmSyncroPost = async function (btn, subject, html) {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t) { toast('Load a ticket in the top bar first.', 'error'); return { ok: false }; }
    if (!html) { toast('Nothing to send yet — run this tab first.', 'error'); return { ok: false }; }
    const key = String(subject == null ? '' : subject) + '\n' + String(html);
    if (btn ? sendingBtns.has(btn) : sendingNotes.has(key)) return { ok: false, busy: true };
    if (btn) sendingBtns.add(btn); else sendingNotes.add(key);
    try {
      // Wrong-customer fail-safe (thispc-ui.js): asks first while the amber warning is showing.
      if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Send this to the ticket'))) return { ok: false, cancelled: true };
      const label = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
      try {
        const res = await window.syncro.postNote({ ticketId: t.id, subject, body: html, hidden: true });
        // PC Builder's Customer view is on the screen the customer is looking at: no
        // ticket number or Syncro error text there. Checked when each toast is shown.
        if (res && res.ok) { toast(customerView() ? 'Saved.' : 'Posted to ticket #' + t.number + ' as a private note.'); return { ok: true }; }
        toast(customerView() ? 'Could not save. The technician will check.' : 'Syncro: ' + ((res && res.message) || 'failed'), 'error');
        return { ok: false };
      } catch (e) {
        toast(customerView() ? 'Could not save. The technician will check.' : 'Syncro error: ' + ((e && e.message) || e), 'error');
        return { ok: false };
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = label; }
      }
    } finally {
      if (btn) sendingBtns.delete(btn); else sendingNotes.delete(key);
    }
  };

  // Post the on-screen results of a panel to the ticket. `target` is a CSS
  // selector (comma-separated allowed) for the panel's results container(s).
  // Only *visible* text is captured — innerText skips hidden sub-tabs — so one
  // button covers a panel with several sub-tabs. No results yet → the usual
  // "run this tab first" message.
  window.tmSyncroPostEl = function (btn, subject, target) {
    let nodes = [];
    try { nodes = target ? Array.from(document.querySelectorAll(target)) : []; } catch (e) { nodes = []; }
    const parts = [];
    for (const n of nodes) {
      if (!n) continue;
      const t = (n.innerText || '').replace(/ /g, ' ').trim();
      if (t) parts.push(t);
    }
    let text = parts.join('\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return window.tmSyncroPost(btn, subject, '');
    let truncated = false;
    if (text.length > 20000) { text = text.slice(0, 20000); truncated = true; }
    let html = '<pre style="font-family:Consolas,\'Courier New\',monospace;white-space:pre-wrap;font-size:12px;line-height:1.4">' + esc(text) + '</pre>';
    if (truncated) html += '<p><em>(truncated — open TM Toolset for the full results)</em></p>';
    return window.tmSyncroPost(btn, subject, html);
  };

  // Declarative wiring: any button with data-syncro-target posts that target's
  // on-screen text to the active ticket; data-syncro-subject sets the note
  // subject. Lets a page add "Send to Syncro" with HTML alone (no module code).
  window.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-syncro-target]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        window.tmSyncroPostEl(btn, btn.getAttribute('data-syncro-subject') || 'TM Toolset', btn.getAttribute('data-syncro-target'));
      });
    });
  });
})();
