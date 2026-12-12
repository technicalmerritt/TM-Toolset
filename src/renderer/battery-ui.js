'use strict';

(function () {
  const els = {};
  let loaded = false;
  let loading = null;        // the in-flight load() promise, so Send to Syncro can wait for it
  let lastBattery = null;
  let lastOk = false;        // true only after a successful, error-free render — gates Send to Syncro
  let syncroBusy = false;
  const FRESH_MS = 2 * 60 * 1000; // a warmed (prefetched) read older than this is re-read

  function $(s) { return document.querySelector(s); }
  function G() { return window.TMBattery; }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v, d = 0) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function metric(label, value, cls) {
    const b = el('div', 'metric' + (cls ? ' metric--' + cls : ''));
    b.appendChild(el('div', 'metric__val', value));
    b.appendChild(el('div', 'metric__lbl', label));
    return b;
  }
  function readAt(data) {
    const t = data && data.generatedAt ? new Date(data.generatedAt) : null;
    return t && !isNaN(t) ? t : null;
  }

  // First automatic load may adopt the read Overview warmed at startup, but only
  // if it is recent. Refresh (and anything after the first load) always reads again.
  async function fetchBattery(fresh) {
    const warm = window.TMPrefetch && window.TMPrefetch.take('battery'); // always drain it
    if (!fresh && warm) {
      try {
        const res = await warm;
        const t = res && res.ok && res.data ? readAt(res.data) : null;
        if (t && Date.now() - t.getTime() < FRESH_MS) return res;
      } catch { /* fall through to a fresh read */ }
    }
    return window.battery.list();
  }

  function load(opts) {
    if (loading) return loading;
    const fresh = !!(opts && opts.fresh) || loaded;
    loaded = true; lastOk = false;
    setBusy(true);
    loading = (async () => {
      try {
        const res = await fetchBattery(fresh);
        if (!res || res.ok !== true) { showError(null, res ? res.error : 'Unknown error'); return; }
        render(res.data || {});
      } catch (e) { showError(null, (e && e.message) || String(e)); }
      finally { setBusy(false); loading = null; }
    })();
    return loading;
  }

  function setBusy(on) {
    els.status.hidden = !on;
    if (on) els.error.hidden = true;
    if (els.panel) els.panel.setAttribute('aria-busy', String(!!on));
    if (els.refresh) { els.refresh.disabled = !!on; els.refresh.textContent = on ? 'Reading…' : 'Refresh'; }
  }

  function showError(title, detail, msg) {
    lastOk = false;
    els.status.hidden = true; els.content.hidden = true;
    if (els.errorTitle) els.errorTitle.textContent = title || 'Couldn’t read battery health';
    if (els.errorMsg) els.errorMsg.textContent = msg || 'Windows didn’t return a battery report. This is usually temporary, so try again. If it keeps failing, run powercfg /batteryreport in a command prompt to see Windows’ own message.';
    els.errorDetail.textContent = detail || '(no detail)';
    if (els.errorMore) els.errorMore.hidden = !detail;
    els.error.hidden = false;
  }

  function batteryCard(b, data, index, count) {
    const T = G();
    const wear = T.wearOf(b);
    const g = T.band(wear);
    const capOk = T.capacityUsable(b);
    const card = el('section', 'drive-card');

    const head = el('div', 'drive-head');
    const title = el('div', 'drive-title');
    title.appendChild(el('h2', null, count > 1 ? 'Battery ' + (index + 1) : 'Battery'));
    title.appendChild(el('div', 'drive-sub', [b.manufacturer, b.chemistry, b.id].filter(Boolean).join('  ·  ')));
    head.appendChild(title);

    const ring = el('div', 'drive-health drive-health--' + g.cls);
    ring.style.setProperty('--pct', g.health != null ? g.health : 0);
    ring.setAttribute('role', 'img');
    ring.setAttribute('aria-label', g.health != null ? 'Battery health ' + g.health + '%, ' + g.short.toLowerCase() : 'Battery health unknown');
    const inner = el('div', 'drive-health__inner');
    inner.append(el('span', 'drive-health__pct', g.health != null ? g.health + '%' : '—'), el('small', null, g.health != null ? 'Health' : 'Unknown'));
    ring.appendChild(inner);
    head.appendChild(ring);
    card.appendChild(head);

    const strip = el('div', 'metric-strip');
    strip.appendChild(metric('Wear', wear != null ? wear + ' %' : 'Unknown', g.cls));
    if (capOk) {
      if (b.fullChargeCapacity != null) strip.appendChild(metric('Full charge', T.wh(b.fullChargeCapacity), b.fullChargeCapacity === 0 ? 'bad' : ''));
      if (b.designCapacity) strip.appendChild(metric('Design capacity', T.wh(b.designCapacity)));
    }
    strip.appendChild(metric('Cycle count', b.cycleCount ? String(num(b.cycleCount)) : 'Not reported'));
    // Charge level is for the whole laptop, so it goes on the first card only.
    if (index === 0 && data.currentChargePct != null) strip.appendChild(metric('Charge now', num(data.currentChargePct) + ' %' + (data.onACPower === true ? ', plugged in' : data.onACPower === false ? ', on battery' : '')));
    card.appendChild(strip);

    const specs = el('div', 'kv drive-specs');
    const add = (k, v) => { if (v == null || v === '') return; specs.append(el('div', 'kv__k', k), el('div', 'kv__v', String(v))); };
    add('Serial', b.serial);
    add('Chemistry', b.chemistry);
    if (capOk) {
      add('Design capacity', b.designCapacity ? b.designCapacity + ' mWh' : null);
      add('Full charge capacity', b.fullChargeCapacity != null ? b.fullChargeCapacity + ' mWh' + (b.fullChargeCapacity === 0 ? ' (dead, or the gauge isn’t reporting)' : '') : null);
    } else if (b.relativeCapacity || b.designCapacity || b.fullChargeCapacity) {
      add('Capacity', 'Reported in relative units, not mWh, so Wh figures aren’t shown');
    }
    card.appendChild(specs);

    card.appendChild(el('p', 'muted', g.verdict));
    return card;
  }

  function upsCard(list) {
    const box = el('section', 'crash-summary');
    box.appendChild(el('h2', null, list.length > 1 ? 'UPS batteries' : 'UPS battery'));
    box.appendChild(el('p', 'muted', 'Windows also reports ' + list.map((b) => [b.manufacturer, b.id].filter(Boolean).join(' ') || 'a UPS').join(', ') + '. That’s an uninterruptible power supply, not a laptop battery, so it isn’t graded here.'));
    return box;
  }

  // ---- Syncro private note ----
  function modelName(data) {
    const s = data && data.report && data.report.system;
    return s ? [s.manufacturer, s.product].filter(Boolean).join(' ') : '';
  }
  function buildSyncroHtml() {
    // Refuse to emit a report unless the last read genuinely succeeded. Returning
    // '' lets tmSyncroPost's empty-html guard show "Nothing to send yet" instead
    // of posting a false "No battery detected" note after a failed/in-flight read.
    if (!lastOk) return '';
    const T = G();
    const e = window.tmEsc || ((s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const data = lastBattery || {};
    const t = readAt(data) || new Date();
    const out = ['<p><strong>TM Toolset — Battery Health</strong><br>Read ' + e(t.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })) + (modelName(data) ? '<br>' + e(modelName(data)) : '') + '</p>'];
    const state = T.outcome(data);
    const packs = T.packs(data);
    if (state === 'none' || state === 'ups-only') {
      out.push('<p>No laptop battery reported to Windows. ' + (T.isLaptopRole(data) ? 'This is a laptop, so the pack may be dead, disconnected or not communicating.' : 'Normal for a desktop.') + '</p>');
    } else {
      const worst = T.primary(data);
      const gw = T.band(T.wearOf(worst));
      out.push('<p><strong>' + e(packs.length > 1 ? 'Worst battery: ' + gw.short : gw.short) + '</strong>' + (gw.health != null ? ' (' + gw.health + '% health)' : '') + '</p>');
      packs.forEach((b, i) => {
        const g = T.band(T.wearOf(b));
        const label = packs.length > 1 ? 'Battery ' + (i + 1) : 'Battery';
        const bits = [];
        bits.push(g.health != null ? 'health <strong>' + g.health + '%</strong>, wear ' + T.wearOf(b) + '%' : 'wear could not be read (no design capacity reported)');
        if (b.cycleCount) bits.push(e(b.cycleCount) + ' cycles');
        if (T.capacityUsable(b) && b.fullChargeCapacity != null) bits.push('full charge ' + e(T.wh(b.fullChargeCapacity)) + (b.designCapacity ? ' of ' + e(T.wh(b.designCapacity)) + ' design' : ''));
        out.push('<p><strong>' + e(label) + '</strong>' + (b.id || b.manufacturer ? ' (' + e([b.manufacturer, b.id].filter(Boolean).join(' ')) + ')' : '') + ': ' + bits.join(', ') + '.<br>' + e(g.verdict) + '</p>');
      });
      const pns = window.TMBatteryFinder ? window.TMBatteryFinder.summary(data) : [];
      if (pns.length) out.push('<p>Replacement part numbers: ' + pns.map((p) => '<strong>' + e(p) + '</strong>').join(', ') + ' (confirm against the label on the old pack).</p>');
    }
    const ups = T.upsList(data);
    if (ups.length) out.push('<p>A UPS battery is also attached (not graded).</p>');
    out.push('<p><em>Generated by TM Toolset · Technical Merritt Computer Services</em></p>');
    return out.join('\n');
  }

  function render(data) {
    const T = G();
    lastBattery = data;
    lastOk = false;
    const state = T.outcome(data);
    if (state === 'error') {
      showError(null, (data && data.error ? data.error : 'No data') + (data && data.line ? '  (line ' + data.line + ': ' + (data.near || '') + ')' : ''));
      return;
    }
    if (state === 'unreadable') {
      showError('Battery found, but its report couldn’t be read', 'Windows sees ' + (num(data.wmiBatteryCount) || 1) + ' battery' + (num(data.wmiBatteryCount) > 1 ? ' devices' : '') + (data.currentChargePct != null ? ' at ' + num(data.currentChargePct) + '% charge' : '') + ', but the battery report came back empty.',
        'Windows can see a battery, but its battery report didn’t return the pack’s details, so health can’t be graded. Try again. If it keeps failing, run powercfg /batteryreport in a command prompt, or check the battery page in the BIOS.');
      return;
    }
    // Past the error gates: a valid read. "No battery" is a legitimate desktop
    // result and is fine to send; only a failed/incomplete read is not.
    lastOk = true;
    els.status.hidden = true; els.error.hidden = true; els.content.hidden = false;
    els.content.innerHTML = '';
    if (state === 'none' || state === 'ups-only') {
      const laptop = T.isLaptopRole(data);
      const box = el('section', 'crash-summary');
      box.appendChild(el('h2', null, 'No laptop battery reported'));
      box.appendChild(el('p', 'muted', laptop
        ? 'This is a laptop, but no battery is reporting to Windows. The pack may be dead, unplugged inside, or its controller isn’t responding. Check the battery connector and the battery page in the BIOS.'
        : 'No battery is reporting to Windows. On a desktop that’s normal. On a laptop, the pack may be dead, unplugged inside, or its controller isn’t responding: check the battery connector and the battery page in the BIOS.'));
      els.content.appendChild(box);
      const ups = T.upsList(data);
      if (ups.length) els.content.appendChild(upsCard(ups));
      return;
    }
    const packs = T.packs(data);
    packs.forEach((b, i) => els.content.appendChild(batteryCard(b, data, i, packs.length)));
    const ups = T.upsList(data);
    if (ups.length) els.content.appendChild(upsCard(ups));
    if (window.TMBatteryFinder) window.TMBatteryFinder.render(els.content, data);
  }

  async function sendToSyncro() {
    if (syncroBusy) return; // don't let a fast second click post an empty note then a real one
    syncroBusy = true;
    try {
      if (!loaded || loading) await load();
      if (lastOk && window.TMBatteryFinder && window.TMBatteryFinder.ready) await window.TMBatteryFinder.ready(4000);
      await window.tmSyncroPost(els.syncro, 'TM Toolset — Battery Health', buildSyncroHtml());
    } finally { syncroBusy = false; }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.panel = $('#panel-battery');
    els.status = $('#batteryStatus');
    els.error = $('#batteryError');
    els.errorTitle = $('#batteryErrorTitle');
    els.errorMsg = $('#batteryErrorMsg');
    els.errorMore = $('#batteryErrorMore');
    els.errorDetail = $('#batteryErrorDetail');
    els.content = $('#batteryContent');
    els.refresh = $('#batteryRefresh');
    els.syncro = $('#batterySyncro');
    if (!els.content) return;
    els.refresh && els.refresh.addEventListener('click', () => load({ fresh: true }));
    const retry = $('#batteryErrorRetry'); if (retry) retry.addEventListener('click', () => load({ fresh: true }));
    const copy = $('#batteryErrorCopy');
    if (copy) copy.addEventListener('click', () => {
      const txt = [els.errorTitle && els.errorTitle.textContent, els.errorDetail && els.errorDetail.textContent].filter(Boolean).join('\n');
      if (window.tmCopy) window.tmCopy(txt);
    });
    els.syncro && els.syncro.addEventListener('click', sendToSyncro);
    const tab = document.querySelector('.tab[data-tab="battery"]');
    if (tab) tab.addEventListener('click', () => { if (!loaded) load(); });
  });

  window.TMBatteryUi = { _test: { buildSyncroHtml: () => buildSyncroHtml(), load } };
})();
