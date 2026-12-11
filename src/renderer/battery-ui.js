'use strict';

(function () {
  const els = {};
  let loaded = false;
  let loading = false;
  let lastBattery = null;
  let lastOk = false;        // true only after a successful, error-free render — gates Send to Syncro
  let syncroBusy = false;

  function $(s) { return document.querySelector(s); }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v, d = 0) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function healthClass(p) { return p >= 80 ? 'good' : p >= 50 ? 'warn' : 'bad'; }
  function metric(label, value, cls) {
    const b = el('div', 'metric' + (cls ? ' metric--' + cls : ''));
    b.appendChild(el('div', 'metric__val', value));
    b.appendChild(el('div', 'metric__lbl', label));
    return b;
  }

  async function load() {
    if (loading) return;
    loading = true; loaded = true; lastOk = false;
    els.status.hidden = false; els.error.hidden = true; els.content.hidden = true;
    try {
      const res = await ((window.TMPrefetch && window.TMPrefetch.take('battery')) || window.battery.list());
      if (!res || res.ok !== true) { showError(res ? res.error : 'Unknown error'); return; }
      render(res.data || {});
    } catch (e) { showError((e && e.message) || String(e)); }
    finally { loading = false; }
  }

  function showError(msg) {
    lastOk = false;
    els.status.hidden = true; els.content.hidden = true;
    els.errorDetail.textContent = msg || '(no detail)';
    els.error.hidden = false;
  }

  function batteryCard(b, data) {
    // Wear can be genuinely unreadable (firmware reports no design capacity).
    // Treat that as Unknown rather than defaulting to 0 (which fabricated a
    // reassuring "100% health / good").
    const wearKnown = typeof b.wearPct === 'number' && Number.isFinite(b.wearPct);
    const wear = wearKnown ? b.wearPct : null;
    const health = wearKnown ? Math.max(1, Math.min(100, Math.round(100 - wear))) : null;
    const card = el('section', 'drive-card');

    const head = el('div', 'drive-head');
    const title = el('div', 'drive-title');
    title.appendChild(el('h3', null, b.manufacturer ? (b.manufacturer + ' battery') : 'Battery'));
    title.appendChild(el('div', 'drive-sub', [b.chemistry, b.id].filter(Boolean).join('  ·  ')));
    head.appendChild(title);

    const ring = el('div', 'drive-health drive-health--' + (health != null ? healthClass(health) : 'warn'));
    ring.style.setProperty('--pct', health != null ? health : 0);
    const inner = el('div', 'drive-health__inner');
    inner.append(el('span', 'drive-health__pct', health != null ? health + '%' : '—'), el('small', null, health != null ? 'Health' : 'Unknown'));
    ring.appendChild(inner);
    head.appendChild(ring);
    card.appendChild(head);

    const strip = el('div', 'metric-strip');
    strip.appendChild(metric('Wear', wearKnown ? Math.max(0, wear) + ' %' : 'Unknown', wearKnown ? healthClass(health) : 'warn'));
    if (b.fullChargeCapacity) strip.appendChild(metric('Full charge', (b.fullChargeCapacity / 1000).toFixed(1) + ' Wh'));
    if (b.designCapacity) strip.appendChild(metric('Design capacity', (b.designCapacity / 1000).toFixed(1) + ' Wh'));
    if (b.cycleCount != null) strip.appendChild(metric('Cycle count', String(num(b.cycleCount))));
    if (data.currentChargePct != null) strip.appendChild(metric('Charge now', num(data.currentChargePct) + ' %' + (data.onACPower ? ' (AC)' : '')));
    card.appendChild(strip);

    const specs = el('div', 'kv drive-specs');
    const add = (k, v) => { if (v == null || v === '') return; specs.append(el('div', 'kv__k', k), el('div', 'kv__v', String(v))); };
    add('Serial', b.serial);
    add('Chemistry', b.chemistry);
    add('Design capacity', b.designCapacity ? b.designCapacity + ' mWh' : null);
    add('Full charge capacity', b.fullChargeCapacity ? b.fullChargeCapacity + ' mWh' : null);
    card.appendChild(specs);

    let verdict;
    if (!wearKnown) verdict = 'Battery wear could not be read on this PC — the firmware did not report a usable design capacity. The figures below are what Windows could read.';
    else if (wear >= 40) verdict = 'Heavily worn — the pack holds well under 60% of its design capacity. Recommend replacement.';
    else if (wear >= 25) verdict = 'Noticeable wear — runtime will be clearly reduced. Flag to the customer.';
    else if (wear >= 15) verdict = 'Some wear, normal for an older laptop.';
    else verdict = 'Battery is in good health.';
    card.appendChild(el('p', 'muted', verdict));

    return card;
  }

  function buildSyncroHtml() {
    // Refuse to emit a report unless the last read genuinely succeeded. Returning
    // '' lets tmSyncroPost's empty-html guard show "Nothing to send yet" instead
    // of posting a false "No battery detected" note after a failed/in-flight read.
    if (!lastOk) return '';
    const e = window.tmEsc || ((s) => s);
    const data = lastBattery || {};
    const out = ['<p><strong>TM Toolset — Battery Health</strong><br>' + e(new Date().toLocaleString()) + '</p>'];
    if (!data.hasBattery) {
      out.push('<p>No battery detected (desktop or no battery present).</p>');
    } else {
      for (const b of arr(data.batteries)) {
        const wearKnown = typeof b.wearPct === 'number' && Number.isFinite(b.wearPct);
        const healthStr = wearKnown
          ? 'health <strong>' + Math.min(100, Math.max(1, Math.round(100 - b.wearPct))) + '%</strong>, wear ' + Math.max(0, b.wearPct) + '%'
          : 'wear could not be read (no design capacity reported)';
        const chargeStr = (b.fullChargeCapacity && b.designCapacity)
          ? ', full charge ' + (b.fullChargeCapacity / 1000).toFixed(1) + ' Wh of ' + (b.designCapacity / 1000).toFixed(1) + ' Wh design'
          : (b.fullChargeCapacity ? ', full charge ' + (b.fullChargeCapacity / 1000).toFixed(1) + ' Wh' : '');
        out.push('<p><strong>' + e(b.manufacturer || 'Battery') + '</strong> — ' + healthStr +
          (b.cycleCount != null ? ', ' + e(b.cycleCount) + ' cycles' : '') +
          chargeStr + '</p>');
      }
      const pns = window.TMBatteryFinder ? window.TMBatteryFinder.summary(data) : [];
      if (pns.length) out.push('<p>Replacement part numbers: ' + pns.map((p) => '<strong>' + e(p) + '</strong>').join(', ') + ' (confirm against the label on the old pack).</p>');
    }
    out.push('<p><em>Generated by TM Toolset · Technical Merritt Computer Services</em></p>');
    return out.join('\n');
  }

  function render(data) {
    lastBattery = data;
    lastOk = false;
    if (data && data.error) {
      showError(data.error + (data.line ? '  (line ' + data.line + ': ' + (data.near || '') + ')' : ''));
      return;
    }
    // Past the error gate: a valid, error-free read. "No battery" is a legitimate
    // desktop result and is fine to send; only a failed/incomplete read is not.
    lastOk = true;
    els.status.hidden = true; els.error.hidden = true; els.content.hidden = false;
    els.content.innerHTML = '';
    if (!data.hasBattery) {
      const box = el('section', 'crash-summary');
      box.appendChild(el('h2', null, 'No battery detected'));
      box.appendChild(el('p', 'muted', 'This looks like a desktop, or no battery is present/reporting. Battery health only applies to laptops and tablets.'));
      els.content.appendChild(box);
      return;
    }
    for (const b of arr(data.batteries)) els.content.appendChild(batteryCard(b, data));
    if (window.TMBatteryFinder) window.TMBatteryFinder.render(els.content, data);
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.status = $('#batteryStatus');
    els.error = $('#batteryError');
    els.errorDetail = $('#batteryErrorDetail');
    els.content = $('#batteryContent');
    els.refresh = $('#batteryRefresh');
    els.syncro = $('#batterySyncro');
    if (!els.content) return;
    els.refresh && els.refresh.addEventListener('click', load);
    els.syncro && els.syncro.addEventListener('click', () => {
      if (syncroBusy) return; // don't let a fast second click post an empty note then a real one
      const fire = () => window.tmSyncroPost(els.syncro, 'TM Toolset — Battery Health', buildSyncroHtml());
      if (!loaded) { syncroBusy = true; load().then(fire).finally(() => { syncroBusy = false; }); }
      else fire();
    });
    const tab = document.querySelector('.tab[data-tab="battery"]');
    if (tab) tab.addEventListener('click', () => { if (!loaded) load(); });
  });
})();
