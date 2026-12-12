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
