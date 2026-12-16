'use strict';

(function () {
  const els = {};
  let loaded = false;
  let loading = false;
  let allItems = [];
  let accounts = { names: [], notLoaded: [] }; // the Windows accounts list.ps1 read

  function $(s) {
    return document.querySelector(s);
  }

  function arr(v) {
    return Array.isArray(v) ? v : v == null ? [] : [v];
  }

  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3200);
  }

  async function load() {
    if (loading) return;
    loading = true;
    els.status.hidden = false;
    els.error.hidden = true;
    els.list.hidden = true;
    if (els.refresh) els.refresh.disabled = true;
    try {
      const res = await window.startupItems.list();
      if (!res || res.ok !== true) {
        showError(res ? res.error : 'Unknown error');
        return;
      }
      allItems = arr(res.data && res.data.items);
      accounts = { names: arr(res.data && res.data.accounts).map(String), notLoaded: arr(res.data && res.data.notLoaded).map(String) };
      render();
      // Only mark loaded once a load actually succeeded, so a failed first
      // attempt retries the next time the tab is opened (rather than showing a
      // stale error with no way to recover short of Refresh).
      loaded = true;
      if (window.TMJobs) window.TMJobs.signal('startup', { text: allItems.length + ' startup item' + (allItems.length === 1 ? '' : 's'), done: false });
    } catch (e) {
      showError((e && e.message) || String(e));
    } finally {
      loading = false;
      if (els.refresh) els.refresh.disabled = false;
    }
  }

  function showError(msg) {
    els.status.hidden = true;
    els.list.hidden = true;
    els.errorDetail.textContent = msg || '(no detail)';
    els.error.hidden = false;
  }

  function render() {
    els.status.hidden = true;
    els.error.hidden = true;
    els.list.hidden = false;
    els.list.innerHTML = '';
    if (els.filterBar) els.filterBar.hidden = !allItems.length;
    if (!allItems.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No startup items found.';
      els.list.appendChild(p);
      return;
    }
    const q = (els.search && els.search.value || '').trim().toLowerCase();
    const items = q
      ? allItems.filter((it) => ((it.name || '') + ' ' + (it.command || '') + ' ' + (it.location || '') + ' ' + (it.publisher || '')).toLowerCase().indexOf(q) >= 0)
      : allItems;
    if (!items.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No startup items match “' + (els.search ? els.search.value : '') + '”.';
      els.list.appendChild(p);
      return;
    }
    const legend = document.createElement('p');
    legend.className = 'muted su-legend';
    legend.innerHTML = 'Advice is a guide from signature, publisher and location - hover a badge for the reason. ' +
      '<span class="su-advice su-advice--keep">Keep</span> leave on · ' +
      '<span class="su-advice su-advice--optional">Safe to disable</span> optional · ' +
      '<span class="su-advice su-advice--review">Review</span> check it first.';
    // Which accounts' own items were read (each account has its own Run key and
    // Startup folder). Names are shown here only.
    if (accounts.names.length) {
      legend.prepend(document.createTextNode('Start-up items read for ' + accounts.names.length + ' Windows account' + (accounts.names.length === 1 ? '' : 's') + ': ' + accounts.names.join(', ') + '.'
        + (accounts.notLoaded.length ? ' ' + accounts.notLoaded.join(', ') + (accounts.notLoaded.length === 1 ? ' is' : ' are') + ' not signed in, so only ' + (accounts.notLoaded.length === 1 ? 'its' : 'their') + ' Startup folder was read.' : '') + ' '));
    }
    els.list.appendChild(legend);

    const groups = {};
    for (const it of items) { const type = it.type || 'Other'; (groups[type] = groups[type] || []).push(it); }
    for (const type of Object.keys(groups).sort()) {
      const sec = document.createElement('section');
      sec.className = 'su-group';
      const h = document.createElement('h3');
      h.textContent = `${type} (${groups[type].length})`;
      sec.appendChild(h);
      for (const it of groups[type]) sec.appendChild(row(it));
      els.list.appendChild(sec);
    }
  }

  // Risk-based recommendation for a startup item (guidance, not gospel).
  function advise(it) {
    const name = (it.name || '').toLowerCase();
    const exe = (it.exePath || '').toLowerCase();
    const pub = (it.publisher || '').toLowerCase();
    const signer = (it.signer || '').toLowerCase();
    const signed = it.signed || '';
    const hay = name + ' ' + exe + ' ' + pub + ' ' + signer;

    const badLoc = /\\temp\\|\\tmp\\|\\downloads\\|\\\$recycle|\\public\\|\\windows\\temp\\/.test(exe);
    const userExe = /\\appdata\\|\\users\\/.test(exe);

    if (badLoc || signed === 'invalid') {
      return { level: 'review', label: 'Review', reason: (signed === 'invalid' ? 'Its digital signature is INVALID. ' : '') + 'Runs from an unusual location (' + (it.exePath || 'unknown') + '). Investigate before trusting - this is where unwanted/malicious items often hide.' };
    }

    if (/(defender|securityhealth|security health|windows security|malwarebytes|bitdefender|kaspersky|\beset\b|sophos|norton|symantec|mcafee|avast|\bavg\b|webroot|trend ?micro|sentinel|crowdstrike|huntress)/.test(hay)) {
      return { level: 'keep', label: 'Keep', reason: 'Security software - leave this enabled.' };
    }
    if (/(realtek|waves ?audio|\baudio\b|synaptics|\belan\b|touchpad|smartaudio|nahimic|igfxtray|intel.*(graphics|management)|hotkey)/.test(hay)) {
      return { level: 'keep', label: 'Keep', reason: 'Driver / hardware helper - usually best left enabled.' };
    }
    if (/microsoft/.test(signer)) {
      if (/(onedrive|teams|skype|cortana|yourphone|phone ?link)/.test(hay)) {
        return { level: 'optional', label: 'Safe to disable', reason: 'A Microsoft app set to auto-start. Disabling it only speeds up boot - it still runs when you open it.' };
      }
      return { level: 'keep', label: 'Keep', reason: 'Signed by Microsoft - generally fine to leave enabled.' };
    }
    if (/(update|updater|helper|assistant|launcher|autostart|\bsync\b|cloud|spotify|steam|discord|epic ?games|origin|\bea app\b|uplay|ubisoft|itunes|bonjour|quicktime|adobe|acrobat|creative ?cloud|\breader\b|java|\bjre\b|zoom|slack|dropbox|google ?drive|googleupdate|backup|vantage|armoury|corsair|icue|logitech|\bghub\b|\blogi\b|razer|synapse|geforce|nvidia|gigabyte|\basus\b|\baura\b|printer|\bhp\b|\bdell\b|lenovo|acer|wildtangent|coupon|shopping|webcompanion|driverbooster|iobit|ccleaner|utorrent|wechat)/.test(hay)) {
      return { level: 'optional', label: 'Safe to disable', reason: 'A third-party app / updater set to auto-start. Disabling only stops it launching at boot - the app still works when you open it.' };
    }
    if (signed === 'unsigned') {
      return { level: 'review', label: 'Review', reason: 'This program is not digitally signed' + (userExe ? ' and runs from a user folder' : '') + '. Not necessarily bad, but worth confirming what it is.' };
    }
    if (signed === 'valid') {
      return { level: 'optional', label: 'Safe to disable', reason: 'Signed by ' + (it.signer || 'a known publisher') + '. Disabling only stops it auto-starting - keep it if you use ' + (it.name || 'it') + ' regularly.' };
    }
    return { level: 'optional', label: 'Safe to disable', reason: 'Disabling only stops it auto-starting at boot.' };
  }

  function row(it) {
    const el = document.createElement('div');
    el.className = 'su-row' + (it.enabled ? '' : ' su-row--off');

    const lab = document.createElement('label');
    lab.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!it.enabled;
    // The visible name sits in a sibling element, so the toggle itself has no
    // accessible name. Give it one describing exactly what it switches.
    cb.setAttribute('aria-label', 'Run "' + (it.name || 'this item') + '" at startup');
    // Another account that is not signed in: its on/off setting is in a hive
    // Windows has not loaded, so it cannot be switched from here.
    if (it.locked) { cb.disabled = true; lab.title = 'This account is not signed in. Sign in as that account to switch this off, or use Task Manager there.'; }
    const sl = document.createElement('span');
    sl.className = 'slider';
    lab.append(cb, sl);

    const info = document.createElement('div');
    info.className = 'su-info';
    const nm = document.createElement('div');
    nm.className = 'su-name';
    nm.textContent = it.name;
    const cmd = document.createElement('div');
    cmd.className = 'su-cmd';
    cmd.textContent = it.command || '';
    cmd.title = it.command || '';
    const loc = document.createElement('div');
    loc.className = 'su-loc';
    const locBits = [it.location || ''];
    if (it.publisher) locBits.push(it.publisher);
    if (it.signed === 'valid') locBits.push('signed');
    else if (it.signed === 'unsigned') locBits.push('unsigned');
    else if (it.signed === 'invalid') locBits.push('BAD signature');
    loc.textContent = locBits.filter(Boolean).join('  ·  ');
    info.append(nm, cmd, loc);

    const adv = advise(it);
    const badge = document.createElement('span');
    badge.className = 'su-advice su-advice--' + adv.level;
    badge.textContent = adv.label;
    badge.title = adv.reason;

    el.append(lab, info, badge);

    cb.addEventListener('change', async () => {
      const want = cb.checked;
      cb.disabled = true;
      try {
        const res = await window.startupItems.toggle(it, want);
        if (res && res.ok) {
          it.enabled = want;
          el.classList.toggle('su-row--off', !want);
          toast((want ? 'Enabled ' : 'Disabled ') + it.name);
          try { if (window.TMJobRecord) window.TMJobRecord.change('startup', { name: String(it.name || ''), off: !want }); } catch { /* ignore */ } // the name only, never the command
          if (window.TMJobs) window.TMJobs.signal('startup', { text: allItems.filter((x) => x && !x.enabled).length + ' of ' + allItems.length + ' switched off' });
        } else {
          cb.checked = !want;
          toast((res && res.message) || 'Could not change that item.', 'error');
        }
      } catch (e) {
        cb.checked = !want;
        toast('Error: ' + ((e && e.message) || e), 'error');
      } finally {
        cb.disabled = !!it.locked;
      }
    });

    return el;
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.status = $('#startupStatus');
    els.error = $('#startupError');
    els.errorDetail = $('#startupErrorDetail');
    els.list = $('#startupList');
    els.refresh = $('#startupRefresh');
    els.search = $('#startupSearch');
    els.filterBar = $('#startupFilterBar');
    if (!els.list) return;

    els.refresh && els.refresh.addEventListener('click', load);
    if (els.search) els.search.addEventListener('input', () => { if (allItems.length) render(); });
    // Lazy-load the first time the tab is opened.
    const tab = document.querySelector('.tab[data-tab="startup"]');
    if (tab) tab.addEventListener('click', () => { if (!loaded) load(); });
  });
})();
