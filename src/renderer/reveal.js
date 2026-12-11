'use strict';

// Show/hide button (eye) for every password box in the app, including ones
// added later (PC Builder key card, pop-up prompts). It only flips the input
// between type=password and type=text; nothing is stored or sent anywhere.
(function () {
  function icon(name) { return window.TMIcon ? window.TMIcon(name, 'tm-ico--sm') : document.createTextNode(name === 'eye' ? 'Show' : 'Hide'); }
  function setState(input, btn, shown) {
    input.type = shown ? 'text' : 'password';
    btn.textContent = '';
    btn.appendChild(icon(shown ? 'eyeOff' : 'eye'));
    btn.setAttribute('aria-pressed', String(shown));
    const what = (input.getAttribute('aria-label') || (input.labels && input.labels[0] && input.labels[0].textContent) || '').replace(/\s+/g, ' ').trim();
    const label = (shown ? 'Hide ' : 'Show ') + (what ? what.toLowerCase() : 'what you typed');
    btn.setAttribute('aria-label', label); btn.title = label;
  }
  function enhance(input) {
    if (!input || input.dataset.reveal || input.type !== 'password') return;
    input.dataset.reveal = '1';
    const wrap = document.createElement('span'); wrap.className = 'pw-reveal';
    input.parentNode.insertBefore(wrap, input); wrap.appendChild(input);
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'pw-reveal__btn';
    wrap.appendChild(btn);
    setState(input, btn, false);
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret in the box
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); setState(input, btn, input.type === 'password'); });
    // Hide again once the box is emptied (e.g. after Save clears it).
    input.addEventListener('blur', () => { if (!input.value && input.type === 'text') setState(input, btn, false); });
  }
  function scan(root) { (root.querySelectorAll ? root.querySelectorAll('input[type="password"]') : []).forEach(enhance); }
  function init() {
    scan(document);
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'INPUT') enhance(n); else scan(n);
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  // Put a box back to hidden (call after code clears a saved secret).
  function hide(input) {
    if (!input || !input.dataset.reveal) return;
    const btn = input.parentNode && input.parentNode.querySelector('.pw-reveal__btn');
    if (btn) setState(input, btn, false);
  }
  window.TMReveal = { enhance, hide };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
