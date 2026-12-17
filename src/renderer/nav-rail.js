'use strict';

// Collapsible left-hand menu.
// - The top-bar button (or Ctrl+B) switches between the full menu and a strip of
//   icons. The choice is remembered on this PC.
// - Windows narrower than 1100px drop to icons by themselves without changing the
//   saved choice; the button can still open the full menu for the moment.
// - In icons-only mode each item keeps its name for screen readers, and a small
//   label appears beside the icon on hover or keyboard focus.
// - PC Builder's Customer view hides the menu completely (done in CSS with :has,
//   so it follows the panel's own state with no coupling here).
document.addEventListener('DOMContentLoaded', () => {
  const body = document.body;
  const btn = document.getElementById('navToggle');
  const sidebar = document.querySelector('.sidebar');
  if (!btn || !sidebar) return;

  const KEY = 'tmNavRail';
  const narrowMq = window.matchMedia('(max-width: 1099px)');
  let pref = 'full';
  try { if (localStorage.getItem(KEY) === 'rail') pref = 'rail'; } catch (e) { /* ignore */ }
  let override = null; // a one-off choice made while the window is narrow

  // Wrap each item's label text so it can be hidden visually but still read out.
  sidebar.querySelectorAll('.tab').forEach((tab) => {
    Array.from(tab.childNodes).forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE && n.textContent.trim()) {
        const s = document.createElement('span');
        s.className = 'tab__text';
        s.textContent = n.textContent.trim();
        tab.replaceChild(s, n);
      }
    });
  });

  const labels = Array.from(sidebar.querySelectorAll('.nav-label'));

  function effective() { return override || (narrowMq.matches ? 'rail' : pref); }

  let wasRail = null;
  function apply() {
    const rail = effective() === 'rail';
    const focusedLabel = rail && labels.includes(document.activeElement) ? document.activeElement : null;
    body.classList.toggle('nav-rail', rail);
    // Moving to icons-only while a group name has keyboard focus: move focus to
    // that group's first item (now showing even if the group was collapsed),
    // since the group name turns into a line.
    if (focusedLabel) {
      const next = focusedLabel.nextElementSibling;
      (next && next.classList.contains('tab') ? next : btn).focus();
    }
    // A fixed name plus a pressed state, so screen readers announce it once.
    btn.setAttribute('aria-pressed', String(!rail));
    btn.title = (rail ? 'Expand menu' : 'Collapse menu') + ' (Ctrl+B)';
    // Group names become thin lines in icons-only mode, so they stop being
    // focusable buttons there (every item in the group is shown instead).
    labels.forEach((l) => {
      if (rail) { l.setAttribute('tabindex', '-1'); l.setAttribute('aria-hidden', 'true'); }
      else { l.setAttribute('tabindex', '0'); l.removeAttribute('aria-hidden'); }
    });
    if (!rail) {
      hideTip();
      // Coming back from icons-only, which shows every item and leaves collapsed
      // groups alone: make sure the open section's group is showing again.
      if (wasRail && window.tmNavExpandActive) window.tmNavExpandActive();
    }
    wasRail = rail;
  }

  function toggle() {
    const next = effective() === 'rail' ? 'full' : 'rail';
    if (narrowMq.matches) {
      override = next;
    } else {
      pref = next; override = null;
      try { localStorage.setItem(KEY, pref); } catch (e) { /* ignore */ }
    }
    apply();
  }

  btn.addEventListener('click', toggle);
  const modalOpen = () => Array.from(document.querySelectorAll('[aria-modal="true"]')).some((m) => m.getClientRects().length > 0);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hideTip(); return; }
    if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    if (e.key !== 'b' && e.key !== 'B') return;
    if (e.target && e.target.isContentEditable) return;
    // No shortcut while the menu is hidden for a customer, or a dialog is open.
    if (getComputedStyle(sidebar).display === 'none' || modalOpen()) return;
    e.preventDefault();
    if (!e.repeat) toggle();
  });
  const onNarrow = () => { override = null; apply(); };
  if (narrowMq.addEventListener) narrowMq.addEventListener('change', onNarrow); else narrowMq.addListener(onNarrow);

  // Name label beside an icon. It lives on <body> with fixed positioning because
  // the menu scrolls, which would clip anything placed inside it.
  const tip = document.createElement('div');
  tip.className = 'nav-tip';
  tip.setAttribute('aria-hidden', 'true');
  tip.hidden = true;
  body.appendChild(tip);
  function showTip(tab) {
    if (!body.classList.contains('nav-rail')) return;
    const t = tab.querySelector('.tab__text');
    if (!t) return;
    tip.textContent = t.textContent;
    tip.hidden = false;
    const r = tab.getBoundingClientRect();
    tip.style.left = Math.round(r.right + 10) + 'px';
    tip.style.top = Math.round(r.top + r.height / 2) + 'px';
  }
  function hideTip() { tip.hidden = true; }
  // Focus shows the label only when it came from the keyboard: a clicked
  // button keeps focus, and that must not pin the label on screen.
  const kbFocus = (tab) => { try { return tab.matches(':focus-visible'); } catch (e) { return false; } };
  sidebar.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('mouseenter', () => showTip(tab));
    tab.addEventListener('mouseleave', () => { if (!(document.activeElement === tab && kbFocus(tab))) hideTip(); });
    tab.addEventListener('focus', () => { if (kbFocus(tab)) showTip(tab); });
    tab.addEventListener('blur', hideTip);
    tab.addEventListener('click', hideTip);
  });
  sidebar.addEventListener('scroll', hideTip, { passive: true });
  window.addEventListener('resize', hideTip);

  // "Back to tech view" in the top bar while PC Builder shows Customer view.
  const back = document.getElementById('presentBack');
  if (back) back.addEventListener('click', () => {
    // present.js handles every customer view (Group C); this is the fallback.
    if (window.tmPresent) return;
    const t = document.getElementById('pcbViewTech');
    // This button disappears once Tech view is back, so focus moves to the
    // PC Builder's own Tech view button rather than being lost.
    if (t) { t.click(); t.focus(); }
  });

  apply();
});
