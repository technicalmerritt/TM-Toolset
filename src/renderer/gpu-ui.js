'use strict';

// GPU toolkit tab. Lazy-loads on first open (mirrors inform.js), reads the
// read-only collector via window.gpu.read(), and renders four cards:
//   A Current graphics   B Upgrade advisor   C Driver cleanup (DDU)   D Stress test & checks
// No inline JS anywhere (CSP script-src 'self'); all behaviour via addEventListener.
// Network I/O stays in main: Syncro through window.tmSyncroPost / window.syncro,
// external pages only through window.sys.openUrl.
(function () {
  const els = {};
  let data = null;
  let loading = false;
  let selectedOpt = null; // the advisor option currently chosen for the estimate

  // Live-sensors state (Phase 2). Only ever one monitor runs; it's opt-in
  // (Start/Stop) and stops when the tab is left or the window closes.
  const live = { running: false, gotData: false, off: null, watchdog: null, hist: {}, tileEls: {}, els: {}, full: false, vramTotalMB: null };

  function $(s) { return document.querySelector(s); }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  // PowerShell can wrap a failed collector block as a one-element array holding
  // null (e.g. @($null)), so always drop non-object entries before reading them.
  function objArr(v) { return arr(v).filter((x) => x && typeof x === 'object'); }

  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3200);
  }

  // ---------- pure logic (unit-tested in scratchpad/gpu-logic.test.js) ----------

  const TM = () => window.TM_GPU || { gpuIndex: [], cpuFeed: { entries: [] }, priceBandsUsedGBP: [], priceBandsNewGBP: [] };

  // Lowercase, drop vendor noise, keep hyphens (CPU model numbers need them).
  function normName(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/\(r\)|\(tm\)|\u00ae|\u2122/g, ' ')
      .replace(/\bnvidia\b|\bgeforce\b|\bamd\b|\bradeon\b|\bintel\b|\blaptop gpu\b|\bgraphics\b|\bseries\b/g, ' ')
      .replace(/[^a-z0-9 -]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Best GPU match: longest alias that is a substring of the normalised name.
  function matchGpu(name) {
    const db = TM().gpuIndex || [];
    const n = normName(name);
    if (!n) return null;
    let best = null;
    let bestLen = 0;
    for (const g of db) {
      for (const a of g.aliases || []) {
        const na = normName(a);
        if (na && n.indexOf(na) >= 0 && na.length > bestLen) { best = g; bestLen = na.length; }
      }
    }
    return best;
  }

  function matchCpuFeed(cpuName) {
    const n = normName(cpuName);
    if (!n) return null;
    for (const e of (TM().cpuFeed && TM().cpuFeed.entries) || []) {
      for (const m of e.match || []) {
        if (n.indexOf(String(m).toLowerCase()) >= 0) return e.feedIndex;
      }
    }
    return null;
  }

  function upliftPct(oldG, newG) {
    if (!oldG || !newG || !oldG.index) return null;
    return Math.round((newG.index / oldG.index - 1) * 100);
  }

  function upliftBand(pct) {
    if (pct == null) return '';
    if (pct >= 120) return 'future-proofing';
    if (pct >= 70) return 'a big jump';
    if (pct >= 30) return 'noticeably smoother';
    if (pct >= 10) return 'a modest step up';
    return 'a sidegrade — not worth it';
  }

  // Buyable cards meaningfully faster than the current one, spread across a
  // ladder from a modest step up to a halo upgrade, nearest-to-target and
  // de-duplicated. The fastest available card is always offered so the tech can
  // go as far as the customer's budget allows (not capped at a mid-tier pick).
  function suggestUpgrades(oldG) {
    if (!oldG || !oldG.index) return [];
    const cands = (TM().gpuIndex || []).filter((g) => g.index > oldG.index * 1.1 && g.name !== oldG.name);
    if (!cands.length) return [];
    const targets = [1.4, 1.85, 2.5, 3.5, 5, 7].map((m) => oldG.index * m);
    const picks = [];
    for (const t of targets) {
      let best = null;
      let bestD = Infinity;
      for (const g of cands) {
        if (picks.indexOf(g) >= 0) continue;
        const d = Math.abs(g.index - t);
        if (d < bestD) { bestD = d; best = g; }
      }
      if (best && picks.indexOf(best) < 0) picks.push(best);
    }
    // Always include the single fastest available card as the top halo option.
    const top = cands.reduce((a, b) => (b.index > a.index ? b : a), cands[0]);
    if (picks.indexOf(top) < 0) picks.push(top);
    picks.sort((a, b) => a.index - b.index);
    return picks.slice(0, 8);
  }

  function bandMatch(label, g) {
    const nl = normName(label);
    if ((g.aliases || []).some((a) => normName(a) === nl)) return true;
    return normName(g.name) === nl;
  }

  function priceBand(g) {
    if (!g) return null;
    for (const b of TM().priceBandsNewGBP || []) {
      if (bandMatch(b.card, g)) return b.band + ' new';
    }
    for (const b of TM().priceBandsUsedGBP || []) {
      for (const ex of b.examples || []) {
        if (bandMatch(ex, g)) return b.band + ' used';
      }
    }
    return null;
  }

  // Mid-point of a "£350–£480 used" style band, for the estimate price prefill.
  function bandMidpoint(bandStr) {
    if (!bandStr) return null;
    const nums = String(bandStr).match(/\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) return null;
    const vals = nums.map(Number);
    if (vals.length === 1) return Math.round(vals[0]);
    return Math.round((vals[0] + vals[1]) / 2);
  }

  // Offline CPU-bottleneck heuristic. Higher resolution softens the threshold.
  function bottleneck(cpuName, gpuIndex, horiz) {
    const feed = matchCpuFeed(cpuName);
    if (!feed || !gpuIndex) return { known: false };
    const res1080 = !horiz || horiz <= 1920;
    const thr = res1080 ? 1.15 : 1.3;
    if (gpuIndex > feed * thr) {
      return { known: true, warn: true, strong: gpuIndex > feed * 1.4, feed: feed };
    }
    return { known: true, warn: false, feed: feed };
  }

  function isBasicDisplay(name) {
    return /microsoft basic display|basic render|standard vga/i.test(String(name || ''));
  }

  // Pick the adapter to advise on: first that matches the table, else the first
  // non-basic adapter, else the first adapter.
  function primaryAdapter(adapters) {
    const list = objArr(adapters);
    if (!list.length) return null;
    for (const a of list) { if (matchGpu(a.name)) return a; }
    for (const a of list) { if (!isBasicDisplay(a.name)) return a; }
    return list[0];
  }

  // Build advisor option rows for the current GPU.
  function buildOptions(oldG, cpuName, horiz) {
    if (!oldG) return [];
    return suggestUpgrades(oldG).map((g) => {
      const up = upliftPct(oldG, g);
      const bn = bottleneck(cpuName, g.index, horiz);
      const notes = [g.vram + ' GB'];
      if (bn.known && bn.warn) notes.push('CPU may limit @1080p');
      return { gpu: g, name: g.name, uplift: up, band: priceBand(g), notes: notes.join(' · '), bottleneck: bn };
    });
  }

  // ---------- rendering helpers ----------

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
      if (v === null || v === undefined || v === '') continue;
      grid.appendChild(el('div', 'kv__k', k));
      grid.appendChild(el('div', 'kv__v', String(v)));
    }
    return grid;
  }
  function tempVariant(t) {
    if (t == null) return '';
    if (t >= 85) return 'bad';
    if (t >= 70) return 'warn';
    return 'good';
  }

  // ---------- load / error ----------

  async function load() {
    if (loading) return;
    stopLive(); // a reload rebuilds the panel — drop any monitor bound to old DOM first
    loading = true;
    els.status.hidden = false;
    els.error.hidden = true;
    els.content.hidden = true;
    els.statusText.textContent = 'Reading graphics hardware…';
    try {
      const warm = window.TMPrefetch && window.TMPrefetch.take && window.TMPrefetch.take('gpu');
      const res = await (warm || window.gpu.read());
      if (!res || res.ok !== true) { showError(res ? res.error : 'Unknown error'); return; }
      // The collector itself can fail and still answer (ok:false, no adapters).
      // That is a failed scan, not "this PC has no graphics adapter".
      if (res.data && res.data.ok === false) {
        showError('The graphics scan failed on this PC. Press Retry. If it keeps failing, check Device Manager.');
        return;
      }
      data = res.data;
      render(data);
    } catch (err) {
      showError((err && err.message) || String(err));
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

  function render(d) {
    d = d || {};
    els.status.hidden = true;
    els.error.hidden = true;
    els.content.hidden = false;
    els.content.innerHTML = '';
    selectedOpt = null;

    const adapters = objArr(d.adapters);
    const rawCount = arr(d.adapters).length; // may include entries we couldn't read
    const primary = primaryAdapter(adapters);
    const cpuName = (d.cpu && d.cpu.name) || '';
    const nvidiaRows = d.nvidia && d.nvidia.present ? objArr(d.nvidia.rows) : [];

    els.content.appendChild(renderCurrent(adapters, primary, nvidiaRows, rawCount));
    els.content.appendChild(renderAdvisor(primary, cpuName, adapters));
    els.content.appendChild(renderDDU());
    els.content.appendChild(renderStress(primary, nvidiaRows));
  }

  // ---------- Card A: current graphics ----------

  function renderCurrent(adapters, primary, nvidiaRows, rawCount) {
    const c = card('Current graphics');
    if (!adapters.length) {
      c.appendChild(el('p', 'muted', rawCount
        ? 'Graphics hardware was detected, but its details couldn’t be read on this machine. The upgrade, driver-cleanup and stress-test tools below still work.'
        : 'No graphics adapter was detected.'));
      return c;
    }
    adapters.forEach((a, i) => {
      if (!a) return;
      if (i > 0) c.appendChild(el('hr', 'gpu-sep'));
      const vram = a.vramMB ? (a.vramMB >= 1024 ? Math.round(a.vramMB / 1024) + ' GB' : a.vramMB + ' MB') : null;
      const statusTxt = a.errorCode === 43
        ? 'Code 43 — Windows stopped the device'
        : a.errorCode && a.errorCode !== 0
          ? 'Device error (code ' + a.errorCode + ')'
          : (a.deviceStatus || 'Working properly');
      c.appendChild(kvGrid([
        ['Adapter', (a.name || 'Unknown adapter') + (vram ? ' (' + vram + ')' : '')],
        ['Driver', [a.driverVersion, a.driverDate].filter(Boolean).join('  ')],
        ['Resolution', a.resolution ? a.resolution + (a.refreshHz ? '  ' + a.refreshHz + ' Hz' : '') : null],
        ['Device status', statusTxt],
      ]));
    });
    // Live sensors panel (Phase 2): opt-in Start/Stop monitoring with sparklines.
    if (adapters.length) c.appendChild(buildLivePanel(primary, nvidiaRows));
    return c;
  }

  // ---------- Card A: live sensors (Phase 2) ----------

  // Each tile. full=true tiles only have data on NVIDIA (temp/clocks/fan/power);
  // util + VRAM work on every vendor via Windows GPU performance counters.
  const LIVE_TILES = [
    { key: 'temp',  lbl: 'GPU temp',     full: true,  color: 'temp' },
    { key: 'util',  lbl: 'Utilisation',  full: false, color: 'info' },
    { key: 'power', lbl: 'Board power',  full: true,  color: 'accent', sub: true },
    { key: 'core',  lbl: 'Core clock',   full: true,  color: 'accent' },
    { key: 'mem',   lbl: 'Memory clock', full: true,  color: 'accent' },
    { key: 'fan',   lbl: 'Fan',          full: true,  color: 'accent' },
    { key: 'vram',  lbl: 'VRAM used',    full: false, color: 'info', sub: true },
    { key: 'pcie',  lbl: 'PCIe link',    full: true,  color: 'good', static: true },
  ];

  function fmtMB(mb) { return mb >= 1024 ? Math.round(mb / 1024) + ' GB' : mb + ' MB'; }

  // "x16 4.0" from an nvidia-smi row, or null. nvidia-smi prints "[N/A]" for an
  // unreadable link, and the one-shot collector passes that text through, so only
  // real numbers count — otherwise the tile and the checklist would show it as a link.
  function pcieLabel(nv) {
    if (!nv) return null;
    const num = (x) => (/^\d+$/.test(String(x == null ? '' : x).trim()) ? String(x).trim() : null);
    const width = num(nv.pcieWidth);
    if (!width) return null;
    return 'x' + width + ' ' + (num(nv.pcieGen) || '?') + '.0';
  }

  // Normalise a raw sample into a flat view. For NVIDIA, the per-GPU nvidia-smi
  // figures win over the machine-wide performance counters; util + VRAM fall
  // back to the counters (which cover AMD/Intel too).
  function liveView(s) {
    if (!s) return null;
    const nv = s.nvidia || null;
    return {
      util: nv && nv.utilPct != null ? nv.utilPct : (s.util != null ? s.util : null),
      vram: nv && nv.vramUsedMB != null ? nv.vramUsedMB : (s.vramUsedMB != null ? s.vramUsedMB : null),
      vramTotal: nv && nv.vramTotalMB != null ? nv.vramTotalMB : live.vramTotalMB,
      temp: nv ? nv.tempC : null,
      power: nv && nv.powerW != null ? Math.round(nv.powerW) : null,
      powerLimit: nv && nv.powerLimitW != null ? Math.round(nv.powerLimitW) : null,
      core: nv ? nv.coreClockMHz : null,
      mem: nv ? nv.memClockMHz : null,
      fan: nv ? nv.fanPct : null,
      pcie: pcieLabel(nv),
    };
  }

  function liveTileText(key, v) {
    if (!v) return { val: '—', unit: '', sub: '' };
    switch (key) {
      case 'temp':  return { val: v.temp == null ? '—' : String(v.temp), unit: v.temp == null ? '' : '°C', sub: '' };
      case 'util':  return { val: v.util == null ? '—' : String(v.util), unit: v.util == null ? '' : '%', sub: '' };
      case 'power': return { val: v.power == null ? '—' : String(v.power), unit: v.power == null ? '' : 'W', sub: v.powerLimit != null ? 'limit ' + v.powerLimit + ' W' : '' };
      case 'core':  return { val: v.core == null ? '—' : String(v.core), unit: v.core == null ? '' : 'MHz', sub: '' };
      case 'mem':   return { val: v.mem == null ? '—' : String(v.mem), unit: v.mem == null ? '' : 'MHz', sub: '' };
      case 'fan':   return { val: v.fan == null ? '—' : String(v.fan), unit: v.fan == null ? '' : '%', sub: '' };
      case 'vram': {
        const sub = v.vramTotal ? 'of ' + fmtMB(v.vramTotal) : '';
        if (v.vram == null) return { val: '—', unit: '', sub: sub };
        const useGB = v.vram >= 1024;
        return { val: useGB ? (v.vram / 1024).toFixed(1) : String(v.vram), unit: useGB ? 'GB' : 'MB', sub: sub };
      }
      case 'pcie':  return { val: v.pcie || '—', unit: '', sub: '' };
      default:      return { val: '—', unit: '', sub: '' };
    }
  }

  function liveHistVal(key, v) {
    if (!v) return null;
    return { temp: v.temp, util: v.util, power: v.power, core: v.core, mem: v.mem, fan: v.fan, vram: v.vram }[key];
  }

  function liveColor(key, v) {
    if (key === 'temp' && v && v.temp != null) return v.temp >= 85 ? 'rgb(255,92,108)' : v.temp >= 70 ? 'rgb(243,178,60)' : 'rgb(62,192,122)';
    const def = (LIVE_TILES.find((t) => t.key === key) || {}).color || 'accent';
    return { info: 'rgb(76,141,255)', accent: 'rgb(242,100,25)', good: 'rgb(62,192,122)', temp: 'rgb(62,192,122)' }[def] || 'rgb(242,100,25)';
  }

  // Minimal area sparkline on a canvas (CSP-safe — no inline anything).
  function drawSpark(canvas, dataArr, color) {
    const d = (dataArr || []).filter((x) => x != null);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 130;
    const h = 30;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    if (d.length < 2) return;
    let min = Math.min.apply(null, d);
    let max = Math.max.apply(null, d);
    if (max - min < 1) { min -= 1; max += 1; }
    const pad = 3;
    const x = (i) => (i / (d.length - 1)) * (w - 2) + 1;
    const y = (val) => h - pad - ((val - min) / (max - min)) * (h - pad * 2);
    const rgba = color.replace('rgb(', 'rgba(').replace(')', ',0.14)');
    ctx.beginPath();
    ctx.moveTo(x(0), h);
    d.forEach((val, i) => ctx.lineTo(x(i), y(val)));
    ctx.lineTo(x(d.length - 1), h);
    ctx.closePath();
    ctx.fillStyle = rgba;
    ctx.fill();
    ctx.beginPath();
    d.forEach((val, i) => (i ? ctx.lineTo(x(i), y(val)) : ctx.moveTo(x(i), y(val))));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
    const lx = x(d.length - 1);
    const ly = y(d[d.length - 1]);
    ctx.beginPath();
    ctx.arc(lx, ly, 2.2, 0, 7);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function livePaint(v) {
    LIVE_TILES.forEach((def) => {
      const refs = live.tileEls[def.key];
      if (!refs) return;
      const isLive = def.full ? live.full : true;
      if (!isLive) return; // muted tiles keep their "n/a"
      refs.tile.className = 'gpu-stat';
      if (def.key === 'temp' && v && v.temp != null) { const tc = tempVariant(v.temp); if (tc) refs.tile.className = 'gpu-stat gpu-stat--' + tc; }
      const txt = liveTileText(def.key, v);
      refs.val.textContent = txt.val;
      refs.unit.textContent = txt.unit;
      if (refs.sub) refs.sub.textContent = txt.sub;
      if (refs.spark) {
        const hv = liveHistVal(def.key, v);
        if (hv != null) {
          if (!live.hist[def.key]) live.hist[def.key] = [];
          live.hist[def.key].push(hv);
          if (live.hist[def.key].length > 60) live.hist[def.key].shift();
        }
        drawSpark(refs.spark, live.hist[def.key] || [], liveColor(def.key, v));
      }
    });
  }

  // gapSec (optional, 'on' only): measured seconds between the last two samples,
  // so the chip states the real cadence rather than the requested one.
  function setChip(state, gapSec) {
    const on = state === 'on' || state === 'starting';
    if (live.els.monitorPill) {
      live.els.monitorPill.className = 'gpu-pill gpu-pill--' + (on ? 'ok' : 'info');
      live.els.monitorPill.textContent = on ? 'Monitoring live' : 'Auto monitor';
    }
    if (!live.els.dot || !live.els.chipText) return;
    if (state === 'on') {
      live.els.dot.className = 'live-dot live-dot--on';
      live.els.chipText.textContent = gapSec ? 'Monitoring · every ~' + Math.max(1, Math.round(gapSec)) + ' s' : 'Monitoring · live';
    }
    else if (state === 'starting') { live.els.dot.className = 'live-dot live-dot--on'; live.els.chipText.textContent = 'Starting…'; }
    else if (state === 'snapshot') { live.els.dot.className = 'live-dot'; live.els.chipText.textContent = 'Snapshot — press Start for live'; }
    else { live.els.dot.className = 'live-dot'; live.els.chipText.textContent = 'Not monitoring'; }
  }
  function setToggle(running) {
    if (!live.els.toggle) return;
    live.els.toggle.textContent = running ? 'Stop' : 'Start live monitoring';
    live.els.toggle.className = running ? 'btn btn--stop btn--sm' : 'btn btn--primary btn--sm';
    live.els.toggle.setAttribute('aria-pressed', String(!!running));
  }
  function showLiveError(msg) { if (live.els.err) { live.els.err.textContent = msg; live.els.err.hidden = false; } }

  // Re-armed only by ticks that carry READABLE data, so if it ever fires, 20s
  // have passed with nothing to show — either from Start (a machine with no
  // readable sensors: the collector still emits all-null ticks there, which must
  // not count) or since the last good tick (the stream stalled). 20s is generous
  // on purpose: PowerShell can be slow to start on a sick machine or a USB stick.
  const LIVE_WATCHDOG_MS = 20000;
  function armWatchdog() {
    if (live.watchdog) clearTimeout(live.watchdog);
    live.watchdog = setTimeout(() => {
      if (!live.running) return;
      showLiveError(live.gotData
        ? 'Live sensor data stopped arriving, so monitoring was stopped. Press Start to try again.'
        : 'No readable sensor data came back — this machine may not expose GPU sensors to Windows (common under remote desktop, with a basic display driver, or for AMD/Intel on non-English Windows).');
      stopLive();
    }, LIVE_WATCHDOG_MS);
  }

  function onLiveSample(s) {
    if (!live.running) return; // a sample can arrive in-flight just after Stop — ignore it
    if (s && s.ok === false) { showLiveError('Live monitoring stopped: ' + (s.error || 'read failed') + '.'); stopLive(); return; }
    const hasData = !!(s && (s.util != null || s.vramUsedMB != null || s.nvidia));
    if (!hasData) return; // empty tick: don't re-arm — the watchdog decides it's a no-sensor machine
    const now = Date.now();
    const gap = live.lastAt ? (now - live.lastAt) / 1000 : null;
    live.lastAt = now;
    live.gotData = true;
    if (live.els.err) live.els.err.hidden = true;
    setChip('on', gap);
    livePaint(liveView(s));
    armWatchdog();
  }

  async function startLive() {
    if (live.running) return;
    if (!(window.gpu && window.gpu.liveStart && window.gpu.onSample)) { showLiveError('Update the app to use live monitoring.'); return; }
    live.running = true;
    live.gotData = false;
    live.lastAt = null;
    live.hist = {};
    if (live.els.err) live.els.err.hidden = true;
    setToggle(true);
    setChip('starting');
    try { live.off = window.gpu.onSample(onLiveSample); } catch (e) { /* ignore */ }
    armWatchdog();
    let r = null;
    try { r = await window.gpu.liveStart({ intervalMs: 2000 }); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    if (!r || !r.ok) { showLiveError((r && r.error) || 'Could not start live monitoring.'); stopLive(); }
  }

  function stopLive() {
    const was = live.running;
    live.running = false;
    if (live.off) { try { live.off(); } catch (e) { /* ignore */ } live.off = null; }
    if (live.watchdog) { clearTimeout(live.watchdog); live.watchdog = null; }
    // Always tell main to stop, even if this page thinks nothing is running: after
    // a renderer reload main may still hold a child this page knows nothing about.
    if (window.gpu && window.gpu.liveStop) {
      try { const p = window.gpu.liveStop(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ }
    }
    if (was) setToggle(false);
    setChip('idle');
  }

  function snapshotRow(row) {
    const out = Object.assign({}, row);
    ['powerW', 'powerLimitW', 'coreClockMHz', 'memClockMHz'].forEach((k) => { if (!(Number(out[k]) > 0)) out[k] = null; });
    return out;
  }

  function buildLivePanel(primary, nvidiaRows) {
    stopLive(); // a re-render replaces these elements — never leave a monitor bound to stale DOM
    const wrap = el('div', 'gpu-live-panel');
    live.full = nvidiaRows.length > 0;
    // The one-shot collector turns a sensor nvidia-smi cannot read ("[N/A]") into
    // 0. No card draws 0 W or runs at 0 MHz, so show those as "not available".
    const nv0 = live.full ? snapshotRow(nvidiaRows[0]) : null;
    live.vramTotalMB = nv0 && nv0.vramTotalMB != null ? nv0.vramTotalMB : (primary && primary.vramMB) || null;
    live.tileEls = {};

    const head = el('div', 'gpu-live-head');
    head.appendChild(el('h4', 'gpu-subhead', 'Live sensors'));
    head.appendChild(el('span', 'gpu-live-head__spacer'));
    const chip = el('span', 'live-chip');
    const dot = el('span', 'live-dot');
    const chipText = el('span', null, 'Not monitoring');
    chip.appendChild(dot);
    chip.appendChild(chipText);
    head.appendChild(chip);
    const toggle = el('button', 'btn btn--primary btn--sm', 'Start live monitoring');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', 'false');
    head.appendChild(toggle);
    wrap.appendChild(head);
    live.els = { dot: dot, chipText: chipText, toggle: toggle, err: null };

    const tiles = el('div', 'gpu-tiles');
    LIVE_TILES.forEach((def) => {
      const isLive = def.full ? live.full : true;
      const tile = el('div', 'gpu-stat' + (isLive ? '' : ' gpu-stat--muted'));
      const valWrap = el('div', 'gpu-stat__val');
      // A tile this card can't feed reads "n/a" (the footnote says why); a live
      // tile reads "—" until its first value arrives.
      const valText = document.createTextNode(isLive ? '—' : 'n/a');
      const unit = el('span', 'u', '');
      valWrap.appendChild(valText);
      valWrap.appendChild(unit);
      tile.appendChild(valWrap);
      let sub = null;
      if (def.sub) { sub = el('div', 'gpu-stat__sub', ''); tile.appendChild(sub); }
      let spark = null;
      if (!def.static) { spark = el('canvas', 'spark'); tile.appendChild(spark); }
      tile.appendChild(el('div', 'gpu-stat__lbl', def.lbl));
      tiles.appendChild(tile);
      live.tileEls[def.key] = { tile: tile, val: valText, unit: unit, sub: sub, spark: spark };
    });
    wrap.appendChild(tiles);

    const err = el('p', 'gpu-banner gpu-banner--warn');
    err.hidden = true;
    err.setAttribute('role', 'alert');
    wrap.appendChild(err);
    live.els.err = err;

    wrap.appendChild(el('p', 'muted gpu-foot', live.full
      ? 'Live temperature, clocks, fan and power read from the NVIDIA driver (nvidia-smi). Monitoring is off until you start it, and stops when you leave the tab.'
      : 'Windows exposes live utilisation and VRAM for this card, but not temperature, clocks, fan or power — those need a tool like HWiNFO. Monitoring is off until you start it.'));

    // Seed from the one-shot snapshot so the panel shows real numbers before Start.
    // History is cleared on BOTH sides of the seed paint: before, so points kept
    // from an earlier monitoring run can't be drawn into the fresh tiles; after,
    // so the snapshot itself isn't the first point of the next run's sparkline.
    live.hist = {};
    if (nv0) { livePaint(liveView({ nvidia: nv0 })); live.hist = {}; setChip('snapshot'); }
    else { setChip('idle'); }

    toggle.addEventListener('click', () => { if (live.running) stopLive(); else startLive(); });
    return wrap;
  }

  // ---------- Card B: upgrade advisor ----------

  // Laptop graphics chips are soldered to the board. Their Windows names match
  // the desktop cards in the table ("RTX 3060 Laptop GPU", "RX 6600M"), so they
  // are caught here before any desktop upgrade is offered.
  const LAPTOP_GPU_RE = /laptop gpu|max-q|\bmobile\b|\d{3,4}[ms]\b/i;
  // AMD's processor graphics are also named "Radeon 780M" and the like, and the
  // same chips are sold in desktop processors (Ryzen 8000G), where a graphics
  // card can be added. The name alone does not say "laptop" for those, so
  // they are decided by the chassis read below instead.
  const AMD_INTEGRATED_RE = /radeon(?:\s*\(tm\))?\s+\d{3}m\b/i;
  function isAmdIntegratedName(name) { return AMD_INTEGRATED_RE.test(String(name == null ? '' : name)); }
  function isLaptopGpuName(name) {
    const n = String(name == null ? '' : name);
    return LAPTOP_GPU_RE.test(n) && !isAmdIntegratedName(n);
  }
  const LAPTOP_GPU_MSG = 'This is a laptop graphics chip. It is soldered to the board, so it can’t be upgraded.';
  const LAPTOP_PC_MSG = 'This PC is a laptop, so its graphics chip is soldered to the board and can’t be upgraded.';

  // Older mobile chips (for example a GTX 1060 in a laptop) carry no marker in
  // their name, so also ask whether this PC has a laptop chassis. Read once.
  let laptopChassis = null; // Promise<boolean>
  function isLaptopChassis() {
    if (!laptopChassis) {
      laptopChassis = (window.parts && window.parts.thisPc)
        ? Promise.resolve().then(() => window.parts.thisPc()).then((r) => !!(r && r.ok !== false && r.isLaptop === true)).catch(() => false)
        : Promise.resolve(false);
    }
    return laptopChassis;
  }
  function showLaptopNote(c, message) {
    while (c.children.length > 1) c.removeChild(c.lastChild); // keep the card title
    c.appendChild(el('p', 'muted', message));
    selectedOpt = null;
  }

  function renderAdvisor(primary, cpuName, adapters) {
    const c = card('Upgrade advisor');
    if (primary) primary.displayName = primary.name;
    if (primary && isLaptopGpuName(primary.name)) { showLaptopNote(c, LAPTOP_GPU_MSG); return c; }
    const oldG = primary ? matchGpu(primary.name) : null;
    // Swap the advice for the laptop note if this turns out to be a laptop.
    // (Only while this card is still the one on screen: a refresh builds a new one.)
    if (oldG || (primary && isAmdIntegratedName(primary.name))) {
      isLaptopChassis().then((yes) => { if (yes && c.isConnected) showLaptopNote(c, LAPTOP_PC_MSG); });
    }

    if (!oldG) {
      c.appendChild(el('p', 'muted', primary
        ? 'Couldn’t match “' + primary.name + '” to the performance table, so upgrade figures are hidden (we never guess uplift).'
        : 'No graphics adapter to advise on.'));
      return c;
    }

    c.appendChild(el('p', 'muted gpu-foot',
      'Current card baseline index ' + oldG.index + ' (RTX 3060 = 100). Uplift is approximate 1080p raster, ±10%.'));

    const opts = buildOptions(oldG, cpuName, primary.horiz);
    if (!opts.length) {
      c.appendChild(el('p', 'muted', 'This is already a high-end card — no clearly faster upgrade in the table worth quoting.'));
      return c;
    }

    // Dropdown to choose the primary option (flows into the estimate).
    const row = el('div', 'gpu-row');
    const lab = el('label', 'muted');
    lab.textContent = 'Suggested upgrade';
    lab.setAttribute('for', 'gpuOptSelect');
    const sel = el('select', 'gpu-select');
    sel.id = 'gpuOptSelect';
    opts.forEach((o, i) => {
      const op = el('option', null, o.name + ' — up to +' + o.uplift + '% (' + upliftBand(o.uplift) + ')');
      op.value = String(i);
      sel.appendChild(op);
    });
    row.appendChild(lab);
    row.appendChild(sel);
    c.appendChild(row);

    // Bottleneck banner (driven by the selected option).
    const banner = el('div', 'gpu-banner gpu-banner--warn');
    banner.hidden = true;
    c.appendChild(banner);

    // Options table.
    const tbl = el('table', 'info-table gpu-table');
    const thead = el('thead');
    const htr = el('tr');
    ['Option', 'Uplift (1080p)', 'UK price band', 'Notes'].forEach((h) => htr.appendChild(el('th', null, h)));
    thead.appendChild(htr);
    tbl.appendChild(thead);
    const tb = el('tbody');
    opts.forEach((o) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, o.name));
      tr.appendChild(el('td', null, 'up to +' + o.uplift + '%'));
      tr.appendChild(el('td', null, o.band || '—'));
      tr.appendChild(el('td', null, o.notes || ''));
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    c.appendChild(tbl);

    // Estimate controls.
    const er = el('div', 'gpu-row gpu-row--estimate');
    const priceLab = el('label', 'muted');
    priceLab.textContent = 'Estimate price (£)';
    priceLab.setAttribute('for', 'gpuEstPrice');
    const price = el('input', 'gpu-input');
    price.type = 'number';
    price.step = '5';
    price.id = 'gpuEstPrice';
    const vatLab = el('label', 'muted gpu-vat');
    const vat = el('input');
    vat.type = 'checkbox';
    vat.checked = true;
    vat.id = 'gpuEstVat';
    vatLab.appendChild(vat);
    vatLab.appendChild(document.createTextNode(' Add 20% VAT'));
    const sendBtn = el('button', 'btn btn--sm', 'Send options to Syncro');
    const estBtn = el('button', 'btn btn--primary btn--sm', 'Create estimate');
    er.appendChild(priceLab);
    er.appendChild(price);
    er.appendChild(vatLab);
    er.appendChild(sendBtn);
    er.appendChild(estBtn);
    c.appendChild(er);

    // Live pricing (Target Components trade + eBay) for the selected card.
    const canLive = !!(window.parts && window.parts.search);
    const liveRow = el('div', 'gpu-row');
    const liveBtn = el('button', 'btn btn--sm', 'Check live price');
    const liveHint = el('span', 'muted gpu-foot', 'Target Components (trade, ex-VAT) + eBay UK, for the selected card.');
    const liveBox = el('div', 'gpu-live');
    liveBox.hidden = true;
    if (canLive) {
      liveRow.appendChild(liveBtn);
      liveRow.appendChild(liveHint);
      c.appendChild(liveRow);
      c.appendChild(liveBox);
    }

    c.appendChild(el('p', 'muted gpu-foot',
      'Baked prices are indicative (late-2025, volatile). “Check live price” pulls your suppliers’ current prices — Target is trade ex-VAT, so add your margin and VAT before quoting.'));

    function choose(i) {
      selectedOpt = opts[i] || null;
      // A previous live lookup was for a different card — clear it.
      liveBox.hidden = true;
      liveBox.innerHTML = '';
      liveBtn.disabled = false;
      liveBtn.textContent = 'Check live price';
      if (!selectedOpt) return;
      const bn = selectedOpt.bottleneck;
      if (bn && bn.known && bn.warn) {
        banner.hidden = false;
        banner.innerHTML = '';
        const strong = el('strong', null, 'Heads-up — the processor may limit this card at 1080p. ');
        banner.appendChild(strong);
        banner.appendChild(document.createTextNode(
          'The current CPU (' + (cpuName || 'unknown') + ') can hold back a ' + selectedOpt.name +
          ' at 1080p, so you may not see the full benefit in some games. At 1440p or higher the gap closes — ' +
          'consider a cheaper card now, or budget a CPU upgrade alongside.'));
      } else {
        banner.hidden = true;
      }
      const mid = bandMidpoint(selectedOpt.band);
      if (mid != null) price.value = String(mid);
    }

    sel.addEventListener('change', () => choose(parseInt(sel.value, 10) || 0));
    choose(0);

    if (canLive) liveBtn.addEventListener('click', () => fetchLivePrice(liveBtn, liveBox, price));

    sendBtn.addEventListener('click', () => {
      const html = syncroOptionsHtml(primary, opts);
      window.tmSyncroPost(sendBtn, 'TM Toolset — GPU upgrade options', html);
    });
    estBtn.addEventListener('click', () => createEstimate(estBtn, price, vat));

    return c;
  }

  function syncroOptionsHtml(primary, opts) {
    const esc = window.tmEsc || ((s) => String(s == null ? '' : s));
    let h = '<h3>GPU upgrade options — current: ' + esc(primary ? primary.name : 'unknown') + '</h3>';
    h += '<table border="1" cellpadding="6" style="border-collapse:collapse">';
    h += '<tr><th>Option</th><th>Uplift (1080p)</th><th>UK price band</th><th>Notes</th></tr>';
    opts.forEach((o) => {
      h += '<tr><td>' + esc(o.name) + '</td><td>up to +' + o.uplift + '%</td><td>' +
        esc(o.band || '—') + '</td><td>' + esc(o.notes || '') + '</td></tr>';
    });
    h += '</table><p><em>Indicative only — performance ±10%, prices move; confirm live before ordering.</em></p>';
    return h;
  }

  // ---- live supplier pricing (Target trade + eBay), via the existing parts bridge ----
  // Network I/O and the tech's saved supplier keys stay in main; we only pass a
  // model name and read back {supplier,title,priceNum,price,url,inStock,stock}.
  async function fetchLivePrice(btn, box, priceInput) {
    if (!selectedOpt) { toast('Choose an upgrade option first.', 'error'); return; }
    if (!(window.parts && window.parts.search)) { toast('Update the app to use this.', 'error'); return; }
    const model = selectedOpt.name;
    const terms = [model];
    const trimmed = model.replace(/\s+\d+\s*gb$/i, '').trim(); // "RTX 3060 12GB" -> also "RTX 3060"
    if (trimmed && trimmed !== model) terms.push(trimmed);
    const suppliers = [
      { id: 'target', name: 'Target Components', live: 'target', base: '' },
      { id: 'ebay', name: 'eBay UK', live: 'ebay', base: '' },
    ];
    btn.disabled = true;
    const was = btn.textContent;
    btn.textContent = 'Checking…';
    box.hidden = false;
    box.innerHTML = '';
    const loading = el('div', 'gpu-row');
    loading.appendChild(el('span', 'spinner', ''));
    loading.appendChild(el('span', 'muted', 'Fetching live prices for ' + model + '…'));
    box.appendChild(loading);
    let r = null;
    try { r = await window.parts.search({ queries: terms, suppliers: suppliers }); } catch (e) { /* handled below */ }
    box.innerHTML = '';
    btn.disabled = false;
    btn.textContent = 'Refresh live price';
    const items = (r && r.items) || [];
    if (!items.length) { renderLiveEmpty(box, model); return; }
    renderLiveResults(box, items, priceInput);
  }

  function renderLiveEmpty(box, model) {
    box.appendChild(el('p', 'muted', 'No live prices came back. Some suppliers (eBay especially) block apps from reading them, and Target needs your XML keys in Settings. Open them on the supplier site instead:'));
    const row = el('div', 'gpu-row');
    const tgt = el('button', 'btn btn--ghost btn--sm', 'Open Target');
    tgt.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.targetcomponents.co.uk/'); });
    const eb = el('button', 'btn btn--ghost btn--sm', 'Open eBay');
    eb.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.ebay.co.uk/sch/i.html?_nkw=' + encodeURIComponent(model)); });
    row.appendChild(tgt);
    row.appendChild(eb);
    box.appendChild(row);
  }

  function renderLiveResults(box, items, priceInput) {
    // items arrive sorted in-stock-then-cheapest; pre-fill the estimate from the best.
    const best = items.find((it) => it.inStock && it.priceNum != null) || items.find((it) => it.priceNum != null);
    if (best && best.priceNum != null) {
      priceInput.value = String(Math.round(best.priceNum * 100) / 100);
      const isTrade = /target/i.test(best.supplier || '');
      box.appendChild(el('p', 'muted gpu-foot',
        'Estimate pre-filled from ' + (best.supplier || 'supplier') + ' ' + (best.price || '') +
        (isTrade ? ' — trade, ex-VAT, so add your margin and VAT.' : '.')));
    }
    const tbl = el('table', 'info-table gpu-table');
    const thead = el('thead');
    const htr = el('tr');
    ['Supplier', 'Item', 'Price', 'Stock', ''].forEach((h) => htr.appendChild(el('th', null, h)));
    thead.appendChild(htr);
    tbl.appendChild(thead);
    const tb = el('tbody');
    items.slice(0, 6).forEach((it) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, it.supplier || ''));
      tr.appendChild(el('td', null, (it.title || '').slice(0, 70)));
      tr.appendChild(el('td', null, it.price || '—'));
      tr.appendChild(el('td', null, it.stock || (it.inStock ? 'In stock' : '')));
      const actTd = el('td', 'gpu-live__act');
      if (it.priceNum != null) {
        const use = el('button', 'btn btn--ghost btn--sm', 'Use £' + (Math.round(it.priceNum * 100) / 100));
        use.addEventListener('click', () => { priceInput.value = String(Math.round(it.priceNum * 100) / 100); toast('Estimate price set to ' + (it.price || '£' + it.priceNum) + '.'); });
        actTd.appendChild(use);
      }
      if (it.url) {
        const open = el('button', 'btn btn--ghost btn--sm', 'Open');
        open.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl(it.url); });
        actTd.appendChild(open);
      }
      tr.appendChild(actTd);
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    box.appendChild(tbl);
  }

  async function createEstimate(btn, priceInput, vatInput) {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.id) { toast('Load a ticket in the top bar first.', 'error'); return; }
    if (!t.customerId) { toast('That ticket has no customer on file.', 'error'); return; }
    if (!(window.syncro && window.syncro.createEstimate)) { toast('Update the app to use this.', 'error'); return; }
    if (!selectedOpt) { toast('Choose an upgrade option first.', 'error'); return; }
    const price = Math.round((parseFloat(priceInput.value) || 0) * 100) / 100;
    if (price <= 0) { toast('Enter an estimate price first.', 'error'); return; }
    const taxable = !!vatInput.checked;
    const label = 'GPU upgrade — ' + selectedOpt.name;
    // No cost is sent: the box holds the selling price, and recording it as the
    // cost too would show every GPU upgrade as zero profit in Syncro.
    const lines = [{ item: label, name: label, price: price, quantity: 1, taxable: taxable }];
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Create this estimate'))) return;
    btn.disabled = true;
    const was = btn.textContent;
    btn.textContent = 'Creating…';
    try {
      const r = await window.syncro.createEstimate({ customerId: t.customerId, ticketId: t.id, name: label + ' quote', lines: lines });
      if (r && r.ok) {
        toast(r.message || 'Estimate created.');
        if (r.url && window.sys && window.sys.openUrl) { try { window.sys.openUrl(r.url); } catch (e) { /* ignore */ } }
      } else {
        toast('Syncro: ' + ((r && r.message) || 'failed'), 'error');
      }
    } catch (e) {
      toast('Syncro error: ' + ((e && e.message) || e), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = was;
    }
  }

  // ---------- Card C: driver cleanup (DDU) ----------

  function renderDDU() {
    const c = card('Driver cleanup (DDU)');
    c.appendChild(el('p', 'muted gpu-foot',
      'Use DDU to fully remove graphics drivers before a GPU swap, or to fix Code 43 / black-screen / vendor-change issues. A normal uninstall leaves remnants behind.'));
    const row = el('div', 'gpu-row');
    const btn = el('button', 'btn btn--primary btn--sm', 'Open official DDU download');
    btn.addEventListener('click', () => {
      if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.wagnardsoft.com/ddu');
    });
    row.appendChild(btn);
    row.appendChild(el('span', 'muted gpu-foot', 'wagnardsoft.com — not bundled (closed licence).'));
    c.appendChild(row);
    const steps = el('ol', 'gpu-steps');
    [
      'Download the new driver and GPU-Z first; avoid beta drivers.',
      'Disable Windows auto-driver-install, or go offline, so Windows can’t reinstall mid-process.',
      'Extract DDU to a simple path like C:\\DDU — not the Desktop or a user folder.',
      'Boot into Safe Mode (especially for NVIDIA).',
      'Device type = GPU → choose the vendor → “Clean and restart”.',
      'Install the downloaded driver, reboot, and confirm in Device Manager (it should no longer read “Microsoft Basic Display Adapter”).',
    ].forEach((s) => steps.appendChild(el('li', null, s)));
    c.appendChild(steps);
    c.appendChild(el('p', 'muted gpu-foot', 'Use DDU only when troubleshooting points to it, not for routine driver updates.'));
    return c;
  }

  // ---------- Card D: stress test & health check ----------

  function renderStress(primary, nvidiaRows) {
    const c = card('Stress test & health check');

    const warn = el('div', 'gpu-banner gpu-banner--warn');
    warn.appendChild(el('strong', null, 'Run with care. '));
    warn.appendChild(document.createTextNode(
      'Stress tests push the card hard. On suspect hardware, stop if temps pass ~80°C and keep climbing (cards throttle near 95°C). Keep runs to 10–20 minutes. FurMark is not bundled — it’s a “power virus” and unsafe on failing hardware.'));
    c.appendChild(warn);

    const row = el('div', 'gpu-row');
    const occt = el('button', 'btn btn--sm', 'Open OCCT (stability + VRAM)');
    occt.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://www.ocbase.com/'); });
    const supo = el('button', 'btn btn--sm', 'Open Unigine Superposition');
    supo.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://benchmark.unigine.com/superposition'); });
    row.appendChild(occt);
    row.appendChild(supo);
    c.appendChild(row);

    c.appendChild(el('p', 'muted gpu-foot',
      'What to watch during a run: core / hotspot / VRAM temps, clock throttling, board power, fan response, visual artifacts (a classic VRAM fault), and any crash / TDR / driver reset.'));

    // Post-upgrade verification checklist.
    c.appendChild(el('h4', 'gpu-subhead', 'Post-upgrade verification'));
    const rows = buildChecklist(primary, nvidiaRows);
    rows.forEach((r) => c.appendChild(checkRow(r)));

    if (primary && primary.errorCode === 43) {
      const note = el('div', 'gpu-banner gpu-banner--crit');
      note.appendChild(el('strong', null, 'Code 43 present. '));
      note.appendChild(document.createTextNode(
        'If it persists on a clean driver, the card is likely faulty (warranty / RMA). Disable Windows auto-driver-update while troubleshooting.'));
      c.appendChild(note);
    }
    return c;
  }

  function buildChecklist(primary, nvidiaRows) {
    const p = primary || {};
    const haveNv = nvidiaRows.length > 0;
    const haveAdapter = !!p.name; // nothing was read ⇒ don't assert a passing device-error check
    const okName = p.name && !isBasicDisplay(p.name);
    const noErr = !p.errorCode || p.errorCode === 0;
    const vramOk = p.vramMB && p.vramMB > 0;
    const drvOk = !!p.driverVersion;
    const nv = haveNv ? nvidiaRows[0] : null;
    const pcieTxt = pcieLabel(nv);
    const pcieOk = !!pcieTxt;
    return [
      { label: 'Card detected & correct model (not “Basic Display Adapter”)', mode: 'auto', verdict: okName ? 'pass' : 'fail' },
      { label: 'No Code 43 / device error', mode: 'auto', verdict: !haveAdapter ? 'check' : (noErr ? 'pass' : 'fail') },
      { label: 'VRAM size reported (not 0 MB)', mode: 'auto', verdict: vramOk ? 'pass' : 'fail' },
      { label: 'Driver installed (compare version to the pre-swap baseline)', mode: 'auto', verdict: drvOk ? 'info' : 'fail', pill: drvOk ? (p.driverVersion) : null },
      { label: 'PCIe link width/speed — check under load', mode: 'auto', verdict: pcieOk ? 'info' : 'check', pill: pcieTxt },
      { label: 'Temps / clocks / power under load within spec', mode: haveNv ? 'monitor' : 'guide' },
      { label: 'No display artifacts (flicker / corruption)', mode: 'guide' },
      { label: 'Short stress run completes with no crash / TDR', mode: 'guide' },
      { label: 'All display outputs at the correct resolution / refresh', mode: 'guide' },
    ];
  }

  function checkRow(r) {
    const wrap = el('div', 'gpu-chk');
    const box = el('input');
    box.type = 'checkbox';
    box.setAttribute('aria-label', r.label);
    let pill;
    if (r.mode === 'auto') {
      box.checked = r.verdict === 'pass';
      box.disabled = true;
      const kind = r.verdict === 'pass' ? 'ok' : r.verdict === 'fail' ? 'crit' : 'info';
      const txt = r.pill ? ('Auto · ' + r.pill) : ('Auto · ' + (r.verdict === 'pass' ? 'pass' : r.verdict === 'fail' ? 'fail' : 'check'));
      pill = el('span', 'gpu-pill gpu-pill--' + kind, txt);
    } else if (r.mode === 'monitor') {
      // Reflects the Card-A live monitor: turns green while it's running.
      pill = el('span', 'gpu-pill gpu-pill--info', 'Auto monitor');
      live.els.monitorPill = pill;
      if (live.running) { pill.className = 'gpu-pill gpu-pill--ok'; pill.textContent = 'Monitoring live'; }
    } else {
      pill = el('span', 'gpu-pill gpu-pill--warn', 'Guide');
    }
    wrap.appendChild(box);
    wrap.appendChild(el('span', 'gpu-chk__lbl', r.label));
    wrap.appendChild(pill);
    return wrap;
  }

  // ---------- init ----------

  window.addEventListener('DOMContentLoaded', () => {
    els.status = $('#gpuStatus');
    els.statusText = $('#gpuStatusText');
    els.error = $('#gpuError');
    els.errorDetail = $('#gpuErrorDetail');
    els.content = $('#gpuContent');
    els.refresh = $('#gpuRefresh');
    els.retry = $('#gpuRetry');
    if (!els.content) return;

    els.refresh && els.refresh.addEventListener('click', load);
    els.retry && els.retry.addEventListener('click', load);

    if (window.gpu && window.gpu.onProgress) {
      window.gpu.onProgress((msg) => { if (loading) els.statusText.textContent = 'Reading: ' + msg + '…'; });
    }

    // Defer the collector until the GPU tab is first opened (panel hidden at boot).
    const tab = document.querySelector('.tab[data-tab="gpu"]');
    if (tab) {
      let started = false;
      tab.addEventListener('click', () => { if (!started) { started = true; load(); } });
    } else {
      load();
    }

    // Stop live monitoring whenever the GPU tab is left (robust across tab
    // restore and programmatic switches), the window is hidden, or it unloads —
    // polling a GPU the tech isn't looking at is wasted CPU.
    const panel = document.getElementById('panel-gpu');
    if (panel && 'MutationObserver' in window) {
      const mo = new MutationObserver(() => { if (panel.hidden && live.running) stopLive(); });
      mo.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden && live.running) stopLive(); });
    window.addEventListener('beforeunload', () => { if (live.running) stopLive(); });
  });
})();
