'use strict';

// One switch for every customer view (Group C, screens 27 and 28).
//
// PC Builder's Customer view, and "Show customer" on the Overview and on the
// Customer report, all set body[data-present="customer"]. styles.css keys every
// hiding rule on that one attribute, so a technician-only control cannot be
// missed in one of the three, and every script asks window.tmPresent.on()
// before it sends, posts, looks up or shows anything for the technician.
//
//   tmPresent.on()                  is a customer view on screen?
//   tmPresent.set(true, from, el)   Show customer from 'overview' or 'report'
//   tmPresent.leave()               back to tech view (Esc and the top-bar button)
//   tmPresent.onChange(cb)          cb(on) when it changes; returns an unsubscribe
//
// Nothing is stored: the mode ends when the app closes.
(function () {
  let own = '';        // 'overview' | 'report' while Show customer is on
  let opener = null;   // the control focus goes back to
  let last = false;
  const subs = [];
  const PANELS = { overview: 'panel-overview', report: 'panel-report' };

  function pcb() {
    const p = document.getElementById('panel-pcbuilder');
    return !!(p && !p.hidden && p.getAttribute('data-view') === 'customer');
  }
  function on() { return !!own || pcb(); }

  function sync() {
    const b = document.body;
    if (!b) return;
    // Show customer belongs to one tab: if that tab goes, so does the mode.
    if (own) { const p = document.getElementById(PANELS[own]); if (!p || p.hidden) { own = ''; opener = null; } }
    const want = on();
    if (want) b.dataset.present = 'customer'; else delete b.dataset.present;
    if (own) b.dataset.presentFrom = own; else delete b.dataset.presentFrom;
    if (want === last) return;
    last = want;
    if (want) {
      // A technician message from a moment ago goes, and new ones are hidden (styles.css).
      const t = document.getElementById('toast');
      if (t) { t.className = 'toast'; t.textContent = ''; }
    }
    for (const cb of subs.slice()) { try { cb(want); } catch { /* one listener cannot break the others */ } }
  }

  function set(v, from, el) {
    if (v) {
      if (!Object.prototype.hasOwnProperty.call(PANELS, from)) return false;
      own = from;
      opener = el || null;
    } else { own = ''; }
    sync();
    if (v && own) {
      // Focus goes to the way back, so a keyboard user is not left on a hidden button.
      const back = document.getElementById('presentBack');
      if (back) { try { back.focus(); } catch { /* ignore */ } }
    }
    return on();
  }

  function leave() {
    if (own) {
      const back = opener;
      own = ''; opener = null;
      sync();
      if (back && back.isConnected && back.offsetParent !== null) { try { back.focus(); } catch { /* ignore */ } }
      return;
    }
    if (pcb()) {
      // PC Builder's own Tech view button: it redraws the builder and keeps its rules.
      const t = document.getElementById('pcbViewTech');
      if (t) { t.click(); try { t.focus(); } catch { /* ignore */ } }
    }
  }

  window.tmPresent = Object.freeze({
    on,
    set: (v, from, el) => set(!!v, from, el),
    leave,
    from: () => own || (pcb() ? 'pcbuilder' : ''),
    onChange: (cb) => { if (typeof cb !== 'function') return () => {}; subs.push(cb); return () => { const i = subs.indexOf(cb); if (i >= 0) subs.splice(i, 1); }; },
  });

  window.addEventListener('DOMContentLoaded', () => {
    // PC Builder sets data-view itself; keep the one switch in step with it, and
    // end Show customer if its tab is hidden.
    const mo = new MutationObserver(sync);
    for (const id of ['panel-pcbuilder', 'panel-overview', 'panel-report']) {
      const p = document.getElementById(id);
      if (p) mo.observe(p, { attributes: true, attributeFilter: ['hidden', 'data-view'] });
    }
    const back = document.getElementById('presentBack');
    if (back) back.addEventListener('click', () => leave());
    // Esc leaves all three customer views. A dialog or zoom that handles Esc itself wins.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !on()) return;
      if (document.getElementById('tmPromptModal')) return;
      e.preventDefault();
      leave();
    });
    sync();
  });
})();
