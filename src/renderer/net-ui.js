'use strict';

// Networking tab: status & gotchas, internet speed test, LAN ping + discovery.
(function () {
  const els = {};
  let loadedOnce = false;
  let busy = false;
  let progressMode = null;   // 'speed' | 'discover'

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
  function metric(label, value, cls) {
    const b = el('div', 'metric' + (cls ? ' metric--' + cls : ''));
    b.appendChild(el('div', 'metric__val', value));
    b.appendChild(el('div', 'metric__lbl', label));
    return b;
  }

  // ---------- status & gotchas ----------
  function loadStatus() {
    els.statusBusy.hidden = false;
    els.error.hidden = true;
    els.warnings.innerHTML = '';
    els.cards.innerHTML = '';
    return ((window.TMPrefetch && window.TMPrefetch.take('net')) || window.net.info()).then((res) => {
      els.statusBusy.hidden = true;
      if (!res || !res.ok) { els.error.hidden = false; els.errorDetail.textContent = (res && res.error) || 'Unknown error.'; return; }
      renderStatus(res.data || {});
    }).catch((e) => { els.statusBusy.hidden = true; els.error.hidden = false; els.errorDetail.textContent = (e && e.message) || String(e); });
  }

  function renderStatus(d) {
    const warns = d.warnings || [];
    els.warnings.innerHTML = '';
    if (!warns.length) {
      els.warnings.appendChild(el('div', 'net-ok', '✓ No network gotchas detected.'));
    }
    for (const w of warns) {
      const card = el('div', 'net-warn net-warn--' + (w.sev === 'bad' ? 'bad' : 'warn'));
      const body = el('div', 'net-warn__body');
      body.appendChild(el('div', 'net-warn__title', (w.sev === 'bad' ? '✖ ' : '⚠ ') + w.title));
      body.appendChild(el('div', 'net-warn__detail muted', w.detail));
      card.appendChild(body);
      if (w.fix === 'setprivate') {
        const btn = el('button', 'btn btn--primary btn--sm', 'Set to Private');
        btn.type = 'button';
        btn.addEventListener('click', () => {
          btn.disabled = true;
          window.net.setPrivate().then((res) => {
            const r = (res && res.data) || {};
            if (res && res.ok && r.ok) { toast(r.changed && r.changed.length ? ('Set to Private: ' + r.changed.join(', ')) : 'Updated.'); loadStatus(); }
            else if (res && res.cancelled) { btn.disabled = false; } // answered Cancel in the confirmation window: nothing to report
            else if (r.error === 'admin') { toast('Needs administrator rights — use the “Run as administrator” banner.'); btn.disabled = false; }
            else { toast('Could not change the profile.'); btn.disabled = false; }
          }).catch(() => { btn.disabled = false; });
        });
        card.appendChild(btn);
      }
      els.warnings.appendChild(card);
    }

    // info cards
    els.cards.innerHTML = '';
    const grid = el('div', 'kv net-kv');
    const add = (k, v) => { if (v == null || v === '') return; grid.append(el('div', 'kv__k', k), el('div', 'kv__v', String(v))); };
    add('IPv4 address', d.ipv4);
    add('Gateway', d.gateway);
    add('DNS', (d.dns || []).join(', '));
    for (const p of (d.profiles || [])) {
      add('Network — ' + p.name, p.category + '  (' + p.ipv4 + ')');
    }
    for (const a of (d.adapters || [])) {
      add('Adapter — ' + a.name, [a.desc, a.speed].filter(Boolean).join('  ·  '));
    }
    els.cards.appendChild(grid);
  }

  // ---------- internet speed ----------
  function runSpeed() {
    if (busy) { toast('Something is already running.'); return; }
    busy = true; progressMode = 'speed';
    els.speedResult.hidden = true;
    els.speedRunner.hidden = false;
    els.speedLog.textContent = '';
    els.speedState.textContent = 'Running…';
    els.speedState.className = 'repairs-state repairs-state--run';
    els.speedGo.disabled = true;
    window.net.speed().then((res) => {
      const d = (res && res.data) || {};
      if (!res || !res.ok || d.ok !== true) {
        els.speedState.textContent = 'Failed';
        els.speedState.className = 'repairs-state repairs-state--bad';
        appendSpeed('[error] ' + ((res && res.error) || 'speed test failed'));
        return;
      }
      // One half can fail while the other is measured: show what was measured
      // and say plainly that the rest failed (the reason is in the log above).
      const partial = !!(d.downloadError || d.uploadError);
      els.speedState.textContent = partial ? 'Finished with errors' : 'Done';
      els.speedState.className = 'repairs-state repairs-state--' + (partial ? 'bad' : 'good');
      els.speedResult.hidden = false;
      els.speedResult.innerHTML = '';
      els.speedResult.appendChild(metric('Download', (d.downloadMbps != null ? d.downloadMbps : '—') + ' Mbps', d.downloadMbps >= 100 ? 'good' : d.downloadMbps >= 25 ? 'warn' : 'bad'));
      els.speedResult.appendChild(metric('Upload', (d.uploadMbps != null ? d.uploadMbps : '—') + ' Mbps', d.uploadMbps >= 20 ? 'good' : d.uploadMbps >= 5 ? 'warn' : 'bad'));
      els.speedResult.appendChild(metric('Latency', (d.latencyMs != null ? d.latencyMs : '—') + ' ms', d.latencyMs == null ? 'bad' : d.latencyMs <= 30 ? 'good' : d.latencyMs <= 80 ? 'warn' : 'bad'));
    }).catch((e) => { els.speedState.textContent = 'Failed'; els.speedState.className = 'repairs-state repairs-state--bad'; appendSpeed('[error] ' + ((e && e.message) || e)); })
      .finally(() => { busy = false; progressMode = null; els.speedGo.disabled = false; });
  }
  function appendSpeed(line) { els.speedLog.textContent += String(line).replace(/\s+$/, '') + '\n'; els.speedLog.scrollTop = els.speedLog.scrollHeight; }

  // ---------- LAN ----------
  function runPing() {
    if (busy) { toast('Something is already running.'); return; }
    busy = true;
    els.pingResult.hidden = false;
    els.pingResult.innerHTML = '';
    els.pingResult.appendChild(el('p', 'muted', 'Pinging…'));
    els.pingGo.disabled = true;
    window.net.ping(els.pingTarget.value.trim()).then((res) => {
      const d = (res && res.data) || {};
      els.pingResult.innerHTML = '';
      if (!res || !res.ok || d.ok !== true) {
        if (d.error === 'no-target') els.pingResult.appendChild(el('p', 'test-err', 'No gateway found to ping — type a host.'));
        else if (res && res.code === 'bad-target') els.pingResult.appendChild(el('p', 'test-err', res.error));
        else els.pingResult.appendChild(el('p', 'test-err', 'Ping failed: ' + ((res && res.error) || d.error || 'error')));
        return;
      }
      els.pingResult.appendChild(el('p', 'muted', 'Target: ' + d.target));
      // No reply at all: the script reports 0 ms for every timing, which must
      // not be shown as a (green) reading. Jitter also needs two replies.
      const dead = !d.received;
      if (dead) els.pingResult.appendChild(el('p', 'test-err', 'No reply from ' + d.target + '. Check the address, or the device may be off or set to ignore pings.'));
      const row = el('div', 'net-speed');
      if (dead) {
        row.appendChild(metric('Avg', '—', 'bad'));
        row.appendChild(metric('Min / Max', '—', 'bad'));
        row.appendChild(metric('Jitter', '—', 'bad'));
      } else {
        const oneReply = d.received < 2;
        row.appendChild(metric('Avg', (d.avgMs != null ? d.avgMs : '—') + ' ms', d.avgMs == null ? 'bad' : d.avgMs <= 30 ? 'good' : d.avgMs <= 80 ? 'warn' : 'bad'));
        row.appendChild(metric('Min / Max', d.minMs + ' / ' + d.maxMs + ' ms'));
        if (oneReply || d.jitterMs == null) row.appendChild(metric('Jitter', '—', 'bad'));
        else row.appendChild(metric('Jitter', d.jitterMs + ' ms', d.jitterMs <= 10 ? 'good' : d.jitterMs <= 30 ? 'warn' : 'bad'));
      }
      row.appendChild(metric('Loss', d.lossPct + ' %', d.lossPct === 0 ? 'good' : d.lossPct <= 10 ? 'warn' : 'bad'));
      els.pingResult.appendChild(row);
    }).catch((e) => { els.pingResult.innerHTML = ''; els.pingResult.appendChild(el('p', 'test-err', 'Ping failed: ' + ((e && e.message) || e))); })
      .finally(() => { busy = false; els.pingGo.disabled = false; });
  }

  function runDiscover() {
    if (busy) { toast('Something is already running.'); return; }
    busy = true; progressMode = 'discover';
    els.discoverList.innerHTML = '';
    els.discoverHint.textContent = 'Scanning…';
    els.discoverGo.disabled = true;
    window.net.discover().then((res) => {
      const d = (res && res.data) || {};
      if (!res || !res.ok || d.ok !== true) {
        els.discoverHint.textContent = '';
        els.discoverList.appendChild(el('p', 'test-err', d.error === 'no-subnet' ? 'No usable subnet (is this PC on a network?).'
          : (res && res.code === 'not-private') ? res.error
            : ('Scan failed: ' + ((res && res.error) || d.error || 'error'))));
        return;
      }
      els.discoverHint.textContent = d.count + ' device(s) on ' + d.subnet;
      els.discoverList.innerHTML = '';
      for (const h of (d.hosts || [])) {
        const row = el('div', 'net-dev');
        row.appendChild(el('span', 'bk-mono net-dev__ip', h.ip));
        row.appendChild(el('span', 'net-dev__name', h.name || '—'));
        row.appendChild(el('span', 'muted net-dev__ms', h.ms + ' ms'));
        els.discoverList.appendChild(row);
      }
      if (!d.hosts || !d.hosts.length) els.discoverList.appendChild(el('p', 'muted', 'Nothing answered (some devices hide from pings / firewall).'));
    }).catch((e) => { els.discoverHint.textContent = ''; els.discoverList.appendChild(el('p', 'test-err', 'Scan failed: ' + ((e && e.message) || e))); })
      .finally(() => { busy = false; progressMode = null; els.discoverGo.disabled = false; });
  }

  // ---------- DNS & Wi-Fi ----------
  function loadWifi() {
    els.wifiResult.innerHTML = '';
    els.wifiResult.appendChild(el('p', 'muted', 'Reading Wi-Fi…'));
    window.net.wifi().then((res) => {
      const d = (res && res.data) || {};
      els.wifiResult.innerHTML = '';
      if (!res || !res.ok || d.ok !== true) { els.wifiResult.appendChild(el('p', 'test-err', 'Could not read Wi-Fi.')); return; }
      if (!d.connected) { els.wifiResult.appendChild(el('p', 'muted', 'No active Wi-Fi connection (this PC is wired or the adapter is off).')); return; }
      const row = el('div', 'net-speed');
      if (d.signalPct != null) row.appendChild(metric('Signal', d.signalPct + ' %', d.signalPct >= 70 ? 'good' : d.signalPct >= 40 ? 'warn' : 'bad'));
      if (d.rxMbps) row.appendChild(metric('Receive', d.rxMbps + ' Mbps'));
      if (d.txMbps) row.appendChild(metric('Transmit', d.txMbps + ' Mbps'));
      if (row.childNodes.length) els.wifiResult.appendChild(row);
      const add = (k, v) => { if (!v) return; const r = el('div', 'net-dev'); r.appendChild(el('span', 'net-dev__name', k)); r.appendChild(el('span', 'muted net-dev__ms', v)); els.wifiResult.appendChild(r); };
      add('Network (SSID)', d.ssid);
      add('Band', d.band);
      add('Channel', d.channel);
      add('Radio type', d.radio);
      add('State', d.state);
    }).catch(() => { els.wifiResult.innerHTML = ''; els.wifiResult.appendChild(el('p', 'test-err', 'Could not read Wi-Fi.')); });
  }

  function runDnsBench() {
    if (busy) { toast('Something is already running.'); return; }
    busy = true; progressMode = 'dns';
    els.dnsResult.innerHTML = '';
    els.dnsHint.textContent = 'Benchmarking…';
    els.dnsGo.disabled = true;
    window.net.dnsBench().then((res) => {
      const d = (res && res.data) || {};
      els.dnsResult.innerHTML = '';
      if (!res || !res.ok || d.ok !== true) { els.dnsHint.textContent = ''; els.dnsResult.appendChild(el('p', 'test-err', 'Benchmark failed: ' + ((res && res.error) || (d && d.error) || 'error'))); return; }
      const list = d.resolvers || [];
      // Prefer the median (robust to one blip); fall back to avgMs for older data.
      const scoreOf = (r) => (r.medianMs != null ? r.medianMs : r.avgMs);
      const answered = list.filter((r) => r.ok && scoreOf(r) != null);
      const best = answered.length ? Math.min.apply(null, answered.map(scoreOf)) : null;
      els.dnsHint.textContent = answered.length
        ? ('Fastest: ' + answered.reduce((a, b) => (scoreOf(a) <= scoreOf(b) ? a : b)).name + ' — median over ' + (d.rounds || 1) + ' rounds, cache flushed each lookup')
        : 'No resolver answered.';
      const row = el('div', 'net-speed');
      for (const r of list) {
        const score = scoreOf(r);
        if (!r.ok || score == null) { row.appendChild(metric(r.name + ' (' + r.ip + ')', 'no resp.', 'bad')); continue; }
        const cls = (best != null && score === best) ? 'good' : score <= 40 ? 'good' : score <= 90 ? 'warn' : 'bad';
        const tile = metric(r.name + ' (' + r.ip + ')', score + ' ms', cls);
        const bits = [];
        if (r.medianMs != null) bits.push('median of ' + (r.samples != null ? r.samples : '?') + ' samples');
        if (r.minMs != null && r.maxMs != null) bits.push('range ' + r.minMs + '–' + r.maxMs + ' ms');
        if (r.failed) bits.push(r.failed + ' of ' + r.total + ' lookups failed');
        if (bits.length) tile.title = bits.join(' · ');
        row.appendChild(tile);
      }
      els.dnsResult.appendChild(row);
    }).catch((e) => { els.dnsHint.textContent = ''; els.dnsResult.appendChild(el('p', 'test-err', 'Benchmark failed: ' + ((e && e.message) || e))); })
      .finally(() => { busy = false; progressMode = null; els.dnsGo.disabled = false; });
  }

  // ---------- sub-nav ----------
  let wifiLoaded = false;
  function showSub(name) {
    for (const b of document.querySelectorAll('#panel-network .subtab')) b.classList.toggle('subtab--active', b.dataset.nsub === name);
    const map = { status: 'net-status', speed: 'net-speed', lan: 'net-lan', dns: 'net-dns' };
    for (const k of Object.keys(map)) { const s = document.getElementById(map[k]); if (s) s.hidden = k !== name; }
    if (name === 'dns' && !wifiLoaded) { wifiLoaded = true; loadWifi(); }
  }

  function wire() {
    els.statusBusy = $('#netStatusBusy'); els.error = $('#netError'); els.errorDetail = $('#netErrorDetail');
    els.warnings = $('#netWarnings'); els.cards = $('#netCards');
    els.speedGo = $('#netSpeedGo'); els.speedResult = $('#netSpeedResult'); els.speedRunner = $('#netSpeedRunner'); els.speedState = $('#netSpeedState'); els.speedLog = $('#netSpeedLog');
    els.pingTarget = $('#netPingTarget'); els.pingGo = $('#netPingGo'); els.pingResult = $('#netPingResult');
    els.discoverGo = $('#netDiscoverGo'); els.discoverHint = $('#netDiscoverHint'); els.discoverList = $('#netDiscoverList');
    els.wifiGo = $('#netWifiGo'); els.wifiResult = $('#netWifiResult');
    els.dnsGo = $('#netDnsGo'); els.dnsHint = $('#netDnsHint'); els.dnsResult = $('#netDnsResult');
    if (!els.warnings) return;

    for (const b of document.querySelectorAll('#panel-network .subtab')) b.addEventListener('click', () => showSub(b.dataset.nsub));
    $('#netRefresh').addEventListener('click', loadStatus);
    els.speedGo.addEventListener('click', runSpeed);
    els.pingGo.addEventListener('click', runPing);
    els.pingTarget.addEventListener('keydown', (e) => { if (e.key === 'Enter') runPing(); });
    els.discoverGo.addEventListener('click', runDiscover);
    if (els.wifiGo) els.wifiGo.addEventListener('click', loadWifi);
    if (els.dnsGo) els.dnsGo.addEventListener('click', runDnsBench);

    if (window.net && window.net.onProgress) {
      window.net.onProgress((msg) => {
        if (progressMode === 'speed') appendSpeed(msg);
        else if (progressMode === 'discover') els.discoverHint.textContent = msg;
        else if (progressMode === 'dns' && els.dnsHint) els.dnsHint.textContent = msg;
      });
    }

    const tab = document.querySelector('.tab[data-tab="network"]');
    if (tab) tab.addEventListener('click', () => { if (!loadedOnce) { loadedOnce = true; loadStatus(); } });
  }

  window.addEventListener('DOMContentLoaded', wire);
})();
