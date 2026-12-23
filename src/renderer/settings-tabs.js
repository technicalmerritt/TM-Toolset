'use strict';

// Settings sub-tabs: General, Syncro & Emsisoft, Claude, Supplier accounts, Branding,
// Feeds, Data on this stick. Each card carries data-sgroup; only the chosen group is shown. The
// last sub-tab is remembered (per machine, convenience only). Other tabs jump
// here with window.tmSettingsGo(group, focusSelector).
(function () {
  const KEY = 'tmSettingsSub';
  const GROUPS = ['general', 'connections', 'claude', 'suppliers', 'branding', 'feeds', 'stick'];
  let nav = null;

  function show(group) {
    if (!nav) return;
    if (GROUPS.indexOf(group) < 0) group = 'general';
    nav.querySelectorAll('.subtab').forEach((b) => { const on = b.dataset.ssub === group; b.classList.toggle('subtab--active', on); b.setAttribute('aria-pressed', String(on)); });
    document.querySelectorAll('#panel-settings [data-sgroup]').forEach((c) => { c.hidden = c.dataset.sgroup !== group; });
    try { localStorage.setItem(KEY, group); } catch (e) { /* ignore */ }
  }

  window.tmSettingsGo = function (group, focusSel) {
    const tab = document.querySelector('.tab[data-tab="settings"]');
    if (tab) tab.click();
    show(group);
    setTimeout(() => {
      const panel = document.getElementById('panel-settings');
      if (panel && panel.scrollIntoView) panel.scrollIntoView({ block: 'start' });
      const f = focusSel && document.querySelector(focusSel);
      if (f && !f.closest('[hidden]')) f.focus({ preventScroll: true });
    }, 60);
  };

  function init() {
    nav = document.getElementById('settingsSub');
    if (!nav) return;
    nav.querySelectorAll('.subtab').forEach((b) => b.addEventListener('click', () => show(b.dataset.ssub)));
    let last = 'general';
    try { last = localStorage.getItem(KEY) || 'general'; } catch (e) { /* ignore */ }
    show(last);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
