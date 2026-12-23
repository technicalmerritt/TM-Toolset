'use strict';

// Diagnose tab: guided "won't power on / POST" troubleshooter + component
// authenticity check.
(function () {
  const els = {};

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function openTab(tab) { const b = document.querySelector('.tab[data-tab="' + tab + '"]'); if (b) b.click(); }

  // ----- guided flow (decision tree) -----
  const NODES = {
    start: {
      q: 'What is the machine doing?',
      opts: [
        ['No power at all — no lights, no fans', 'power'],
        ['Powers on (fans/lights) but no display / no POST', 'post'],
        ['POSTs but won’t boot Windows', 'boot'],
        ['Powers on then shuts off or reboots in a loop', 'loop'],
      ],
    },
    power: {
      q: 'Press power — any reaction at all (a twitch of the fans, an LED flash)?',
      opts: [
        ['Absolutely nothing', 'power_dead'],
        ['A brief twitch, then dead', 'power_short'],
      ],
    },
    power_dead: {
      advice: 'No power at all',
      steps: [
        'Desktop: confirm the wall socket + the PSU switch; try a known-good cable. Test the PSU (PSU tester or the paperclip jumpstart) — a dead PSU is the #1 cause.',
        'Check the front-panel POWER SW header is on the right pins (or jump the two power pins with a screwdriver to rule out the case button).',
        'Reseat the 24-pin and the CPU 4/8-pin — a missing CPU power connector gives exactly “no power / no post”.',
        'Laptop: try the charger (check the LED), hold power 30s with battery out, then power on charger-only. No charge LED → DC jack / charger / battery.',
        'Still dead with a known-good PSU → suspect the motherboard (shorted rail / failed VRM).',
      ],
    },
    power_short: {
      advice: 'Powers for a split second then dies (short / overload)',
      steps: [
        'Strip to minimal: CPU + one RAM stick, no drives, no GPU (use onboard), no USB. If it now posts, add parts back one at a time.',
        'Reseat the CPU power and inspect the socket for bent pins / debris.',
        'Look/smell for a shorted component or a bulged capacitor near the VRM.',
        'A dead short that kills power instantly often means a failed MOSFET or a shorted cap — a board-level repair.',
      ],
    },
    post: {
      advice: 'Powers on but no display / no POST',
      steps: [
        'Reseat RAM — try ONE stick in the primary slot (check the manual for which). Bad/unseated RAM is the most common no-POST.',
        'Clear CMOS (jumper or pull the coin battery for 2 min) to drop a bad overclock/setting.',
        'Try the onboard display output as well as the GPU — swap which you’re plugged into.',
        'Look for POST/debug LEDs (CPU / DRAM / VGA / BOOT) or listen for beep codes — note which one stays lit.',
        'If the DRAM or BOOT LED stays stuck, suspect corrupt firmware → read the chip with your T76 and run it through Analyze a Dump (BIOS tab).',
      ],
      links: [['Open BIOS tab', 'bios']],
    },
    boot: {
      advice: 'POSTs but won’t boot Windows',
      steps: [
        'In BIOS, is the SSD/HDD even detected? If not → dead drive or a storage-controller driver issue (RST/VMD). Check Drive Health, and keep storage-controller driverpacks on your USB.',
        'Check boot order / that Secure Boot + the right boot mode (UEFI vs Legacy) match the install.',
        'If it prompts for a BitLocker recovery key, grab it from the Safeguards tab (or the customer’s Microsoft account) before going further.',
        'Try Windows Startup Repair / bootrec (rebuild BCD).',
      ],
      links: [['Open Drive Health', 'drives'], ['Open BIOS → Safeguards', 'bios']],
    },
    loop: {
      advice: 'Powers on then shuts down / reboots repeatedly',
      steps: [
        'Overheating: is the CPU cooler seated and the fan spinning? Re-paste if it shuts off within seconds under load.',
        'Marginal PSU or RAM — test with a known-good PSU and one RAM stick.',
        'If it’s a Windows BSOD reboot loop (gets into Windows briefly), read the crash dumps in Crash Analysis.',
        'Repeated instant power-off with no POST → VRM / board fault (board-level repair).',
      ],
      links: [['Open Crash Analysis', 'crash']],
    },
  };

  // Guided POST troubleshooter navigation, with a step-back history so a wrong
  // turn doesn't force a full restart.
  let dgHistory = [];
  let dgCurrent = null;

  function goNode(key) {
    if (dgCurrent && dgCurrent !== key) dgHistory.push(dgCurrent);
    renderNode(key);
  }
  function goBack() {
    if (!dgHistory.length) return;
    renderNode(dgHistory.pop());
  }
  function startOver() {
    dgHistory = [];
    renderNode('start');
  }

  function renderNode(key) {
    const node = NODES[key] || NODES.start;
    dgCurrent = NODES[key] ? key : 'start';
    els.postBox.innerHTML = '';
    if (node.q) {
      els.postBox.appendChild(el('h3', 'dg-q', node.q));
      const opts = el('div', 'dg-opts');
      for (const [label, next] of node.opts) {
        const b = el('button', 'btn btn--ghost dg-opt', label);
        b.type = 'button';
        b.addEventListener('click', () => goNode(next));
        opts.appendChild(b);
      }
      els.postBox.appendChild(opts);
      if (dgHistory.length) {
        const bar = el('div', 'bk-actions');
        const back = el('button', 'btn btn--ghost btn--sm', '← Back');
        back.type = 'button'; back.addEventListener('click', goBack);
        bar.appendChild(back);
        els.postBox.appendChild(bar);
      }
    } else {
      const v = el('div', 'bios-verdict bios-verdict--warn');
      v.appendChild(el('div', 'bios-verdict__txt', node.advice));
      els.postBox.appendChild(v);
      const ol = el('ol', 'bios-steps');
      for (const s of node.steps) ol.appendChild(el('li', null, s));
      els.postBox.appendChild(ol);
      const bar = el('div', 'bk-actions');
      for (const [label, tab] of (node.links || [])) { const b = el('button', 'btn btn--ghost btn--sm', label); b.type = 'button'; b.addEventListener('click', () => openTab(tab)); bar.appendChild(b); }
      if (dgHistory.length) {
        const back = el('button', 'btn btn--ghost btn--sm', '← Back');
        back.type = 'button'; back.addEventListener('click', goBack);
        bar.appendChild(back);
      }
      const restart = el('button', 'btn btn--primary btn--sm', 'Start over');
      restart.type = 'button'; restart.addEventListener('click', startOver);
      bar.appendChild(restart);
      els.postBox.appendChild(bar);
    }
  }

  // ----- authenticity -----
  // Many PCs (Dell especially) report the memory maker as its JEDEC code in hex,
  // e.g. "80CE" or "80CE000080CE" for Samsung, and older PCs as the code padded with
  // zeros ("CE00000000000000"). That is a real maker ID, not a blank.
  const JEDEC = { '80CE': 'Samsung', '80AD': 'SK Hynix', '802C': 'Micron', '0198': 'Kingston', '859B': 'Crucial', '04CB': 'ADATA', '029E': 'Corsair', '04CD': 'G.Skill', '830B': 'Nanya' };
  function isJedecCode(mfr) {
    const s = String(mfr || '').trim();
    return (/^[0-9A-F]{4}0000[0-9A-F]{4}$/i.test(s) || /^[0-9A-F]{4}$/i.test(s) || /^[0-9A-F]{2,4}0{12,14}$/i.test(s)) && !/^0+$/.test(s);
  }
  // The maker to show: "Samsung (80CE)" for a known code, the text as reported otherwise.
  function makerName(mfr) {
    const s = String(mfr || '').trim();
    if (!isJedecCode(s)) return s || 'Unknown';
    const padded = { CE: 'Samsung', AD: 'SK Hynix', '2C': 'Micron' }[(/^([0-9A-F]{2})0{14}$/i.exec(s) || [])[1] ? s.slice(0, 2).toUpperCase() : ''];
    const known = JEDEC[s.slice(0, 4).toUpperCase()] || (s.length === 12 ? JEDEC[s.slice(8).toUpperCase()] : '') || padded || '';
    return known ? known + ' (' + s + ')' : 'Maker code ' + s;
  }
  // Drops the "no real manufacturer ID" flag for a module that does report a maker code.
  function authFlags(d) {
    const ram = Array.isArray(d.ram) ? d.ram : d.ram ? [d.ram] : [];
    const all = Array.isArray(d.flags) ? d.flags : d.flags ? [d.flags] : [];
    return all.filter((f) => {
      const m = /^RAM in (.*): no real manufacturer ID/.exec(String(f));
      if (!m) return true;
      const mods = ram.filter((x) => x && String(x.slot || '') === m[1]);
      return !(mods.length && mods.every((x) => isJedecCode(x.manufacturer)));
    });
  }
  window.TMDiagnose = { authFlags: authFlags, makerName: makerName, isJedecCode: isJedecCode };

  function runAuth() {
    els.authResult.innerHTML = '';
    els.authResult.appendChild(el('p', 'muted', 'Reading components…'));
    window.diag.authenticity().then((res) => {
      const d = (res && res.data) || {}; els.authResult.innerHTML = '';
      if (!res || !res.ok || d.ok !== true) { els.authResult.appendChild(el('p', 'test-err', 'Check failed.')); return; }
      const flags = authFlags(d);
      for (const f of flags) {
        const w = el('div', 'net-warn net-warn--warn'); const b = el('div', 'net-warn__body');
        b.appendChild(el('div', 'net-warn__title', '⚠ ' + f)); w.appendChild(b); els.authResult.appendChild(w);
      }
      // Only claim a clean bill of health when components were actually read.
      // authenticity.ps1 returns ok:true even when WMI yields no RAM/disk rows
      // (restricted account, some VMs, a damaged WMI repo); a green "no tells"
      // there would imply genuine hardware when nothing was inspected at all.
      const readAnything = (d.ram && d.ram.length) || (d.disks && d.disks.length);
      if (!flags.length) {
        if (readAnything) {
          const w = el('div', 'net-warn net-warn--good'); const b = el('div', 'net-warn__body');
          b.appendChild(el('div', 'net-warn__title', '✓ No counterfeit or relabel tells in what the hardware reports'));
          w.appendChild(b); els.authResult.appendChild(w);
        } else {
          els.authResult.appendChild(el('p', 'test-err', 'No memory or storage could be read, so nothing was checked. Try again as administrator, or the hardware/WMI may not be reporting on this PC.'));
        }
      }
      if (d.ram && d.ram.length) {
        els.authResult.appendChild(el('h4', 'info-sub', 'Memory (as reported)'));
        for (const m of d.ram) {
          const row = el('div', 'drv-pkg'); const info = el('div', 'drv-pkg__info');
          info.appendChild(el('span', 'drv-pkg__prov', (m.slot || 'DIMM') + ' — ' + (m.capacityGB || '?') + ' GB ' + makerName(m.manufacturer)));
          info.appendChild(el('span', 'muted drv-pkg__meta', 'Part ' + (m.part || '?') + '  ·  ' + (m.configuredMHz || '?') + '/' + (m.ratedMHz || '?') + ' MHz'));
          row.appendChild(info); els.authResult.appendChild(row);
        }
      }
      if (d.disks && d.disks.length) {
        els.authResult.appendChild(el('h4', 'info-sub', 'Storage (as reported)'));
        for (const dk of d.disks) {
          const row = el('div', 'drv-pkg'); const info = el('div', 'drv-pkg__info');
          info.appendChild(el('span', 'drv-pkg__prov', (dk.model || 'Disk') + ' — ' + (dk.sizeGB || '?') + ' GB'));
          info.appendChild(el('span', 'muted drv-pkg__meta', (dk.interface || '') + '  ·  SN ' + (dk.serial || '?')));
          row.appendChild(info); els.authResult.appendChild(row);
        }
      }
      els.authResult.appendChild(el('p', 'muted bk-note', 'This reads what the hardware reports. To prove real storage capacity/speed use Drive Health → Capacity test and Disk Tools → Drive Speed.'));
    }).catch(() => { els.authResult.innerHTML = ''; els.authResult.appendChild(el('p', 'test-err', 'Check failed.')); });
  }

  // ----- recent problems (event log) -----
  const EV_ICON = { power: 'zap', disk: 'drive', whea: 'chip', bsod: 'octagon', service: 'wrench', appcrash: 'bug', other: 'info', safemode: 'info' };
  const EV_CUT = 'This list was cut off: there were too many events to read them all, or part of the log could not be read. Each count is the least there were, and older problems may be missing.';
  let lastEvents = null;     // set only after a good scan, so it gates Send to Syncro
  let eventsRun = null;      // the scan in progress
  let eventsSending = false;

  // The groups to show, with the Safe Mode one last whatever its count.
  function eventCats(d) {
    const cats = (Array.isArray(d.categories) ? d.categories : []).filter((c) => c && c.count > 0);
    return cats.filter((c) => c.key !== 'safemode').concat(cats.filter((c) => c.key === 'safemode'));
  }
  // The short name of a group is the start of its meaning. "Other" has no short name in it.
  function eventTitle(c) {
    return c.key === 'other' ? 'Other errors' : String(c.meaning || '').split(' - ')[0];
  }
  // "3 problem events in the last 7 days, and 482 that are normal in Safe Mode"
  // A list that was cut off never says there were none in the last 7 days.
  function eventSummary(d) {
    let real = 0, safe = 0;
    for (const c of eventCats(d)) { if (c.key === 'safemode') safe += c.count; else real += c.count; }
    const partRead = !real && d.cutOff;
    let text = 'No problem events in the last ' + d.days + ' days';
    if (real) text = (d.cutOff ? 'At least ' : '') + real + ' problem event' + (real === 1 ? '' : 's') + ' in the last ' + d.days + ' days';
    else if (partRead) text = 'No problem events were found in the part of the log that was read';
    if (!safe) return text;
    return text + (partRead ? ', apart from ' : ', and ') + (partRead || d.noiseCut ? 'at least ' : '') + safe + ' that ' + (safe === 1 ? 'is' : 'are') + ' normal in Safe Mode';
  }
  // Each sample with the source and event ID to look up, when the scan gave them.
  function eventSamples(c) {
    const from = Array.isArray(c.from) ? c.from : [];
    return (Array.isArray(c.samples) ? c.samples : []).map((s, i) => s + (from[i] ? '  [' + from[i] + ']' : ''));
  }

  function eventsSyncroHtml() {
    // '' after a failed scan lets tmSyncroPost say "Nothing to send yet" instead of
    // posting a false all-clear.
    if (!lastEvents) return '';
    const e = window.tmEsc || ((s) => s);
    const d = lastEvents;
    const out = ['<p><strong>TM Toolset — Recent Problems</strong><br>' + e(new Date().toLocaleString('en-GB')) + '</p>'];
    out.push('<p>' + e(eventSummary(d)) + '.</p>');
    if (d.cutOff) out.push('<p>' + e(EV_CUT) + '</p>');
    if (d.safeMode === 'minimal' || d.safeMode === 'network') out.push('<p>Windows was in Safe Mode when this was read.</p>');
    for (const c of eventCats(d)) {
      out.push('<p><strong>' + e(eventTitle(c)) + ': ' + e(c.count) + '</strong>' + (c.latest ? ' (latest ' + e(c.latest) + ')' : '') + '</p>');
      const lines = c.key === 'safemode' ? [] : eventSamples(c);
      if (lines.length) out.push('<ul>' + lines.map((s) => '<li>' + e(s) + '</li>').join('') + '</ul>');
    }
    out.push('<p><em>Generated by TM Toolset · Technical Merritt Computer Services</em></p>');
    return out.join('\n');
  }

  function runEvents() {
    if (eventsRun) return eventsRun;
    lastEvents = null;
    els.eventsResult.innerHTML = '';
    els.eventsResult.appendChild(el('p', 'muted', 'Reading event logs…'));
    eventsRun = window.diag.events().then((res) => {
      const d = (res && res.data) || {}; els.eventsResult.innerHTML = '';
      if (!res || !res.ok || d.ok !== true) { els.eventsResult.appendChild(el('p', 'test-err', 'Could not read the event logs.')); return; }
      renderEvents(d);
      lastEvents = d;
    }).catch(() => { els.eventsResult.innerHTML = ''; els.eventsResult.appendChild(el('p', 'test-err', 'Could not read the event logs.')); })
      .finally(() => { eventsRun = null; });
    return eventsRun;
  }

  function renderEvents(d) {
    const cats = eventCats(d);
    if (d.cutOff) {
      const w = el('div', 'net-warn net-warn--warn'); const b = el('div', 'net-warn__body');
      b.appendChild(el('div', 'net-warn__title', '⚠ ' + EV_CUT)); w.appendChild(b); els.eventsResult.appendChild(w);
    }
    if (!cats.length) {
      els.eventsResult.appendChild(d.cutOff ? el('p', 'muted', eventSummary(d) + '.') : el('div', 'net-ok', '✓ No critical or error events were found in the last ' + d.days + ' days.'));
      return;
    }
    els.eventsResult.appendChild(el('p', 'muted', eventSummary(d) + ':'));
    for (const c of cats) {
      const card = el('div', 'drv-panel');
      const h = el('div', 'bios-id__head');
      const ht = el('strong', 'ev-title');
      if (window.TMIcon) ht.appendChild(window.TMIcon(EV_ICON[c.key] || 'info', 'tm-ico--dim'));
      ht.appendChild(document.createTextNode(eventTitle(c)));
      h.appendChild(ht);
      h.appendChild(el('span', 'db-tag db-tag--bloat', String(c.count)));
      if (c.latest) h.appendChild(el('span', 'muted bios-id__date', 'latest ' + c.latest));
      card.appendChild(h);
      card.appendChild(el('p', 'muted', c.meaning));
      const lines = eventSamples(c);
      if (lines.length) {
        const pre = el('pre', 'repairs-log'); pre.style.maxHeight = '120px';
        pre.textContent = lines.join('\n');
        card.appendChild(pre);
      }
      if (c.key === 'bsod') { const b = el('button', 'btn btn--ghost btn--sm', 'Open Crash Analysis'); b.type = 'button'; b.addEventListener('click', () => openTab('crash')); card.appendChild(b); }
      if (c.key === 'disk') { const b = el('button', 'btn btn--ghost btn--sm', 'Open Drive Health'); b.type = 'button'; b.addEventListener('click', () => openTab('drives')); card.appendChild(b); }
      els.eventsResult.appendChild(card);
    }
  }

  // ----- memory test (Windows Memory Diagnostic) -----
  function runMemResult() {
    els.memResult.innerHTML = '';
    els.memResult.appendChild(el('p', 'muted', 'Reading last result…'));
    window.diag.memtestResult().then((res) => {
      const d = (res && res.data) || {}; els.memResult.innerHTML = '';
      if (!res || !res.ok || d.ok !== true) { els.memResult.appendChild(el('p', 'test-err', 'Could not read the memory-diagnostic result.')); return; }
      if (!d.found) { els.memResult.appendChild(el('p', 'muted', 'No Windows Memory Diagnostic result on record yet. Run the test (it completes at the next reboot), then come back and read it.')); return; }
      const cls = d.passed === true ? 'ok' : d.passed === false ? 'bad' : 'warn';
      const v = el('div', 'bios-verdict bios-verdict--' + (cls === 'ok' ? 'ok' : cls === 'bad' ? 'bad' : 'warn'));
      v.appendChild(el('div', 'bios-verdict__txt', d.passed === true ? 'No memory errors detected.' : d.passed === false ? 'Memory errors were detected — replace/retest the RAM.' : 'Result recorded (see details below).'));
      els.memResult.appendChild(v);
      // Guided jobs: "Memory test" is ticked only when the result says no errors.
      if (window.TMJobs && d.passed === true) window.TMJobs.signal('memtest', { text: 'No errors', kind: 'ok' });
      else if (window.TMJobs && d.passed === false) window.TMJobs.signal('memtest', { text: 'Errors found', kind: 'bad', done: false });
      if (d.time) els.memResult.appendChild(el('p', 'muted', 'Last run: ' + d.time));
      if (d.result) { const pre = el('pre', 'repairs-log'); pre.style.maxHeight = '120px'; pre.textContent = d.result; els.memResult.appendChild(pre); }
    }).catch(() => { els.memResult.innerHTML = ''; els.memResult.appendChild(el('p', 'test-err', 'Could not read the memory-diagnostic result.')); });
  }
  async function runMemLaunch() {
    if (!await window.tmConfirm('This opens Windows Memory Diagnostic. If you choose "Restart now", the PC reboots immediately to run the test. Continue?')) return;
    window.diag.memtestLaunch().then((res) => {
      const d = (res && res.data) || {};
      if (d && d.error === 'admin') { els.memResult.innerHTML = ''; els.memResult.appendChild(el('p', 'test-err', 'Administrator rights are needed to launch the memory test. Relaunch TM Toolset as administrator.')); return; }
      if (!res || !res.ok || !d.ok) { els.memResult.innerHTML = ''; els.memResult.appendChild(el('p', 'test-err', 'Could not launch Windows Memory Diagnostic.')); return; }
      els.memResult.innerHTML = '';
      els.memResult.appendChild(el('p', 'muted', 'Windows Memory Diagnostic opened. Choose "Restart now" to run the test, then reopen this tab and read the result after the PC reboots.'));
    }).catch(() => { els.memResult.innerHTML = ''; els.memResult.appendChild(el('p', 'test-err', 'Could not launch Windows Memory Diagnostic.')); });
  }

  function showSub(name) {
    for (const b of document.querySelectorAll('#panel-diagnose .subtab')) { const on = b.dataset.dgsub === name; b.classList.toggle('subtab--active', on); b.setAttribute('aria-pressed', String(on)); }
    const map = { post: 'dg-post', events: 'dg-events', auth: 'dg-auth', mem: 'dg-mem' };
    for (const k of Object.keys(map)) { const s = document.getElementById(map[k]); if (s) s.hidden = k !== name; }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.postBox = $('#dgPostBox');
    els.authResult = $('#dgAuthResult');
    els.eventsResult = $('#dgEventsResult');
    els.memResult = $('#dgMemResult');
    if (!els.postBox) return;
    for (const b of document.querySelectorAll('#panel-diagnose .subtab')) b.addEventListener('click', () => showSub(b.dataset.dgsub));
    $('#dgAuthGo').addEventListener('click', runAuth);
    $('#dgEventsGo').addEventListener('click', runEvents);
    const es = $('#dgEventsSyncro');
    if (es) es.addEventListener('click', () => {
      if (eventsSending) return; // a fast second click must not post an empty note, then a real one
      const fire = () => window.tmSyncroPost(es, 'TM Toolset — Recent Problems', eventsSyncroHtml());
      if (!lastEvents) { eventsSending = true; runEvents().then(fire).finally(() => { eventsSending = false; }); }
      else fire();
    });
    const mr = $('#dgMemResultGo'); if (mr) mr.addEventListener('click', runMemResult);
    const ml = $('#dgMemLaunchGo'); if (ml) ml.addEventListener('click', runMemLaunch);
    renderNode('start');
  });
})();
