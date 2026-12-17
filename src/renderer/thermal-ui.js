'use strict';

// Thermals tab. Honest and limited (Option A): shows only what Windows exposes
// without a kernel driver — ACPI thermal zones (approximate, board-reported),
// NVIDIA GPU temp via nvidia-smi when present, drive temps (reused from the
// drive-health read), and a best-effort fan readout.
(function () {
  const els = {};
  let busy = false;
  let last = null;      // last successful thermal payload (for the Syncro post)
  let lastDrives = [];

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function toast(msg) {
    const t = $('#toast'); if (!t) return;
    t.textContent = msg; t.classList.add('toast--show');
    setTimeout(() => t.classList.remove('toast--show'), 3200);
  }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function metric(label, value, cls) {
    const b = el('div', 'metric' + (cls ? ' metric--' + cls : ''));
    b.appendChild(el('div', 'metric__val', value));
    b.appendChild(el('div', 'metric__lbl', label));
    return b;
  }
  // Interpretation bands PER SENSOR TYPE. A GPU die temp and a board/ACPI zone
  // are not the same thing — 80 C is a hot board sensor but a perfectly normal
  // GPU under load — so each type gets its own thresholds and a plain-English
  // note shown on hover. 'good' = normal, 'warn' = warm (often normal under
  // load), 'bad' = hot (fine in brief spikes, worth a look if sustained).
  const BANDS = {
    board: {
      good: 70, warn: 90,
      note: function (cls) {
        return cls === 'good' ? 'typical for a board / CPU sensor.'
          : cls === 'warn' ? 'normal under load, common on thin laptops.'
          : 'brief spikes are fine (CPUs throttle around 95-100 C by design); if it stays here with fans maxed, check dust, airflow and thermal paste.';
      },
    },
    gpu: {
      good: 75, warn: 87,
      note: function (cls) {
        return cls === 'good' ? 'a normal GPU temperature.'
          : cls === 'warn' ? 'typical under 3D / gaming load.'
          : 'most laptop GPUs throttle near 87 C and are rated past 90 C; sustained above ~90 C warrants a cooling check.';
      },
    },
    drive: {
      good: 50, warn: 62,
      note: function (cls) {
        return cls === 'good' ? 'a normal drive temperature.'
          : cls === 'warn' ? 'SSDs tolerate this fine; mechanical drives prefer cooler.'
          : 'improve airflow. SSDs start throttling around 70 C.';
      },
    },
  };
  function bandCls(type, c) {
    if (c == null) return '';
    const b = BANDS[type]; if (!b) return '';
    return c <= b.good ? 'good' : c <= b.warn ? 'warn' : 'bad';
  }
  function tempTile(label, c, type) {
    const cls = bandCls(type, c);
    const t = metric(label, (c != null ? c + ' °C' : '—'), cls);
    const b = BANDS[type];
    if (c != null && b) {
      const word = cls === 'good' ? 'Normal' : cls === 'warn' ? 'Warm' : 'Hot';
      t.title = word + ' — ' + b.note(cls);
    }
    return t;
  }

  // A compact, honest reference so a technician knows what a reading means.
  function guide() {
    const s = el('div', 'th-sec');
    s.appendChild(el('h2', 'th-sec__h', 'Reading these temperatures'));
    s.appendChild(el('p', 'muted th-sec__hint', 'A single number is rarely pass or fail on its own — what matters is whether the PC is idle or under load, and whether a high temperature is sustained. Modern CPUs and GPUs are built to run hot and will deliberately throttle before anything is at risk.'));
    const add = function (h, body) {
      const p = el('p', 'muted');
      p.appendChild(el('b', null, h + ': '));
      p.appendChild(document.createTextNode(body));
      s.appendChild(p);
    };
    add('CPU / board', 'Idle 35-55 °C is normal; under load 70-95 °C is normal, especially on thin laptops. CPUs throttle around 95-100 °C by design — seeing that briefly is fine. Sitting there with the fans maxed means the cooling needs attention (dust, paste, airflow).');
    add('Graphics (GPU)', 'Idle 35-50 °C; under gaming or 3D load 70-85 °C is normal. Laptop GPUs typically throttle near 87 °C and are rated past 90 °C, so a hot GPU under load is usually fine — sustained above ~90 °C is worth a cooling check.');
    add('Drives', 'SSDs and NVMe are happy up to ~60-70 °C and throttle near 70-75 °C; mechanical hard drives prefer under 50 °C.');
    add('Is cold ever a problem?', 'No — for a PC, cooler is always better and there is no "too cold" to worry about in normal use. The things to watch are a high temperature that stays high under load, or a fan that never spins up.');
    s.appendChild(el('p', 'muted th-note', 'These are the limited figures Windows exposes without a kernel driver, and the ACPI "CPU / board" value is approximate. For exact per-core and per-sensor temperatures, use HWiNFO.'));
    return s;
  }
  function zoneShort(name) {
    // ACPI InstanceName looks like "ACPI\ThermalZone\TZ00_0" — show the tail.
    const m = String(name || '').match(/([^\\]+)$/);
    return m ? m[1] : (name || 'Zone');
  }

  function section(title, hint) {
    const s = el('div', 'th-sec');
    s.appendChild(el('h2', 'th-sec__h', title));
    if (hint) s.appendChild(el('p', 'muted th-sec__hint', hint));
    const row = el('div', 'net-speed');
    s.appendChild(row);
    return { s, row };
  }

  function render(data) {
    const host = els.result;
    host.innerHTML = '';
    const d = data || {};

    // CPU / board — ACPI thermal zones (approximate).
    const zones = arr(d.zones);
    const cpu = section('CPU / board', 'ACPI thermal zones — board-reported and approximate, not a true CPU die sensor.');
    if (zones.length) {
      zones.forEach((z, i) => cpu.row.appendChild(tempTile(zoneShort(z.name) || ('Zone ' + (i + 1)), z.tempC, 'board')));
    } else {
      cpu.row.appendChild(el('p', 'muted', 'No ACPI thermal zone is exposed on this PC. This is common on laptops — use HWiNFO for a full readout.'));
    }
    host.appendChild(cpu.s);

    // GPU — nvidia-smi only.
    const gpus = arr(d.gpus);
    const gpu = section('Graphics (GPU)');
    if (d.gpuSource === 'nvidia-smi' && gpus.length) {
      gpus.forEach((g) => gpu.row.appendChild(tempTile(g.name || 'GPU', g.tempC, 'gpu')));
    } else {
      gpu.row.appendChild(el('p', 'muted', 'No NVIDIA GPU detected. Only NVIDIA GPUs can be read here (via nvidia-smi); Intel/AMD GPU temps need a dedicated tool.'));
    }
    host.appendChild(gpu.s);

    // Drives — reuse the SMART temperatures from the drive-health read.
    const drv = section('Drives', 'Temperatures reported by each drive’s SMART data.');
    const withTemp = (lastDrives || []).filter((x) => typeof x.temperatureC === 'number' && x.temperatureC > 0);
    if (withTemp.length) {
      withTemp.forEach((x) => drv.row.appendChild(tempTile((x.model || ('Disk ' + x.number)), x.temperatureC, 'drive')));
    } else {
      drv.row.appendChild(el('p', 'muted', 'No drive temperatures available (not all drives report one).'));
    }
    host.appendChild(drv.s);

    // Fans.
    const fans = arr(d.fans);
    const fan = section('Fans');
    if (d.fansSupported && fans.length) {
      fans.forEach((f, i) => fan.row.appendChild(metric((f.name || ('Fan ' + (i + 1))), (f.speed ? f.speed + ' rpm' : (f.active ? 'On' : '—')))));
    } else {
      fan.row.appendChild(el('p', 'muted', 'Fan speeds aren’t exposed by Windows on this PC. (Most consumer hardware doesn’t report RPM without a vendor tool.)'));
    }
    host.appendChild(fan.s);

    // Reference guide — what the numbers mean, honest about the sensor limits.
    host.appendChild(guide());
  }

  async function read() {
    if (busy) { toast('Already reading.'); return; }
    busy = true;
    els.status.hidden = false;
    els.statusText.textContent = 'Reading temperatures…';
    els.read.disabled = true;
    els.syncro.disabled = true;
    try {
      // Kick off the drive-temp reuse in parallel; tolerate it being unavailable.
      const drivesP = (window.drives && window.drives.list) ? window.drives.list().catch(() => null) : Promise.resolve(null);
      const res = await window.thermal.read();
      const dres = await drivesP;
      // drives.ps1 gives a single object, not an array, on a PC with one disk.
      lastDrives = (dres && dres.ok && dres.data) ? arr(dres.data.drives) : [];
      if (!res || !res.ok || !res.data || res.data.ok !== true) {
        els.result.innerHTML = '';
        els.result.appendChild(el('p', 'test-err', 'Could not read temperatures: ' + ((res && res.error) || (res && res.data && res.data.error) || 'unknown')));
        last = null;
        return;
      }
      last = res.data;
      render(res.data);
      // Only offer Send to Syncro when at least one sensor actually reported —
      // otherwise the note would carry only the caveat line and no readings.
      els.syncro.disabled = !hasReadings();
    } catch (e) {
      els.result.innerHTML = '';
      els.result.appendChild(el('p', 'test-err', 'Could not read temperatures: ' + ((e && e.message) || e)));
      last = null;
    } finally {
      busy = false; els.read.disabled = false; els.status.hidden = true;
    }
  }

  // True when at least one temperature/fan value was actually captured.
  function hasReadings() {
    if (!last) return false;
    const zones = arr(last.zones).some((z) => z.tempC != null);
    const gpus = (last.gpuSource === 'nvidia-smi' ? arr(last.gpus) : []).some((g) => g.tempC != null);
    const drvs = (lastDrives || []).some((x) => typeof x.temperatureC === 'number' && x.temperatureC > 0);
    const fans = (last.fansSupported ? arr(last.fans) : []).some((f) => f.speed || f.active);
    return zones || gpus || drvs || fans;
  }

  function syncroHtml() {
    if (!last || !hasReadings()) return '';
    const rows = (title, items) => items.length
      ? '<p style="margin:6px 0 2px"><b>' + title + '</b></p><ul style="margin:0 0 6px 18px">' + items.join('') + '</ul>'
      : '';
    const zoneItems = arr(last.zones).map((z) => '<li>' + esc(zoneShort(z.name)) + ': ' + (z.tempC != null ? z.tempC + ' &deg;C (approx)' : '-') + '</li>');
    const gpuItems = (last.gpuSource === 'nvidia-smi' ? arr(last.gpus) : []).map((g) => '<li>' + esc(g.name || 'GPU') + ': ' + (g.tempC != null ? g.tempC + ' &deg;C' : '-') + '</li>');
    const drvItems = (lastDrives || []).filter((x) => typeof x.temperatureC === 'number' && x.temperatureC > 0).map((x) => '<li>' + esc(x.model || ('Disk ' + x.number)) + ': ' + x.temperatureC + ' &deg;C</li>');
    const fanItems = (last.fansSupported ? arr(last.fans) : []).map((f, i) => '<li>' + esc(f.name || ('Fan ' + (i + 1))) + ': ' + (f.speed ? f.speed + ' rpm' : (f.active ? 'on' : '-')) + '</li>');
    let html = '<p><i>Temperatures Windows reports without a low-level driver. ACPI zone values are approximate.</i></p>';
    html += rows('CPU / board (ACPI zones)', zoneItems);
    html += rows('GPU', gpuItems);
    html += rows('Drives', drvItems);
    html += rows('Fans', fanItems);
    return html;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  function doSyncro() {
    if (!last) return;
    if (window.tmSyncroPost) window.tmSyncroPost(els.syncro, 'TM Toolset — Thermals', syncroHtml());
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.read = $('#thRead');
    els.syncro = $('#thSyncro');
    els.status = $('#thermalStatus');
    els.statusText = $('#thermalStatusText');
    els.result = $('#thermalResult');
    if (!els.read) return;

    els.read.addEventListener('click', read);
    els.syncro.addEventListener('click', doSyncro);
    if (window.thermal && window.thermal.onProgress) {
      window.thermal.onProgress((msg) => { if (busy) els.statusText.textContent = msg; });
    }
  });
})();

// ---- Before and after the clean-out (Group C, screens 25-26) ----
// Idle and 3-minute load readings, once before the clean-out and once after.
// The load itself runs in main (thermal/load.js), which holds every limit; this
// card only starts it, shows it, stops it and sends a heartbeat every 5 s
// while the tab is on screen. Readings are numbers only. They go to the job
// (TMJobs.keep, the step note) and the job record (TMJobRecord.change), and
// nowhere else. Phase rule: "before" until a before-load reading exists, then
// "after"; running again once both exist replaces the after readings.
(function () {
  const GOOD = 70, WARN = 90;      // the board / CPU bands (thermal-ui BANDS.board)
  const TILE_GOOD = 90, TILE_WARN = 94;
  const KEYS = ['bi', 'bl', 'bd', 'ai', 'al', 'ad'];
  const els = {};
  let th = {};              // { bi, bl, bd, ai, al, ad, bt, at, typed: [] }
  let busy = '';            // '', 'idle', 'load'
  let noCpu = false;        // the last read had no CPU / board sensor
  let beatTimer = null;
  let leftTab = false;
  let runPhase = 'before';
  let thRun = '';           // the guided job the readings belong to ('' = none yet)

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function tnum(v) { return Number.isInteger(v) && v >= 1 && v <= 149 ? v : null; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hm(ms) { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function mmss(ms) { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + pad(s % 60); }
  function minSec(ms) { const s = Math.max(0, Math.round(ms / 1000)); const m = Math.floor(s / 60); return (m ? m + ' min ' : '') + (s % 60) + ' s'; }
  function phase() { return tnum(th.bl) == null ? 'before' : 'after'; }
  function onScreen() { const p = $('#panel-thermal'); return !!(p && !p.hidden && !document.hidden); }
  function hottest(list) { let m = null; for (const v of list) { const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null; if (n != null && n > 0 && n < 150 && (m == null || n > m)) m = n; } return m; }

  // The readings belong to one guided job. When a different job starts in the
  // same session (a second job on this PC), its before and after start empty,
  // so the report and the Overview never show another job's temperatures.
  // Readings taken with no job running go with the job that starts next; a
  // finished job keeps its readings for the hand-over.
  function activeRun() {
    try { const a = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null; return a && a.run ? String(a.run) : ''; } catch { return ''; }
  }
  function syncRun() {
    const r = activeRun();
    if (!r || busy) return;
    if (thRun && r !== thRun) { th = {}; noCpu = false; if (els.msg) message('', ''); }
    thRun = r;
  }

  // ---- the readings, for the job, the report and the Overview ----
  function readings() {
    syncRun();
    const out = {};
    for (const k of KEYS) if (tnum(th[k]) != null) out[k] = th[k];
    if (!Object.keys(out).length) return null;
    for (const k of ['bt', 'at']) if (Number.isFinite(th[k]) && th[k] > 0) out[k] = th[k];
    const typed = arr(th.typed).filter((k) => ['bi', 'bl', 'ai', 'al'].includes(k) && out[k] != null);
    if (typed.length) out.typed = typed;
    return out;
  }
  function pair() { syncRun(); const b = tnum(th.bl), a = tnum(th.al); return b != null && a != null ? { before: b, after: a } : null; }
  function customerTile() {
    const p = pair();
    if (!p) return null;
    return { val: p.after + ' °C', sub: 'under load, was ' + p.before + ' °C', cls: p.after <= TILE_GOOD ? 'good' : p.after <= TILE_WARN ? 'warn' : 'bad' };
  }
  function store() {
    const r = readings();
    try { if (r && window.TMJobs && window.TMJobs.keep) window.TMJobs.keep('thermal', r); } catch { /* ignore */ }
    try {
      if (r && window.TMJobRecord && window.TMJobRecord.change) {
        const nums = Object.assign({}, r); delete nums.bt; delete nums.at;
        window.TMJobRecord.change('thermal', nums);
      }
    } catch { /* ignore */ }
    try {
      const b = tnum(th.bl), a = tnum(th.al);
      if (window.TMJobs && window.TMJobs.signal) {
        if (b != null && a != null) window.TMJobs.signal('thermals', { text: 'load ' + b + ' before, ' + a + ' after', kind: a <= WARN ? 'ok' : 'warn' });
        else if (b != null) window.TMJobs.signal('thermals', { text: 'load ' + b + ' before', kind: '', done: false });
        const last = a != null ? a : b;
        if (last != null) window.TMJobs.signal('loadtemp', { text: 'load ' + last, kind: last <= WARN ? 'ok' : 'warn' });
      }
    } catch { /* ignore */ }
  }

  // ---- drawing ----
  function band(c, load) {
    if (c <= GOOD) return { cls: 'ok', word: 'Normal' };
    if (c <= WARN) return { cls: 'amber', word: load ? 'Warm, normal under load' : 'Warm' };
    return { cls: 'bad', word: 'Hot' };
  }
  function readRow(label, c, load, typed) {
    const row = el('div', 'th-read');
    row.appendChild(el('span', 'th-read__lbl', label));
    row.appendChild(el('b', 'th-read__val th-tnum' + (c != null ? '' : ' th-read__val--none'), c != null ? c + ' °C' : 'Not read yet'));
    if (c != null) {
      const b = band(c, load);
      const pills = el('span', 'th-read__pills');
      pills.appendChild(el('span', 'bk-badge bk-badge--' + b.cls, b.word));
      if (typed) pills.appendChild(el('span', 'bk-badge', 'Typed in from HWiNFO'));
      row.appendChild(pills);
    }
    return row;
  }
  function drawRun(host, which) {
    const p = which === 'before' ? 'b' : 'a';
    const i = tnum(th[p + 'i']), l = tnum(th[p + 'l']), d = tnum(th[p + 'd']);
    const at = th[which === 'before' ? 'bt' : 'at'];
    const typed = arr(th.typed);
    host.textContent = '';
    host.classList.toggle('th-run--now', !busy && phase() === which && (which === 'before' || tnum(th.bl) != null));
    host.appendChild(el('p', 'th-cap', (which === 'before' ? 'Before clean-out' : 'After clean-out') + (at && (i != null || l != null) ? ' · ' + hm(at) : '')));
    host.appendChild(readRow('Idle', i, false, typed.includes(p + 'i')));
    host.appendChild(readRow('Under load, 3 min', l, true, typed.includes(p + 'l')));
    const note = (i != null || l != null) ? 'CPU / board sensor (approximate).' + (d != null ? ' Hottest drive: ' + d + ' °C.' : '') : (which === 'before' ? 'Read it before you clean.' : 'Read it again after the clean-out.');
    host.appendChild(el('p', 'muted th-run__note', note));
  }
  function render() {
    if (!els.card) return;
    syncRun();
    drawRun(els.before, 'before');
    drawRun(els.after, 'after');
    const p = pair();
    if (p) {
      const diff = p.before - p.after;
      els.pill.hidden = false;
      els.pill.className = 'bk-badge ' + (diff > 0 ? 'bk-badge--ok' : diff === 0 ? 'bk-badge--amber' : 'bk-badge--bad');
      els.pill.textContent = diff > 0 ? diff + ' °C cooler under load' : diff === 0 ? 'No cooler under load' : (-diff) + ' °C hotter under load';
    } else els.pill.hidden = true;
    const job = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null;
    els.sub.textContent = (job ? job.name + ' · ' : '') + 'Read it at idle, then run the 3-minute load. Once before you clean, once after.';
    const ph = phase();
    const b = th, both = tnum(b.bl) != null && tnum(b.al) != null;
    els.note.textContent = busy === 'load' ? 'The load is running. Stay on this tab until it finishes.' : both ? 'Both readings are done. Run them again to replace them.'
      : ph === 'before' ? (tnum(b.bi) == null ? 'Start before you clean: read it at idle, then run the load.' : 'Now run the 3-minute load for the before reading.')
        : (tnum(b.ai) == null ? 'Before readings done. Clean it out, then read it again for the after readings.' : 'Now run the 3-minute load for the after reading.');
    els.idle.disabled = !!busy;
    els.load.disabled = !!busy;
    els.noSensor.hidden = !noCpu || busy === 'load';
    const lp = ph === 'before' ? 'Before clean-out' : 'After clean-out';
    els.typedLbl.textContent = lp + ', under load';
  }
  function message(kind, title, body) {
    els.msg.textContent = '';
    if (!title) return;
    const box = el('div', kind === 'charger' ? 'th-state th-state--warn' : 'bk-panel bk-result bk-result--' + kind);
    box.appendChild(el(kind === 'charger' ? 'b' : 'h4', null, title));
    if (body) box.appendChild(el(kind === 'charger' ? 'span' : 'p', null, body));
    els.msg.appendChild(box);
  }
  function charger() { message('charger', 'Plug the charger in first', 'On battery, a laptop slows itself down, which hides the heat. Plug it in, then run the load again.'); }

  // ---- read at idle ----
  async function readIdle() {
    if (busy || !window.thermal || !window.thermal.read) return;
    busy = 'idle'; message('', ''); render();
    els.note.textContent = 'Reading temperatures…';
    const ph = phase();
    try {
      const res = await window.thermal.read();
      const d = res && res.ok && res.data && res.data.ok === true ? res.data : null;
      if (!d) { message('bad', 'The temperatures could not be read', ((res && res.error) || (res && res.data && res.data.error) || 'Windows did not answer') + '. Try again; if it keeps failing, restart TM Toolset.'); return; }
      const cpu = hottest(arr(d.zones).map((z) => z && z.tempC));
      const drive = hottest([d.driveMaxC]);
      noCpu = cpu == null;
      const p = ph === 'before' ? 'b' : 'a';
      if (cpu != null) { th[p + 'i'] = cpu; th.typed = arr(th.typed).filter((k) => k !== p + 'i'); }
      if (drive != null) th[p + 'd'] = drive;
      if (cpu != null || drive != null) { th[ph === 'before' ? 'bt' : 'at'] = Date.now(); store(); }
      if (noCpu) message('', '');
    } catch (e) {
      message('bad', 'The temperatures could not be read', ((e && e.message) || 'Unknown error') + '. Try again; if it keeps failing, restart TM Toolset.');
    } finally { busy = ''; render(); }
  }

  // ---- the 3-minute load ----
  function beat() { if (busy === 'load' && onScreen() && window.thermal && window.thermal.loadBeat) Promise.resolve(window.thermal.loadBeat()).catch(() => {}); }
  function stopBeat() { if (beatTimer) clearInterval(beatTimer); beatTimer = null; }
  async function runLoad() {
    if (busy || !window.thermal || !window.thermal.loadStart) return;
    runPhase = phase();
    leftTab = false;
    message('', '');
    busy = 'load'; render();
    let res = null;
    try { res = await window.thermal.loadStart(runPhase); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    if (!res || !res.ok) {
      busy = ''; render();
      if (res && res.code === 'battery') charger();
      else message('bad', 'The load test did not start', (res && res.error) || 'Restart TM Toolset and try again.');
      return;
    }
    els.liveName.textContent = (runPhase === 'before' ? 'Before clean-out' : 'After clean-out') + ' · under load';
    els.liveCpu.textContent = 'Reading…'; els.liveGpu.textContent = 'Reading…'; els.liveDrive.textContent = 'Reading…';
    setTime(0, 180000);
    els.live.hidden = false;
    render();
    stopBeat();
    beatTimer = setInterval(beat, 5000);
    try { els.stop.focus(); } catch { /* ignore */ }
  }
  function setTime(elapsed, limit) {
    const lim = limit || 180000;
    els.liveTime.textContent = mmss(elapsed) + ' of ' + mmss(lim);
    const pct = Math.max(0, Math.min(100, (elapsed / lim) * 100));
    els.meterFill.style.width = pct + '%';
    els.meter.setAttribute('aria-valuenow', String(Math.round(elapsed / 1000)));
    els.meter.setAttribute('aria-valuetext', mmss(elapsed) + ' of ' + mmss(lim));
  }
  function onLoad(msg) {
    if (!msg || typeof msg !== 'object') return;
    const last = msg.last || {};
    if (msg.state === 'running') {
      if (busy !== 'load') return;
      setTime(Number(msg.elapsed) || 0, Number(msg.limit) || 180000);
      if (last.cpu != null) els.liveCpu.textContent = last.cpu + ' °C';
      else if (Number(msg.elapsed) > 0 && !msg.hasCpu) els.liveCpu.textContent = 'Not reported';
      els.liveGpu.textContent = last.gpu != null ? last.gpu + ' °C' : (last.gpuFitted ? 'Not reported' : (Number(msg.elapsed) > 0 ? 'Not fitted' : 'Reading…'));
      els.liveDrive.textContent = last.drive != null ? last.drive + ' °C' : (Number(msg.elapsed) > 0 ? 'Not reported' : 'Reading…');
      return;
    }
    if (msg.state !== 'done') return;
    stopBeat();
    const wasMine = busy === 'load';
    busy = '';
    els.live.hidden = true;
    const ph = msg.phase === 'after' ? 'after' : 'before';
    const p = ph === 'before' ? 'b' : 'a';
    const peak = msg.peak || {};
    if (msg.recorded && tnum(peak.cpu) != null) {
      th[p + 'l'] = peak.cpu;
      th.typed = arr(th.typed).filter((k) => k !== p + 'l');
      if (tnum(peak.drive) != null) th[p + 'd'] = Math.max(tnum(th[p + 'd']) || 0, peak.drive);
      th[ph === 'before' ? 'bt' : 'at'] = th[ph === 'before' ? 'bt' : 'at'] || Date.now();
      store();
      noCpu = false;
    }
    if (!msg.hasCpu) noCpu = true;
    const reason = msg.reason;
    if (reason === 'heat') {
      const which = tnum(peak.cpu) >= 95 ? 'CPU / board sensor' : tnum(peak.gpu) >= 95 ? 'graphics card' : 'drive';
      const hit = which === 'CPU / board sensor' ? peak.cpu : which === 'graphics card' ? peak.gpu : peak.drive;
      message('bad', 'The load test stopped at 95 °C', 'The ' + which + ' reached ' + hit + ' °C after ' + minSec(Number(msg.elapsed) || 0) + ', so the app stopped the load. Clean out the dust and check the fans, then run it again. If it still runs this hot, renew the thermal paste.');
    } else if (reason === 'battery') charger();
    else if (reason === 'time') {
      if (msg.recorded) message('ok', 'Load test finished', 'The hottest CPU / board reading was ' + peak.cpu + ' °C. It is saved as “' + (ph === 'before' ? 'Before' : 'After') + ' clean-out, under load”.');
      else message('warn', 'The load ran for 3 minutes, but there is no reading', 'This PC doesn’t report its processor temperature to Windows. Type the hottest CPU figure HWiNFO showed below.');
    } else if (reason === 'stop') {
      if (leftTab) message('warn', 'The load test stopped when you left the Thermals tab', 'Nothing was saved. Stay on this tab for the 3 minutes, then run it again.');
      else if (wasMine) message('warn', 'Load test stopped', 'Nothing was saved, as it did not run for the full 3 minutes.');
    } else if (reason === 'away') message('warn', 'The load test stopped', 'The Thermals tab stopped answering, so the app ended the load. Nothing was saved. Run it again and stay on this tab.');
    else if (reason === 'error') message('bad', 'The load test stopped early', 'The load process ended on its own. Nothing was saved. Try again; if it keeps happening, restart TM Toolset.');
    render();
    try { if (wasMine && els.load && !els.card.contains(document.activeElement)) els.load.focus(); else if (wasMine && document.activeElement === els.stop) els.load.focus(); } catch { /* ignore */ }
  }
  async function stopNow() {
    if (busy !== 'load' || !window.thermal || !window.thermal.loadStop) return;
    els.stop.disabled = true;
    try { await window.thermal.loadStop(); } catch { /* main also stops it when the heartbeat ends */ }
    els.stop.disabled = false;
  }

  // ---- typed in from HWiNFO ----
  function saveTyped() {
    const v = String(els.typed.value || '').trim();
    if (!/^\d{2,3}$/.test(v) || Number(v) < 20 || Number(v) > 120) {
      message('bad', 'That reading was not saved', 'Type a whole number from 20 to 120, as HWiNFO shows it.');
      try { els.typed.focus(); } catch { /* ignore */ }
      return;
    }
    const ph = phase();
    const k = (ph === 'before' ? 'b' : 'a') + 'l';
    th[k] = Number(v);
    th.typed = arr(th.typed).filter((x) => x !== k).concat(k);
    th[ph === 'before' ? 'bt' : 'at'] = th[ph === 'before' ? 'bt' : 'at'] || Date.now();
    els.typed.value = '';
    store();
    message('ok', 'Reading saved', (ph === 'before' ? 'Before' : 'After') + ' clean-out, under load: ' + v + ' °C, typed in from HWiNFO.');
    render();
  }

  // A job carried on after a restart brings its readings back.
  function restore() {
    syncRun();
    if (busy || readings()) return;
    try {
      const k = window.TMJobs && window.TMJobs.kept ? window.TMJobs.kept('thermal') : null;
      if (k) { th = Object.assign({}, k, { typed: arr(k.typed) }); render(); }
    } catch { /* ignore */ }
  }

  window.TMThermal = Object.freeze({ readings, pair, customerTile });

  window.addEventListener('DOMContentLoaded', () => {
    els.card = $('#thHand');
    if (!els.card) return;
    Object.assign(els, {
      sub: $('#thHandSub'), pill: $('#thHandPill'), before: $('#thRunBefore'), after: $('#thRunAfter'),
      live: $('#thLive'), liveName: $('#thLiveName'), liveTime: $('#thLiveTime'), meter: $('#thMeter'), meterFill: $('#thMeterFill'),
      liveCpu: $('#thLiveCpu'), liveGpu: $('#thLiveGpu'), liveDrive: $('#thLiveDrive'), stop: $('#thStop'),
      msg: $('#thMsg'), noSensor: $('#thNoSensor'), typed: $('#thTyped'), typedLbl: $('#thTypedLbl'), typedSave: $('#thTypedSave'),
      note: $('#thHandNote'), idle: $('#thIdle'), load: $('#thLoad'),
    });
    els.idle.addEventListener('click', readIdle);
    els.load.addEventListener('click', runLoad);
    els.stop.addEventListener('click', stopNow);
    els.typedSave.addEventListener('click', saveTyped);
    els.typed.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveTyped(); } });
    if (window.thermal && window.thermal.onLoad) window.thermal.onLoad(onLoad);
    // Leaving the tab stops the load at once (main also stops it when the heartbeat ends).
    const panel = $('#panel-thermal');
    if (panel && window.MutationObserver) {
      new MutationObserver(() => {
        if (panel.hidden && busy === 'load') { leftTab = true; stopNow(); }
        if (!panel.hidden) { restore(); render(); }
      }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
    render();
    setTimeout(restore, 1500);
  });
})();
