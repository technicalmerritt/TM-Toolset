'use strict';

// Tab controller: toggles the Information / Scanner / Tools panels.
window.addEventListener('DOMContentLoaded', () => {
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const panels = {
    overview: document.getElementById('panel-overview'),
    // TM Rescue home: its sidebar entry is only added inside WinPE (rescue-ui.js).
    rescue: document.getElementById('panel-rescue'),
    news: document.getElementById('panel-news'),
    m365: document.getElementById('panel-m365'),
    feedback: document.getElementById('panel-feedback'),
    storage: document.getElementById('panel-storage'),
    gpu: document.getElementById('panel-gpu'),
    information: document.getElementById('panel-information'),
    scanner: document.getElementById('panel-scanner'),
    startup: document.getElementById('panel-startup'),
    drives: document.getElementById('panel-drives'),
    crash: document.getElementById('panel-crash'),
    scam: document.getElementById('panel-scam'),
    network: document.getElementById('panel-network'),
    bios: document.getElementById('panel-bios'),
    diagnose: document.getElementById('panel-diagnose'),
    battery: document.getElementById('panel-battery'),
    thermal: document.getElementById('panel-thermal'),
    devices: document.getElementById('panel-devices'),
    idevice: document.getElementById('panel-idevice'),
    repairs: document.getElementById('panel-repairs'),
    disktools: document.getElementById('panel-disktools'),
    debloat: document.getElementById('panel-debloat'),
    privacy: document.getElementById('panel-privacy'),
    lowspec: document.getElementById('panel-lowspec'),
    parts: document.getElementById('panel-parts'),
    pcbuilder: document.getElementById('panel-pcbuilder'),
    board: document.getElementById('panel-board'),
    bootdrive: document.getElementById('panel-bootdrive'),
    bootrepair: document.getElementById('panel-bootrepair'),
    logs: document.getElementById('panel-logs'),
    backup: document.getElementById('panel-backup'),
    drivers: document.getElementById('panel-drivers'),
    checklist: document.getElementById('panel-checklist'),
    report: document.getElementById('panel-report'),
    tools: document.getElementById('panel-tools'),
    settings: document.getElementById('panel-settings'),
  };

  // Some panels share one sidebar entry (e.g. Problem Devices sits under Drivers & Devices).
  const alias = { devices: 'drivers' };
  const ddBtns = Array.from(document.querySelectorAll('[data-dd]'));
  const TKEY = 'tmLastTab';

  function select(name) {
    const hl = alias[name] || name;
    // Read the list each time: TM Rescue adds its own entry after start-up.
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.tab === hl;
      t.classList.toggle('tab--active', on);
      // aria-current marks the open section for assistive tech (these are
      // navigation items that swap the main content, so "page" is the right token).
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    Object.entries(panels).forEach(([key, el]) => { if (el) el.hidden = key !== name; });
    if (name === 'drivers' || name === 'devices') ddBtns.forEach((b) => { const on = b.dataset.dd === name; b.classList.toggle('dd-switch__btn--active', on); b.setAttribute('aria-pressed', String(on)); });
    // In icons-only mode every item shows, so opening one leaves the
    // technician's collapsed groups as they are (nav-rail.js expands the open
    // section's group when the full menu comes back).
    if (!document.body.classList.contains('nav-rail')) expandGroupOf(hl);
    try { localStorage.setItem(TKEY, name); } catch (e) { /* ignore */ }
  }

  tabs.forEach((t) => t.addEventListener('click', () => select(t.dataset.tab)));
  // For an entry added later (TM Rescue's) and for jumping to a tab from code.
  window.tmSelectTab = (name) => { if (panels[name]) select(name); };
  // Drivers / Problem-devices switcher (both panels carry the same bar).
  ddBtns.forEach((b) => b.addEventListener('click', () => select(b.dataset.dd)));

  // ---- Collapsible sidebar groups (remembered) ----
  const labels = Array.from(document.querySelectorAll('.sidebar .nav-label'));
  const CKEY = 'tmNavCollapsed';
  let collapsed = {};
  try { collapsed = JSON.parse(localStorage.getItem(CKEY) || '{}') || {}; } catch (e) { collapsed = {}; }
  function groupKey(label) { return label.dataset.group || label.textContent.trim(); }
  function groupButtons(label) { const out = []; let n = label.nextElementSibling; while (n && !n.classList.contains('nav-label')) { if (n.classList && n.classList.contains('tab')) out.push(n); n = n.nextElementSibling; } return out; }
  function applyCollapse(label) { const c = !!collapsed[groupKey(label)]; label.classList.toggle('nav-label--collapsed', c); label.setAttribute('aria-expanded', String(!c)); groupButtons(label).forEach((b) => b.classList.toggle('tab--hidden', c)); }
  function saveCollapse() { try { localStorage.setItem(CKEY, JSON.stringify(collapsed)); } catch (e) { /* ignore */ } }
  function expandGroupOf(tabKey) {
    const btn = document.querySelector('.tab[data-tab="' + tabKey + '"]'); if (!btn) return;
    let n = btn.previousElementSibling; while (n && !n.classList.contains('nav-label')) n = n.previousElementSibling;
    if (n && collapsed[groupKey(n)]) { collapsed[groupKey(n)] = false; saveCollapse(); applyCollapse(n); }
  }
  window.tmNavExpandActive = () => { const a = document.querySelector('.sidebar .tab--active'); if (a) expandGroupOf(a.dataset.tab); };
  labels.forEach((label) => {
    label.classList.add('nav-label--toggle');
    // These group headers collapse/expand a block of nav items, so expose them as
    // real disclosure buttons: focusable, operable by Enter/Space, with state.
    label.setAttribute('role', 'button');
    if (!label.hasAttribute('tabindex')) label.setAttribute('tabindex', '0');
    applyCollapse(label);
    const toggle = () => { const k = groupKey(label); collapsed[k] = !collapsed[k]; saveCollapse(); applyCollapse(label); };
    label.addEventListener('click', toggle);
    label.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); toggle(); } });
  });

  // Restore the tab the technician last had open. This only toggles which panel
  // is visible — every panel loads its data on an explicit button press, not on
  // being shown — so reopening on, say, Drive Health never starts a scan by
  // itself. Falls back to the HTML default if nothing valid is stored.
  try {
    const last = localStorage.getItem(TKEY);
    // TM Rescue's home is only opened by rescue-ui.js, and only inside WinPE.
    if (last && last !== 'rescue' && panels[last]) select(last);
  } catch (e) { /* ignore */ }

  // Show the running build number so the installed version is always verifiable.
  const verEl = document.getElementById('appVersion');
  if (verEl && window.appInfo && window.appInfo.version) {
    window.appInfo.version().then((v) => { if (v) verEl.textContent = 'v' + v; }).catch(() => {});
  }
});
