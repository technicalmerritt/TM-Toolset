'use strict';

(function () {
  const els = {};
  let data = null;
  let loading = false;

  function $(s) {
    return document.querySelector(s);
  }

  // PowerShell single items arrive as bare objects, not arrays.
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
    els.content.hidden = true;
    els.statusText.textContent = 'Reading hardware…';

    // Progressive load. Two passes run in parallel:
    //   • the fast pass returns hardware/OS only, and paints the specs the
    //     instant it lands, so the tab never shows a long blank spinner;
    //   • the full pass fills in installed programs, security, network and
    //     history, and replaces the partial view when it completes.
    // If the full pass fails after hardware is already on screen, we keep the
    // specs and flag the missing sections rather than blanking the whole tab.
    let painted = false;

    const warmFast = window.TMPrefetch && window.TMPrefetch.take('informFast');
    const fastP = warmFast || (window.inform && window.inform.runFast ? window.inform.runFast() : Promise.resolve(null));
    const warmFull = window.TMPrefetch && window.TMPrefetch.take('inform');
    const fullP = warmFull || (window.inform && window.inform.run ? window.inform.run() : Promise.reject(new Error('System information is unavailable in this build.')));
    fastP.catch(() => {});
    fullP.catch(() => {});

    // Paint hardware as soon as the fast pass lands — unless the full pass has
    // already beaten it (fast machine, or an adopted warm cache).
    fastP
      .then((res) => {
        if (painted) return;
        if (res && res.ok === true && res.data) {
          data = res.data;
          painted = true;
          render(data, { partial: true });
        }
        // A fast-pass failure is non-fatal: the full pass is authoritative.
      })
      .catch(() => {});

    try {
      const res = await fullP;
      if (!res || res.ok !== true) {
        if (painted && data) {
          // Keep the hardware already shown; flag the rest as unavailable.
          render(data, { partial: true, error: (res && res.error) || 'Unknown error' });
        } else {
          showError(res ? res.error : 'Unknown error');
        }
        return;
      }
      data = res.data;
      painted = true;
      render(data, { partial: false });
    } catch (err) {
      const msg = (err && err.message) || String(err);
      if (painted && data) {
        render(data, { partial: true, error: msg });
      } else {
        showError(msg);
      }
    } finally {
      loading = false;
    }
  }

  function showError(message) {
    els.status.hidden = true;
    els.content.hidden = true;
    els.errorDetail.textContent = message || '(no detail)';
    els.error.hidden = false;
  }

  // ---- Rendering helpers ----

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function card(title) {
    const c = el('section', 'info-card');
    c.appendChild(el('h3', 'info-card__title', title));
    return c;
  }

  function kvGrid(pairs) {
    const grid = el('div', 'kv');
    for (const [k, v] of pairs) {
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
      grid.appendChild(el('div', 'kv__k', k));
      grid.appendChild(el('div', 'kv__v', String(v)));
    }
    return grid;
  }

  function table(headers, rows) {
    const t = el('table', 'info-table');
    const thead = el('thead');
    const htr = el('tr');
    headers.forEach((h) => htr.appendChild(el('th', null, h)));
    thead.appendChild(htr);
    t.appendChild(thead);
    const tbody = el('tbody');
    for (const r of rows) {
      const tr = el('tr');
      r.forEach((cell) => tr.appendChild(el('td', null, cell == null ? '' : String(cell))));
      tbody.appendChild(tr);
    }
    t.appendChild(tbody);
    return t;
  }

  function yesNo(v, yes = 'Yes', no = 'No') {
    return v === true ? yes : v === false ? no : null;
  }

  // One-line memory summary: total  ·  DDR generation(s)  ·  slots used.
  function memorySummary(mem, mods) {
    const gens = [...new Set(mods.map((m) => m.generation).filter(Boolean))];
    const used = mem.usedSlots != null ? mem.usedSlots : mods.length;
    const total = mem.totalSlots;
    const parts = [];
    if (mem.totalGB != null) parts.push(mem.totalGB + ' GB');
    if (gens.length) parts.push(gens.join(' / '));
    if (total) parts.push(used + ' of ' + total + ' slot' + (total === 1 ? '' : 's') + ' used');
    return parts.join('  ·  ') || null;
  }

  // Plain-language upgradeability verdict, derived honestly from slot counts and
  // form factor. Free slots = definitely upgradeable; socketed + full = replaceable;
  // unknown/chip form factor = possibly soldered (say so rather than guess).
  function upgradeNote(mem, mods) {
    const total = mem.totalSlots;
    const used = mem.usedSlots != null ? mem.usedSlots : mods.length;
    const free = mem.freeSlots != null ? mem.freeSlots : total ? Math.max(0, total - used) : null;
    const ffs = [...new Set(mods.map((m) => m.formFactor).filter(Boolean))];
    const ff = ffs.length === 1 ? ffs[0] : null;
    const socketed = ff === 'DIMM' || ff === 'SODIMM' || ff === 'RIMM' || ff === 'SRIMM' || ff === 'SIMM';
    const bits = [];
    if (free != null && free > 0) {
      bits.push(`Upgradeable — ${free} free slot${free === 1 ? '' : 's'}${ff ? ' (' + ff + ')' : ''}.`);
    } else if (total && socketed) {
      bits.push(`All ${total} slot${total === 1 ? '' : 's'} in use — ${ff} modules are replaceable; swap to a larger size to upgrade.`);
    } else if (socketed) {
      bits.push(`${ff} modules — replaceable.`);
    } else if (ff && ff !== 'Unknown' && ff !== 'Other') {
      bits.push(`Form factor reported as "${ff}" — may be soldered to the board; verify visually before quoting an upgrade.`);
    } else {
      bits.push('Could not tell whether the memory is socketed or soldered — verify visually.');
    }
    if (mem.maxCapacityGB) bits.push(`Board maximum: ${mem.maxCapacityGB} GB.`);
    return bits.join(' ');
  }

  // Rated speed, with the actual running speed shown only when it differs.
  function memSpeed(m) {
    if (!m.speedMHz && !m.configuredMHz) return '';
    if (m.configuredMHz && m.speedMHz && m.configuredMHz !== m.speedMHz) {
      return m.speedMHz + ' MHz (' + m.configuredMHz + ' actual)';
    }
    return (m.speedMHz || m.configuredMHz) + ' MHz';
  }

  // ---- Insights: advice, not just specs. Everything here is derived from data
  //      the collector already returns; each finding is worded honestly to its
  //      confidence (direct reads stated plainly, inferences hedged). ----
  function isDiscreteGpu(name) {
    const n = ('' + (name || '')).toLowerCase();
    if (!n) return false;
    if (/(uhd|hd graphics|iris|intel.*graphics|radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|microsoft basic|basic display|meta|parsec|ddm)/.test(n)) return false;
    return /(geforce|\brtx\b|\bgtx\b|radeon rx|\brx ?\d{3,}|\barc\b|quadro|titan|radeon pro)/.test(n);
  }
  function driveSignal(x) {
    const h = ('' + (x.health == null ? '' : x.health)).trim();
    const wl = h.toLowerCase();
    const pm = h.match(/(\d{1,3})\s*%/);
    if (pm) {
      const pct = +pm[1];
      if (pct <= 50) return { level: 'crit', why: 'SMART health ' + pct + '%' };
      if (pct <= 70) return { level: 'warn', why: 'SMART health ' + pct + '%' };
    } else if (wl && /(fail|bad|caution|warn|unhealth|pred|degrad)/.test(wl)) {
      // NB: test the failure words directly — do NOT pre-filter on a "health"
      // substring, or "Unhealthy" (which contains "health") slips through as OK.
      return { level: /(fail|bad|unhealth|pred)/.test(wl) ? 'crit' : 'warn', why: 'drive status: ' + h };
    }
    // The same bands as Drive Health: health is 100 minus wear, below 85% is
    // Caution and below 55% is Failing (drive-verdict.js; rules.js uses them too).
    // A hard disk has no wear, whatever the counter says.
    if (x.wearPct != null && Number.isFinite(Number(x.wearPct)) && !/hdd/i.test(x.media || '')) {
      const w = Number(x.wearPct);
      if (w >= 46) return { level: 'crit', why: 'wear ' + w + '% by Windows’ counter' };
      if (w >= 16) return { level: 'warn', why: 'wear ' + w + '% by Windows’ counter' };
    }
    return { level: null };
  }
  // This tab only has Windows' own wear counter. A bare 0 on a SATA or USB drive can
  // mean "not reported", and a hard disk has no wear, so neither is shown as a fact.
  // Drive Health reads the drive itself.
  function windowsWear(x) {
    const w = x.wearPct == null ? NaN : Number(x.wearPct);
    if (!Number.isFinite(w) || /hdd/i.test(x.media || '') || (w === 0 && !/nvme/i.test(x.bus || ''))) return '';
    return w + '%';
  }
  function computeInsights(d) {
    const out = [];
    const mem = d.memory || {};
    const mods = arr(mem.modules);
    const cpu = d.cpu || {};
    const b = d.board || {};
    const gpus = arr(d.graphics);
    const disks = arr(d.disks);

    // 1. Failing / worn storage (direct from SMART) — most important. When Drive
    // Health has read the drives, its verdict (SMART and any surface read test)
    // is the one that counts, so the two tabs never disagree.
    const bad = disks.map((x) => ({ x, s: driveSignal(x) })).filter((r) => r.s.level);
    const dh = window.tmDriveWorst ? window.tmDriveWorst() : null;
    if (dh && dh.label === 'Failing' && !bad.some((r) => r.s.level === 'crit')) bad.push({ x: { model: dh.model }, s: { level: 'crit', why: 'Drive Health ' + dh.pct + '% (Failing, based on ' + dh.basis + ')' } });
    else if (dh && dh.label === 'Caution' && !bad.length) bad.push({ x: { model: dh.model }, s: { level: 'warn', why: 'Drive Health ' + dh.pct + '% (Caution, based on ' + dh.basis + ')' } });
    const crit = bad.filter((r) => r.s.level === 'crit');
    const worn = bad.filter((r) => r.s.level === 'warn');
    if (crit.length) {
      out.push({
        id: 'drive-failing', sev: 'crit', icon: 'drive', tag: 'Back up now',
        title: crit.length === 1 ? 'A drive is failing' : crit.length + ' drives are failing',
        found: crit.map((r) => (r.x.model || 'Drive') + ' — ' + r.s.why).join('; ') + '. This can fail with little warning.',
        doText: "Back up the user's files before any other work, then image if time allows, and quote a replacement.",
      });
    } else if (worn.length) {
      out.push({
        id: 'drive-wearing', sev: 'warn', icon: 'drive', tag: 'Watch',
        title: 'A drive is wearing out',
        found: worn.map((r) => (r.x.model || 'Drive') + ' — ' + r.s.why).join('; ') + '.',
        doText: 'Back up and plan a replacement soon; keep an eye on SMART health.',
      });
    }

    // 2. Low RAM / bottleneck (total RAM; discrete-GPU aware).
    const totalGB = mem.totalGB;
    if (totalGB != null && totalGB <= 8.9) {
      const dgpu = gpus.find((g) => isDiscreteGpu(g.name));
      if (dgpu) {
        out.push({
          id: 'ram-bottleneck', sev: 'warn', icon: 'memory', tag: 'Upgrade',
          title: 'RAM is the likely bottleneck',
          found: 'A ' + (cpu.name ? cpu.name.replace(/\(R\)|\(TM\)/g, '').trim() : 'capable CPU') + ' paired with ' + (dgpu.name || 'a discrete GPU') + ' is held back by only ' + Math.round(totalGB) + ' GB of RAM — modern games and heavy multitasking will stutter and swap to disk.',
          doText: 'Fit 16 GB as 2 × 8 GB (dual-channel) — the biggest real-world gain for the money on this build.',
        });
      } else {
        out.push({
          id: 'ram-low', sev: 'warn', icon: 'memory', tag: 'Upgrade',
          title: 'Low memory for modern Windows',
          found: 'Only ' + Math.round(totalGB) + ' GB of RAM — tight for Windows 11 with a browser and apps open.',
          doText: 'Recommend 16 GB (ideally 2 × 8 GB dual-channel) for a smoother everyday experience.',
        });
      }
    }

    // 3. Single-channel memory (one stick, spare slots).
    const used = mem.usedSlots != null ? mem.usedSlots : mods.length;
    const total = mem.totalSlots;
    if (used === 1 && total && total > 1) {
      out.push({
        id: 'single-channel', sev: 'warn', icon: 'puzzle', tag: 'Easy win',
        title: 'Memory is running single-channel',
        found: 'One stick is populated with ' + (total - used) + ' slot' + (total - used === 1 ? '' : 's') + ' free. Single-channel can cost 10–30% in games and on any integrated graphics.',
        doText: 'Add a matched second stick to run dual-channel. A kit of two matched sticks is the safest way to guarantee it.',
      });
    }

    // 4. Memory profile (XMP/EXPO) likely off — inferred from rated vs actual speed.
    let xmp = null;
    for (const m of mods) {
      if (m.speedMHz && m.configuredMHz && m.configuredMHz < m.speedMHz * 0.95) {
        if (!xmp || m.speedMHz > xmp.speedMHz) xmp = m;
      }
    }
    if (xmp) {
      out.push({
        id: 'xmp-off', sev: 'warn', icon: 'chip', tag: 'BIOS',
        title: 'Memory profile (XMP/EXPO) looks off',
        found: 'The RAM is rated ' + xmp.speedMHz + ' MHz but running at ' + xmp.configuredMHz + ' MHz — the stock speed, so the XMP/DOCP/EXPO profile is almost certainly disabled.',
        doText: 'Enable the memory profile in BIOS to get the speed the customer paid for. (Confirm stability afterwards.)',
      });
    }

    // 5. Secure Boot off (direct read).
    if (b.secureBoot === false) {
      out.push({
        id: 'secureboot-off', sev: 'info', icon: 'lock', tag: 'Note',
        title: 'Secure Boot is off',
        found: 'Secure Boot is disabled — it’s required for some Windows 11 security features and a few anti-cheat games.',
        doText: 'Enable it in BIOS if the customer wants it, only after confirming Windows is installed in UEFI mode.',
      });
    }

    // 6. Data-gathering gaps — never let an UNMEASURED domain read as "healthy".
    // The Storage/SMART cmdlets return nothing without admin rights (or when the
    // Storage service is unavailable); flag that explicitly so the empty-state
    // "all look healthy" lead and the Syncro note can't imply a drive was checked.
    if (!disks.length) {
      out.push({
        id: 'no-disk-data', sev: 'info', icon: 'drive', tag: 'Incomplete',
        title: 'Drive health could not be read',
        found: 'No physical-disk / SMART data came back — usually because the scan ran without administrator rights, or the Storage service was unavailable.',
        doText: 'Re-run TM Toolset as administrator and re-check before giving the drive a clean bill of health.',
      });
    }
    if (mem.totalGB == null && !mods.length) {
      out.push({
        id: 'no-mem-data', sev: 'info', icon: 'memory', tag: 'Incomplete',
        title: 'Memory details could not be read',
        found: 'No RAM module information came back, so the capacity, channel and speed checks could not run.',
        doText: 'Re-run as administrator for a full memory assessment.',
      });
    }

    return out;
  }

  const SEV_RANK = { crit: 0, warn: 1, info: 2, ok: 3 };
  function insightsSyncroHtml(list) {
    const e = window.tmEsc || ((s) => ('' + s));
    const out = ['<p><strong>TM Toolset — System insights</strong><br>' + e(new Date().toLocaleString('en-GB')) + '</p>'];
    if (!list.length) { out.push('<p>No issues flagged — the system looks healthy.</p>'); }
    else {
      out.push('<ul>');
      for (const i of list) out.push('<li><strong>' + e(i.title) + '</strong> — ' + e(i.found) + ' <em>What to do:</em> ' + e(i.doText) + '</li>');
      out.push('</ul>');
    }
    out.push('<p><em>Generated by TM Toolset · Technical Merritt Computer Services</em></p>');
    return out.join('\n');
  }
  function renderInsights(list) {
    const panel = el('section', 'insights');
    const head = el('div', 'insights__head');
    const title = el('div', 'insights__title');
    title.appendChild(el('span', 'insights__dot'));
    title.appendChild(document.createTextNode('Insights & recommendations'));
    head.appendChild(title);
    const counts = el('div', 'insights__count');
    const nCrit = list.filter((i) => i.sev === 'crit').length;
    const nWarn = list.filter((i) => i.sev === 'warn').length;
    const nInfo = list.filter((i) => i.sev === 'info').length;
    if (nCrit) counts.appendChild(el('span', 'pill pill--crit', nCrit + ' urgent'));
    if (nWarn) counts.appendChild(el('span', 'pill pill--warn', nWarn + (nWarn === 1 ? ' worth fixing' : ' worth fixing')));
    if (nInfo) counts.appendChild(el('span', 'pill pill--info', nInfo + ' note' + (nInfo === 1 ? '' : 's')));
    if (list.length) head.appendChild(counts);
    panel.appendChild(head);

    if (!list.length) {
      // "Drives look healthy" only when Drive Health has read them and agrees.
      const dh = window.tmDriveWorst ? window.tmDriveWorst() : null;
      panel.appendChild(el('p', 'insights__lead', dh && dh.label === 'Healthy' && !dh.unknown
        ? 'Nothing needs attention — RAM, drives, memory speed and Secure Boot all look healthy.'
        : 'Nothing needs attention in RAM, memory speed and Secure Boot, and Windows reports no drive faults. ' + (dh && dh.unknown ? 'Drive Health could not read the health of ' + dh.unknown + ' drive' + (dh.unknown === 1 ? '' : 's') + '.' : 'Open Drive Health for the full drive check.')));
      return panel;
    }
    panel.appendChild(el('p', 'insights__lead', 'We looked past the spec sheet and found a few things worth acting on — most important first.'));

    const cards = el('div', 'insights__cards');
    const sorted = list.slice().sort((a, b) => SEV_RANK[a.sev] - SEV_RANK[b.sev]);
    for (const i of sorted) {
      const cd = el('div', 'ins-card ins-card--' + i.sev);
      const top = el('div', 'ins-card__top');
      const ic = el('div', 'ins-ic ins-ic--' + i.sev);
      if (window.TMIcon) ic.appendChild(window.TMIcon(i.icon));
      top.appendChild(ic);
      const body = el('div', 'ins-card__body');
      const h = el('p', 'ins-card__title');
      h.appendChild(document.createTextNode(i.title));
      if (i.tag) h.appendChild(el('span', 'ins-tag ins-tag--' + i.sev, i.tag));
      body.appendChild(h);
      body.appendChild(el('p', 'ins-card__found', i.found));
      const todo = el('p', 'ins-card__do');
      todo.appendChild(el('b', null, 'What to do: '));
      todo.appendChild(document.createTextNode(i.doText));
      body.appendChild(todo);
      top.appendChild(body);
      cd.appendChild(top);
      cards.appendChild(cd);
    }
    panel.appendChild(cards);

    if (window.tmSyncroPost) {
      const acts = el('div', 'insights__acts');
      const btn = el('button', 'btn btn--ghost btn--sm', 'Send insights to Syncro');
      btn.type = 'button';
      btn.addEventListener('click', () => window.tmSyncroPost(btn, 'TM Toolset — System insights', insightsSyncroHtml(sorted)));
      acts.appendChild(btn);
      panel.appendChild(acts);
    }
    return panel;
  }

  function render(d, opts) {
    opts = opts || {};
    const partial = !!opts.partial;
    // The custom build check (build-check-ui.js) and the part swap's asset
    // update (part-swap-ui.js) read the same facts.
    setTimeout(() => { try { window.dispatchEvent(new CustomEvent('tm-inform', { detail: { partial } })); } catch { /* ignore */ } }, 0);
    els.status.hidden = true;
    els.error.hidden = true;
    els.content.hidden = false;
    els.content.innerHTML = '';

    // Progressive banner: while the fast pass is on screen, say what's still
    // coming; if the full pass failed, keep the specs and flag the gap.
    if (opts.error) {
      const note = el('section', 'info-card info-card--span info-gather info-gather--warn');
      note.appendChild(el('span', 'info-gather__txt',
        'Hardware above is complete. Couldn’t gather installed software, security, network and history: ' + opts.error));
      els.content.appendChild(note);
    } else if (partial) {
      const note = el('section', 'info-card info-card--span info-gather');
      const spin = el('span', 'info-gather__spin');
      const txt = el('span', 'info-gather__txt', 'Hardware ready. Still gathering installed software, security, network and history…');
      note.appendChild(spin);
      note.appendChild(txt);
      els.content.appendChild(note);
    }

    const os = d.os || {};
    const c = d.computer || {};
    const cpu = d.cpu || {};
    const b = d.board || {};
    const mem = d.memory || {};
    const sec = d.security || {};
    const net = d.network || {};
    const hist = d.history || {};

    // Operating System
    const osCard = card('Operating System');
    osCard.appendChild(
      kvGrid([
        ['Name', os.name],
        ['Edition / version', [os.displayVersion, os.version].filter(Boolean).join('  ·  ')],
        ['Build', os.build],
        ['Architecture', os.arch],
        ['Install date', os.installDate],
        ['Last boot', os.lastBoot],
        ['Uptime', os.uptimeHours != null ? os.uptimeHours + ' hours' : null],
        ['Boot mode', os.bootMode],
        ['Logged-in user', os.loggedInUser],
        ['Activation', os.activation],
      ])
    );

    // Hardware
    const hw = card('Hardware');
    hw.appendChild(
      kvGrid([
        ['Manufacturer', c.manufacturer],
        ['Model', c.model],
        ['Type', c.systemType],
        ['Serial', c.serial],
        ['CPU', cpu.name],
        ['Cores / threads', [cpu.cores, cpu.logical].filter((x) => x != null).join(' / ')],
        ['Max clock', cpu.maxClockMHz ? cpu.maxClockMHz + ' MHz' : null],
        ['Motherboard', [b.manufacturer, b.product].filter(Boolean).join(' ')],
        ['BIOS', [b.biosVersion, b.biosDate].filter(Boolean).join('  ·  ')],
        ['Secure Boot', yesNo(b.secureBoot, 'On', 'Off')],
        ['TPM', yesNo(b.tpm, 'Present', 'Not present')],
        ['Memory', memorySummary(mem, arr(mem.modules))],
      ])
    );
    const mods = arr(mem.modules);
    if (mods.length) {
      hw.appendChild(el('h4', 'info-sub', 'Memory modules'));
      hw.appendChild(
        table(
          ['Slot', 'Capacity', 'Type', 'Speed', 'Form factor', 'Part number'],
          mods.map((m) => [
            m.slot,
            m.capacityGB != null ? m.capacityGB + ' GB' : '',
            m.generation || '',
            memSpeed(m),
            m.formFactor || '',
            m.partNumber,
          ])
        )
      );
      hw.appendChild(el('p', 'info-line', upgradeNote(mem, mods)));
    }
    const gpus = arr(d.graphics);
    if (gpus.length) {
      hw.appendChild(el('h4', 'info-sub', 'Graphics & displays'));
      hw.appendChild(
        table(
          ['Adapter', 'Driver', 'Resolution', 'Refresh'],
          gpus.map((g) => [g.name, [g.driverVersion, g.driverDate].filter(Boolean).join('  '), g.resolution, g.refreshHz ? g.refreshHz + ' Hz' : ''])
        )
      );
    }
    // Disks & volumes
    let dkCard = null;
    const disks = arr(d.disks);
    const vols = arr(d.volumes);
    if (disks.length || vols.length) {
      dkCard = card('Disks & volumes');
      if (disks.length) {
        dkCard.appendChild(
          table(
            ['Drive', 'Type', 'Bus', 'Size', 'Health', 'Wear (Windows)'],
            disks.map((x) => [x.model, x.media, x.bus, x.sizeGB ? x.sizeGB + ' GB' : '', x.health, windowsWear(x)])
          )
        );
      }
      if (vols.length) {
        dkCard.appendChild(el('h4', 'info-sub', 'Volumes'));
        dkCard.appendChild(
          table(
            ['Drive', 'Label', 'File system', 'Free', 'Size', 'Free %'],
            vols.map((v) => [v.drive, v.label, v.fs,
              v.freeGB != null ? v.freeGB + ' GB' : 'Unknown',
              v.sizeGB != null ? v.sizeGB + ' GB' : 'Unknown',
              v.freePct != null ? v.freePct + '%' : 'Unknown'])
          )
        );
      }
    }

    // Security / Network / History / Installed programs come from the full
    // pass only. In the partial view they're absent from the data, so skip
    // them entirely rather than render empty "none" cards.
    let sc = null;
    let nc = null;
    let hc = null;
    let pc = null;
    if (!partial) {
    // Security
    sc = card('Security');
    sc.appendChild(
      kvGrid([
        ['Default browser', d.defaultBrowser],
        ['UAC', yesNo(sec.uac, 'Enabled', 'Disabled')],
        ['Defender real-time', yesNo(sec.defenderRTP, 'On', 'Off')],
        // A huge number means Defender is not the antivirus in use, not a real age.
        ['Definitions age', sec.defenderSigAge != null && Number(sec.defenderSigAge) <= 3650 ? sec.defenderSigAge + ' days' : null],
        ['BitLocker (system drive)', sec.bitlocker],
      ])
    );
    const fw = arr(sec.firewall);
    if (fw.length) sc.appendChild(el('p', 'info-line', 'Firewall — ' + fw.map((f) => `${f.profile}: ${f.enabled ? 'on' : 'off'}`).join(', ')));
    const avs = arr(sec.avProducts);
    if (avs.length) sc.appendChild(el('p', 'info-line', 'Antivirus — ' + avs.map((a) => `${a.name}${a.active ? ' (active)' : ' (inactive)'}`).join(', ')));
    // Network
    nc = card('Network');
    nc.appendChild(
      kvGrid([
        // Windows' own view of the first network profile, not a connection test.
        ['Windows network status', net.status],
        ['Proxy', net.proxy || 'None'],
        ['Hosts-file entries', net.hostsCount],
      ])
    );
    const adapters = arr(net.adapters);
    if (adapters.length) {
      nc.appendChild(
        table(
          ['Adapter', 'Status', 'IPv4', 'MAC', 'DHCP'],
          adapters.map((a) => [a.name || a.desc, a.status, a.ipv4, a.mac, a.dhcp])
        )
      );
    }
    // History
    hc = card('History');
    hc.appendChild(
      kvGrid([
        ['System Restore', hist.restoreEnabled],
        ['Shadow copies', hist.shadowCopies],
        ['Crash dumps (BSOD)', hist.bsodDumps],
        ['Unexpected shutdowns (30d)', hist.unexpectedShutdowns],
      ])
    );
    const usb = arr(hist.usbDevices);
    if (usb.length) hc.appendChild(el('p', 'info-line', 'USB devices seen — ' + usb.slice(0, 12).join(', ')));
    // Installed programs — with a live filter (this is the longest list here)
    const progs = arr(d.programs);
    pc = card(`Installed programs (${progs.length})`);
    if (progs.length) {
      const search = el('input', 'logs-search info-progsearch');
      search.type = 'search';
      search.placeholder = 'Filter by name or publisher…';
      search.setAttribute('aria-label', 'Filter installed programs');
      const count = el('p', 'muted info-progcount', progs.length + ' programs');
      const tbl = table(
        ['Name', 'Version', 'Publisher', 'Installed'],
        progs.map((p) => [p.name, p.version, p.publisher, p.installed])
      );
      const bodyRows = Array.from(tbl.tBodies[0] ? tbl.tBodies[0].rows : []);
      const hay = progs.map((p) => ((p.name || '') + ' ' + (p.publisher || '')).toLowerCase());
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        let shown = 0;
        bodyRows.forEach((tr, i) => {
          const vis = !q || hay[i].indexOf(q) >= 0;
          tr.style.display = vis ? '' : 'none';
          if (vis) shown++;
        });
        count.textContent = q ? (shown + ' of ' + progs.length + ' programs') : (progs.length + ' programs');
      });
      pc.appendChild(search);
      pc.appendChild(count);
      pc.appendChild(tbl);
    } else {
      pc.appendChild(el('p', 'muted', 'No installed programs were enumerated.'));
    }
    } // end if (!partial)

    // Lay out the cards: Hardware full-width first (it's what a tech checks
    // first, and its wide tables earn the room), then the four short cards pair
    // two-per-row, then the remaining wide cards. Spanning the data-heavy cards
    // keeps every row full, so no short card is stranded beside a tall one.
    hw.classList.add('info-card--span');
    if (dkCard) dkCard.classList.add('info-card--span');
    if (pc) pc.classList.add('info-card--span');
    // Insights panel spans the full width and leads the page — the "so what?"
    // above the spec cards. It draws on security/network/history, so compute it
    // only once the full pass is in (never on the partial hardware-only view).
    if (!partial) {
      try {
        const insights = computeInsights(d);
        const panel = renderInsights(insights);
        panel.classList.add('info-card--span');
        els.content.appendChild(panel);
      } catch (e) { /* never let an insight error hide the specs */ }
    }
    [hw, osCard, sc, nc, hc, dkCard, pc].forEach((cardEl) => cardEl && els.content.appendChild(cardEl));
  }

  async function exportText() {
    if (!data) return;
    try {
      // The ticket number (when one is loaded) goes in the suggested file name.
      const tk = window.activeTicket && window.activeTicket.get();
      const res = await window.inform.exportText(data, { ticket: tk && tk.number != null ? String(tk.number) : '' });
      if (res && res.ok && res.data && res.data.path) toast('Saved:\n' + res.data.path);
      else if (res && !res.ok && !res.cancelled) toast((res && res.error) || 'The file could not be saved. Try again.', 'error');
    } catch (err) {
      toast('The file could not be saved: ' + ((err && err.message) || err), 'error');
    }
  }

  // The note "Send to Syncro" posts: a short summary of this PC, built here rather
  // than copied off the page. It leaves out the logged-in user, the network
  // adapters' MAC addresses, the USB device history and the list of programs.
  function summarySyncroHtml(d) {
    d = d || {};
    const e = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const os = d.os || {};
    const c = d.computer || {};
    const cpu = d.cpu || {};
    const mem = d.memory || {};
    const sec = d.security || {};
    const out = ['<p><strong>TM Toolset — System Information</strong><br>' + e(new Date().toLocaleString('en-GB')) + '</p>', '<ul>'];
    const li = (k, v) => { if (v != null && v !== '') out.push('<li><strong>' + e(k) + ':</strong> ' + e(v) + '</li>'); };
    li('Windows', [os.name, os.displayVersion, os.build ? '(build ' + os.build + ')' : ''].filter(Boolean).join(' '));
    li('Activation', os.activation);
    li('Model', [c.manufacturer, c.model].filter(Boolean).join(' '));
    li('Serial', c.serial);
    li('Processor', cpu.name);
    li('Memory', mem.totalGB != null ? memorySummary(mem, arr(mem.modules)) : null);
    li('Graphics', arr(d.graphics).map((g) => g && g.name).filter(Boolean).join('; '));
    for (const x of arr(d.disks)) {
      li('Drive', [x.model, x.sizeGB ? x.sizeGB + ' GB' : '', x.media, x.health ? 'health: ' + x.health : '', windowsWear(x) ? 'wear ' + windowsWear(x) + ' (Windows’ counter)' : ''].filter(Boolean).join(' · '));
    }
    for (const v of arr(d.volumes)) {
      if (v && v.drive && v.freeGB != null && v.sizeGB != null) li('Volume ' + v.drive, v.freeGB + ' GB free of ' + v.sizeGB + ' GB');
    }
    if (d.fast) {
      out.push('</ul>', '<p><em>Software, security and network details were still being gathered when this was sent.</em></p>');
    } else {
      const avs = arr(sec.avProducts).filter((a) => a && a.name);
      li('Antivirus', avs.map((a) => a.name + (a.active ? ' (active)' : ' (inactive)')).join(', '));
      li('Defender real-time protection', yesNo(sec.defenderRTP, 'On', 'Off'));
      const fw = arr(sec.firewall).filter(Boolean);
      li('Firewall', fw.map((x) => x.profile + ': ' + (x.enabled ? 'on' : 'off')).join(', '));
      li('User Account Control', yesNo(sec.uac, 'Enabled', 'Disabled'));
      li('BitLocker (system drive)', sec.bitlocker);
      li('Installed programs', String(arr(d.programs).length));
      out.push('</ul>');
    }
    out.push('<p><em>Generated by TM Toolset · Technical Merritt Computer Services</em></p>');
    return out.join('\n');
  }

  function sendSummary() {
    if (!data) { toast('Let the information finish loading first.', 'error'); return; }
    if (window.tmSyncroPost) window.tmSyncroPost(els.syncro, 'TM Toolset — System Information', summarySyncroHtml(data));
  }

  // The address to record on a Syncro asset: one from an adapter that is connected,
  // never a self-assigned 169.254 address, and a real adapter before a virtual one.
  // Empty when nothing qualifies, so that no wrong address is saved.
  // The details "Save this PC to Syncro" sends, from the Information facts.
  // Keys must match Syncro's Computer asset field names exactly to populate.
  function assetProperties(d) {
    const os = d.os || {};
    const c = d.computer || {};
    const cpu = d.cpu || {};
    const mem = d.memory || {};
    const board = d.board || {};
    const gpus = arr(d.graphics).map((x) => x.name).filter(Boolean).join('; ');
    const disks = arr(d.disks)
      .map((x) => [x.model, x.sizeGB ? x.sizeGB + ' GB' : '', x.media].filter(Boolean).join(' '))
      .join('; ');
    const ip = assetIp(d.network && d.network.adapters);
    const osStr = [os.name, os.displayVersion].filter(Boolean).join(' ');

    // Keys must match Syncro's Computer asset field names exactly to populate.
    // "Serial" / "Serial Number" = the BIOS/system serial (Dell/Lenovo service tag).
    const properties = {
      'Serial Number': c.serial,
      Serial: c.serial,
      OS: osStr ? osStr + (os.build ? ` (build ${os.build})` : '') : undefined,
      CPU: cpu.name,
      RAM: mem.totalGB != null
        ? mem.totalGB + ' GB' + (() => {
            const g = [...new Set(arr(mem.modules).map((m) => m.generation).filter(Boolean))];
            return g.length ? ' ' + g.join('/') : '';
          })()
        : undefined,
      Video: gpus,
      Disks: disks,
      Board: [board.manufacturer, board.product].filter(Boolean).join(' '),
      BIOS: [board.biosVersion, board.biosDate].filter(Boolean).join('  '),
      Installed: os.installDate,
      Licenses: os.activation,
      IP: ip,
    };
    Object.keys(properties).forEach((k) => (properties[k] == null || properties[k] === '') && delete properties[k]);
    return properties;
  }

  function assetIp(adapters) {
    const live = arr(adapters).filter((a) => a && a.status === 'Up' && a.ipv4 && !/^169\.254\./.test(String(a.ipv4)));
    const isVirtual = (a) => /^vEthernet/i.test(String(a.name || '')) || /virtualbox|vmware|hyper-v/i.test(String(a.name || '') + ' ' + String(a.desc || ''));
    const pick = live.find((a) => !isVirtual(a)) || live[0];
    return pick ? String(pick.ipv4) : '';
  }
  // computeInsights and isDiscreteGpu are shared with the customer report (each
  // insight has a fixed id the report words for the customer).
  window.TMInform = {
    summarySyncroHtml: summarySyncroHtml, assetIp: assetIp, computeInsights: computeInsights, isDiscreteGpu: isDiscreteGpu,
    assetProperties: assetProperties,
    // The facts read so far (null until the Information tab has read this PC).
    facts: () => data,
    // Start reading this PC if the Information tab has not been opened yet.
    ensure: () => { if (!data && !loading) load(); },
    // "Save this PC to Syncro", for the part swap when it cannot update the asset itself.
    openAssetSave: () => openAssetModal(),
  };

  // ---- Save this PC to Syncro: find it, then update it or create it, and link it to the ticket ----
  // The state part of the dialog (Checking Syncro, Not in Syncro yet, Already saved,
  // Under a different customer) is shared with the Apple devices tab: asset-save-ui.js.
  let assetCtl = null;
  let assetOpening = false;

  async function openAssetModal() {
    if (!data) {
      toast('Let the information finish loading first.', 'error');
      return;
    }
    const tk = window.activeTicket && window.activeTicket.get();
    if (!tk || !tk.customerId || !tk.id) {
      toast('Load a ticket in the top bar first (so we know the customer).', 'error');
      const input = document.getElementById('ticketInput');
      if (input) input.focus();
      return;
    }
    if (!assetCtl || assetOpening) return;
    assetOpening = true;
    els.createAsset.disabled = true;
    try {
      let types = null;
      try {
        const res = await window.syncro.assetTypes();
        if (res && res.ok && Array.isArray(res.types)) {
          if (!res.types.length) {
            toast('No asset types in Syncro yet. Create one under Admin, then Asset Types, then try again.', 'error');
            return;
          }
          types = res.types;
        }
      } catch { types = null; }
      // The ticket may have changed while the list loaded.
      const now = window.activeTicket && window.activeTicket.get();
      if (!now || String(now.id) !== String(tk.id)) { toast('The ticket in the top bar changed. Try again.', 'error'); return; }
      assetCtl.setTypes(types); // no list: the technician types the asset type's name
      const c = data.computer || {};
      els.assetName.value = [c.manufacturer, c.model].filter(Boolean).join(' ').trim() || 'PC';
      els.assetTarget.textContent = `Customer: ${tk.customerName}`;
      // Bind the dialog to the ticket and customer it is showing, so a ticket change in
      // the top bar before saving can't silently write the asset to another customer.
      els.assetModal.dataset.customerId = String(tk.customerId);
      els.assetModal.dataset.customerName = tk.customerName || '';
      els.assetModal.dataset.ticketId = String(tk.id);
      els.assetModal.hidden = false;
      assetCtl.open(tk, c.serial);
    } catch (err) {
      toast('Asset error: ' + ((err && err.message) || err), 'error');
    } finally {
      assetOpening = false;
      els.createAsset.disabled = false;
    }
  }

  function closeAssetModal() {
    if (assetCtl) assetCtl.close();
    els.assetModal.hidden = true;
  }

  // Is the dialog still for the ticket in the top bar?
  function assetTicketSame(tk) {
    return !!tk && !!tk.customerId && !els.assetModal.hidden &&
      String(tk.customerId) === els.assetModal.dataset.customerId && String(tk.id) === els.assetModal.dataset.ticketId;
  }

  // This PC is now in Syncro (or up to date there): the top bar's "This PC" check
  // (thispc-ui.js) looks again, so its chip and warning are right without a restart.
  function thisPcSaved() {
    try { if (window.tmThisPc && typeof window.tmThisPc.refresh === 'function') window.tmThisPc.refresh(); } catch { /* the check stays as it was */ }
  }

  // One save at a time: a double click or a held Enter starts one save, not several.
  let assetBusy = false;
  async function doCreateAsset() {
    if (!assetCtl || assetBusy) return;
    assetBusy = true;
    try { await saveAssetNow(); } finally { assetBusy = false; }
  }

  async function saveAssetNow() {
    const tk = window.activeTicket && window.activeTicket.get();
    if (!tk || !tk.customerId) {
      toast('No customer. Set a ticket first.', 'error');
      return;
    }
    // Guard against the active ticket having changed since the dialog opened:
    // otherwise the asset would be saved under a different customer than the
    // dialog shows (mirrors checklist-ui.js doPost()).
    if (!assetTicketSame(tk)) {
      toast('The ticket in the top bar changed. Open “Save this PC to Syncro” again for the current ticket.', 'error');
      closeAssetModal();
      return;
    }
    const plan = assetCtl.plan();
    if (!plan) return;
    const type = plan.update ? {} : assetCtl.typeChoice();
    if (!type) {
      assetCtl.showError('Choose or type an asset type, then try again.');
      assetCtl.focusType();
      return;
    }
    // This opening of the dialog: a result that comes back after it was closed is not written into it.
    const my = assetCtl.session();
    const stale = () => assetCtl.session() !== my;
    const name = (els.assetName.value || '').trim() || 'PC';
    const c = data.computer || {};
    const properties = assetProperties(data);

    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Save this PC to Syncro'))) return;
    // The question may have taken a while: check the ticket again.
    if (stale() || !assetTicketSame(window.activeTicket && window.activeTicket.get())) {
      toast('The ticket in the top bar changed. Nothing was saved. Open “Save this PC to Syncro” again for the current ticket.', 'error');
      closeAssetModal();
      return;
    }
    let confirmedManaged = false;
    if (plan.managed) {
      confirmedManaged = await window.tmConfirm({ title: 'Your Syncro agent looks after this PC', message: 'The Syncro agent keeps this asset up to date itself. Updating it here replaces the name, serial number and the details this app sends. Update it anyway?', okLabel: 'Update it', cancelLabel: 'Leave it' });
      if (stale()) return;
      if (!confirmedManaged) { assetCtl.showError('Nothing was saved.'); return; }
      if (!assetTicketSame(window.activeTicket && window.activeTicket.get())) { toast('The ticket in the top bar changed. Nothing was saved.', 'error'); closeAssetModal(); return; }
    }
    assetCtl.saving(true);
    const say = (m, k) => { if (!window.tmAssetSave.quiet()) toast(m, k); };
    // A save that finished after the dialog was closed: say what happened, for the ticket it was made for.
    const lateResult = (res) => {
      if (res && res.ok) {
        say(window.tmAssetSave.resultText(res.data, tk), res.data && res.data.linked && !res.data.warning ? undefined : 'error');
        if (window.TMJobs) window.TMJobs.signal('asset', { text: 'Saved to Syncro', kind: 'ok' });
        thisPcSaved();
      } else {
        say('Saving to Syncro' + (tk.number != null && tk.number !== '' ? ' for ticket #' + tk.number : '') + ' did not work. ' + ((res && (res.error || res.message)) || ''), 'error');
      }
    };
    try {
      // expectCustomerId is only a check: main still takes the customer from the ticket in Syncro,
      // and refuses if it is not the customer this dialog named.
      const payload = Object.assign({ ticketId: tk.id, expectCustomerId: tk.customerId, assetId: plan.assetId, name, serial: c.serial, properties, checkedOther: plan.checkedOther, createUnchecked: plan.createUnchecked, confirmedManaged, kind: 'pc' }, type);
      let res = await window.syncro.saveAsset(payload);
      if (stale()) { lateResult(res); return; }
      // Syncro says the agent looks after it, which the first check did not show: ask, then try once more.
      if (res && !res.ok && res.managed && !confirmedManaged) {
        assetCtl.saving(false);
        const go = await window.tmConfirm({ title: 'Your Syncro agent looks after this PC', message: 'The Syncro agent keeps this asset up to date itself. Updating it here replaces the name, serial number and the details this app sends. Update it anyway?', okLabel: 'Update it', cancelLabel: 'Leave it' });
        if (stale()) return;
        if (!go || !assetTicketSame(window.activeTicket && window.activeTicket.get())) { assetCtl.showError('Nothing was saved.'); return; }
        assetCtl.saving(true);
        res = await window.syncro.saveAsset(Object.assign({}, payload, { confirmedManaged: true }));
        if (stale()) { lateResult(res); return; }
      }
      if (res && res.ok) {
        const said = assetCtl.showResult(res.data);
        say(said, res.data && res.data.linked && !res.data.warning ? undefined : 'error');
        if (window.TMJobs) window.TMJobs.signal('asset', { text: 'Saved to Syncro', kind: 'ok' });
        thisPcSaved();
      } else {
        const why = (res && (res.error || res.message)) || 'Could not save to Syncro. Try again.';
        assetCtl.saving(false);
        assetCtl.showError(why);
        say(why, 'error');
      }
    } catch (err) {
      if (!stale()) {
        assetCtl.saving(false);
        assetCtl.showError('Something went wrong in the app. Try again.');
      }
      say('Asset error: ' + ((err && err.message) || err), 'error');
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.status = $('#infoStatus');
    els.statusText = $('#infoStatusText');
    els.error = $('#infoError');
    els.errorDetail = $('#infoErrorDetail');
    els.content = $('#infoContent');
    els.refresh = $('#infoRefresh');
    els.export = $('#infoExport');
    els.syncro = $('#infoSyncro');
    els.retry = $('#infoRetry');
    els.createAsset = $('#infoCreateAsset');
    els.assetModal = $('#assetModal');
    els.assetType = $('#assetType');
    els.assetName = $('#assetName');
    els.assetTarget = $('#assetTarget');
    els.assetCreate = $('#assetCreate');
    els.assetCancel = $('#assetCancel');
    if (!els.content) return;

    els.refresh && els.refresh.addEventListener('click', load);
    els.retry && els.retry.addEventListener('click', load);
    els.export && els.export.addEventListener('click', exportText);
    els.syncro && els.syncro.addEventListener('click', sendSummary);
    els.createAsset && els.createAsset.addEventListener('click', openAssetModal);
    els.assetCreate && els.assetCreate.addEventListener('click', doCreateAsset);
    els.assetCancel && els.assetCancel.addEventListener('click', closeAssetModal);
    els.assetModal &&
      els.assetModal.addEventListener('click', (e) => {
        if (e.target === els.assetModal) closeAssetModal();
      });
    // Escape closes it and Tab stays inside it (shared rules in ui-prompt.js).
    if (els.assetModal && window.tmModal) window.tmModal.attach(els.assetModal, closeAssetModal);
    if (els.assetModal && window.tmAssetSave) {
      assetCtl = window.tmAssetSave.attach({ overlay: els.assetModal, primary: els.assetCreate, cancel: els.assetCancel, typeSelect: els.assetType, nameInput: els.assetName, kind: 'pc' });
    }
    // A different ticket means a different customer (or a different ticket to link to):
    // close the dialog so the technician reopens it and sees what will be saved where.
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange(() => { if (els.assetModal && !els.assetModal.hidden) closeAssetModal(); });
    }

    if (window.inform && window.inform.onProgress) {
      window.inform.onProgress((msg) => {
        if (loading) els.statusText.textContent = 'Gathering: ' + msg + '…';
      });
    }

    // Defer the system-information collector until the Information tab is first
    // opened. The panel is hidden at boot, so running the full PowerShell
    // collector on startup is wasted work that slows first paint.
    const infoTab = document.querySelector('.tab[data-tab="information"]');
    if (infoTab) {
      let started = false;
      infoTab.addEventListener('click', () => {
        if (!started) {
          started = true;
          load();
        }
      });
    } else {
      load();
    }
  });
})();
