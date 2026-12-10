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
  function cpuCls(c) { return c == null ? '' : c <= 60 ? 'good' : c <= 80 ? 'warn' : 'bad'; }
  function driveCls(c) { return c == null ? '' : c <= 45 ? 'good' : c <= 55 ? 'warn' : 'bad'; }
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
      zones.forEach((z, i) => cpu.row.appendChild(metric(zoneShort(z.name) || ('Zone ' + (i + 1)), (z.tempC != null ? z.tempC + ' °C' : '—'), cpuCls(z.tempC))));
    } else {
      cpu.row.appendChild(el('p', 'muted', 'No ACPI thermal zone is exposed on this PC. This is common on laptops — use HWiNFO for a full readout.'));
    }
    host.appendChild(cpu.s);

    // GPU — nvidia-smi only.
    const gpus = arr(d.gpus);
    const gpu = section('Graphics (GPU)');
    if (d.gpuSource === 'nvidia-smi' && gpus.length) {
      gpus.forEach((g) => gpu.row.appendChild(metric(g.name || 'GPU', (g.tempC != null ? g.tempC + ' °C' : '—'), cpuCls(g.tempC))));
    } else {
      gpu.row.appendChild(el('p', 'muted', 'No NVIDIA GPU detected. Only NVIDIA GPUs can be read here (via nvidia-smi); Intel/AMD GPU temps need a dedicated tool.'));
    }
    host.appendChild(gpu.s);

    // Drives — reuse the SMART temperatures from the drive-health read.
    const drv = section('Drives', 'Temperatures reported by each drive’s SMART data.');
    const withTemp = (lastDrives || []).filter((x) => typeof x.temperatureC === 'number' && x.temperatureC > 0);
    if (withTemp.length) {
      withTemp.forEach((x) => drv.row.appendChild(metric((x.model || ('Disk ' + x.number)), x.temperatureC + ' °C', driveCls(x.temperatureC))));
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
      lastDrives = (dres && dres.ok && dres.data && Array.isArray(dres.data.drives)) ? dres.data.drives : [];
      if (!res || !res.ok || !res.data || res.data.ok !== true) {
        els.result.innerHTML = '';
        els.result.appendChild(el('p', 'test-err', 'Could not read temperatures: ' + ((res && res.error) || (res && res.data && res.data.error) || 'unknown')));
        last = null;
        return;
      }
      last = res.data;
      render(res.data);
      els.syncro.disabled = false;
    } catch (e) {
      els.result.innerHTML = '';
      els.result.appendChild(el('p', 'test-err', 'Could not read temperatures: ' + ((e && e.message) || e)));
      last = null;
    } finally {
      busy = false; els.read.disabled = false; els.status.hidden = true;
    }
  }

  function syncroHtml() {
    if (!last) return '';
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
