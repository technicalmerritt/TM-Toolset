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

  // subject: ticket comment subject; html: comment body (HTML)
  window.tmSyncroPost = async function (btn, subject, html) {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t) { toast('Load a ticket in the top bar first.', 'error'); return; }
    if (!html) { toast('Nothing to send yet — run this tab first.', 'error'); return; }
    // Wrong-customer fail-safe (thispc-ui.js): asks first while the amber warning is showing.
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Send this to the ticket'))) return;
    const label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    try {
      const res = await window.syncro.postNote({ ticketId: t.id, subject, body: html, hidden: true });
      if (res && res.ok) toast('Posted to ticket #' + t.number + ' as a private note.');
      else toast('Syncro: ' + ((res && res.message) || 'failed'), 'error');
    } catch (e) {
      toast('Syncro error: ' + ((e && e.message) || e), 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = label; }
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
    if (!text) { window.tmSyncroPost(btn, subject, ''); return; }
    let truncated = false;
    if (text.length > 20000) { text = text.slice(0, 20000); truncated = true; }
    let html = '<pre style="font-family:Consolas,\'Courier New\',monospace;white-space:pre-wrap;font-size:12px;line-height:1.4">' + esc(text) + '</pre>';
    if (truncated) html += '<p><em>(truncated — open TM Toolset for the full results)</em></p>';
    window.tmSyncroPost(btn, subject, html);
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
