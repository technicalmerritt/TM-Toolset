'use strict';

(function () {
  const els = {};
  let loaded = false;
  let loading = false;
  let lastDrives = [];
  const progressNodes = {}; // `${disk}:${kind}` -> text node for live test progress
  const surfaceByDisk = {}; // disk number -> last surface read test summary, feeds the health verdict
  const cardRefreshers = {}; // disk number -> () => re-evaluate that card's health ring

  function $(s) { return document.querySelector(s); }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v, d = 0) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function fmtBytes(b) {
    b = Number(b) || 0;
    if (b <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
  }

  // ---- SMART attribute names (common ATA set) ----
  const SMART_NAMES = {
    1: 'Read error rate', 3: 'Spin-up time', 4: 'Start/stop count', 5: 'Reallocated sectors',
    7: 'Seek error rate', 9: 'Power-on hours', 10: 'Spin retry count', 11: 'Recalibration retries',
    12: 'Power cycle count', 171: 'Program fail count', 172: 'Erase fail count', 173: 'Wear levelling count',
    174: 'Unexpected power loss', 175: 'Program fail (worst)', 177: 'Wear levelling', 179: 'Used reserved blocks',
    181: 'Program fail total', 182: 'Erase fail total', 183: 'SATA downshift errors', 184: 'End-to-end error',
    187: 'Reported uncorrectable', 188: 'Command timeout', 189: 'High fly writes', 190: 'Airflow temperature',
    191: 'G-sense error rate', 192: 'Power-off retract count', 193: 'Load/unload cycles', 194: 'Temperature',
    195: 'Hardware ECC recovered', 196: 'Reallocation events', 197: 'Current pending sectors',
    198: 'Offline uncorrectable', 199: 'UDMA CRC error count', 200: 'Multi-zone error rate',
    201: 'Soft read error rate', 231: 'SSD life left', 232: 'Available reserved space', 233: 'Media wear-out',
    234: 'Thermal throttle', 241: 'Total LBAs written', 242: 'Total LBAs read', 249: 'NAND writes',
  };
  // Attributes where a non-zero RAW value is a bad sign.
  const RAW_BAD = new Set([5, 10, 184, 187, 188, 196, 197, 198, 199, 201, 171, 172, 181, 182]);

  function attrMap(dr) {
    const m = {};
    for (const a of arr(dr.smartAttributes)) if (a && a.id != null) m[a.id] = a;
    return m;
  }
  function rawOf(m, id) { return m[id] ? num(m[id].raw) : 0; }
  function hasAttr(m, id) { return !!m[id]; }

  // A drive is "bridged" when it's reached through a USB enclosure/adapter or a
  // SCSI translation layer. Those commonly block the drive's real SMART, so
  // Windows hands back placeholder telemetry instead.
  function looksBridged(dr) {
    const bus = (dr.busType || '').toLowerCase();
    const iface = (dr.interface || '').toLowerCase();
    const model = (dr.model || '').toLowerCase();
    return bus === 'usb' || bus === 'scsi' || iface === 'scsi' ||
      /\busb\b|scsi disk device|nvme ?& ?sata|sata.?bridge|external/.test(model);
  }
  function serialIsPlaceholder(s) {
    s = (s || '').trim();
    return !s || /^0+$/.test(s) || /^[Ff]+$/.test(s);
  }
  // When a USB bridge blocks SMART, Windows' reliability counters return
  // placeholder zeros — 0% wear, an all-zero serial, a generic "...SCSI Disk
  // Device" model. Reading that as a genuine 0% wear / 100% health hides a worn
  // drive behind a false green ring (exactly what HD Sentinel catches and we
  // missed). Detect it so we can honestly say "can't read" instead of inventing
  // a number. Real NVMe-log or ATA-passthrough data is never a placeholder.
  function smartIsPlaceholder(dr) {
    if (dr.nvme) return false;
    if (arr(dr.smartAttributes).length > 0) return false;
    const src = (dr.smartSource || '').toLowerCase();
    if (src !== 'reliability-counter' && src !== 'none') return false;
    const noLiveTelemetry = dr.temperatureC == null && !(num(dr.powerOnHours) > 0);
    const ph = serialIsPlaceholder(dr.serial);
    if (looksBridged(dr) && (ph || noLiveTelemetry)) return true; // bridge not passing SMART
    if (ph && noLiveTelemetry) return true;                       // nothing real at all
    return false;
  }

  // ---- Health %: data-integrity focused ----
  function healthPct(dr, m) {
    const nv = dr.nvme;
    if (nv) {
      let h = 100 - num(nv.percentageUsed);
      // Available spare is a normalised 0–100 % (validated in drives.ps1), present
      // only when real NVMe telemetry was read — so a reported 0 is a dead drive,
      // not an absent field. The old `> 0` guard excluded exactly that worst case,
      // leaving a spent-spare drive showing ~100% health (green). Catch spare at or
      // below the drive's own threshold, AND treat 0% spare as effectively dead.
      if (num(nv.spareThreshold) > 0 && num(nv.availableSpare) <= num(nv.spareThreshold)) h = Math.min(h, 20);
      if (num(nv.availableSpare) <= 0) h = Math.min(h, 10);
      if (num(nv.mediaErrors) > 0) h -= Math.min(45, 10 + num(nv.mediaErrors));
      if (num(nv.criticalWarning) !== 0) h = Math.min(h, 25);
      const hs = (dr.health || '').toLowerCase();
      if (hs && hs !== 'healthy') h = Math.min(h, 40);
      return Math.max(1, Math.min(100, Math.round(h)));
    }
    let h = 100;
    const re = rawOf(m, 5), pend = rawOf(m, 197), unc = rawOf(m, 198) + rawOf(m, 187), crc = rawOf(m, 199);
    if (re > 0) h -= Math.min(55, 8 + re * 2);
    if (pend > 0) h -= Math.min(45, 12 + pend * 3);
    if (unc > 0) h -= Math.min(55, 15 + unc * 3);
    if (crc > 0) h -= Math.min(12, 2 + crc);
    // Normalised value vs prefail threshold. The 0xD1 READ THRESHOLDS command is
    // obsolete; SSDs, NVMe-behind-RAID/VMD and USB bridges routinely return
    // absent or garbage thresholds, so a HEALTHY attribute can look "<= threshold"
    // and used to pin health to a false 10%. Only trust a threshold that is a
    // real prefail band value (1..253) AND is backed by the worst-ever value, and
    // never hard-fail a drive Windows itself still calls Healthy.
    const hs = (dr.health || '').toLowerCase();
    const winHealthy = hs === 'healthy';
    for (const a of arr(dr.smartAttributes)) {
      if (a.threshold != null && a.value != null && a.threshold > 0 && a.threshold < 254) {
        if (a.value <= a.threshold && a.worst != null && a.worst <= a.threshold) {
          h = Math.min(h, winHealthy ? 56 : 10); // Caution, not Failing, when Windows says Healthy
        } else if (a.value - a.threshold <= 12) h -= 12;
      }
    }
    h -= num(dr.wearPct);
    if (hs && hs !== 'healthy') h = Math.min(h, 40);
    return Math.max(1, Math.min(100, Math.round(h)));
  }

  // ---- Performance %: responsiveness focused ----
  function performancePct(dr, m) {
    const nv = dr.nvme;
    if (nv) {
      let p = 100;
      if (num(nv.temperatureC) >= 70) p -= 15;
      if ((num(nv.criticalWarning) & 0x02) !== 0) p -= 20; // temperature warning
      if (num(nv.mediaErrors) > 0) p -= 10;
      return Math.max(1, Math.min(100, Math.round(p)));
    }
    let p = 100;
    const crc = rawOf(m, 199);
    if (crc > 0) p -= Math.min(45, 5 + crc * 2);
    if (rawOf(m, 10) > 0) p -= Math.min(20, rawOf(m, 10) * 2);
    if (rawOf(m, 188) > 0) p -= Math.min(20, rawOf(m, 188));
    if (rawOf(m, 5) > 0) p -= 10;
    if (rawOf(m, 197) > 0) p -= 10;
    for (const id of [1, 7]) {
      const a = m[id];
      if (a && a.value != null && a.threshold != null && a.threshold > 0 && a.threshold < 254 && a.value - a.threshold <= 20) p -= 8;
    }
    return Math.max(1, Math.min(100, Math.round(p)));
  }

  // Does this drive actually report SMART we can trust? USB enclosures usually
  // don't, so we must NOT present a confident "100%" built on nothing.
  function smartIsKnown(dr) {
    if (smartIsPlaceholder(dr)) return false;
    if (dr.nvme) return true;
    if (arr(dr.smartAttributes).length > 0) return true;
    const src = (dr.smartSource || '').toLowerCase();
    if (src === 'nvme-log' || src === 'ata-passthrough') return true;
    // Reliability counters only count as real if the drive is actually giving
    // live telemetry. The USB-bridge placeholder (0% wear, all-zero serial, no
    // temperature/hours) is already excluded by smartIsPlaceholder above; here
    // we accept genuine live temperature/hours, or a wear figure backed by a
    // real (non-placeholder) serial.
    if (src === 'reliability-counter') {
      if (dr.temperatureC != null || num(dr.powerOnHours) > 0) return true;
      if (dr.wearPct != null && !serialIsPlaceholder(dr.serial)) return true;
    }
    return false;
  }
  // A number standing for this particular drive (its serial and model run
  // through a short hash), so a result never moves to another drive that is
  // given the same disk number and size, such as the next one put in a dock.
  // The serial itself is never kept.
  function driveSig(dr) {
    const s = String((dr && dr.serial) || '').trim() + '|' + String((dr && dr.model) || '').trim();
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }
  function summariseSurface(d, dr) {
    return {
      disk: num(dr && dr.number),
      sizeGB: num(dr && dr.sizeGB),
      sig: driveSig(dr),
      readErrors: num(d.readErrors),
      slow: arr(d.slowRegions).length,
      maxMs: num(d.maxMsPerBlock),
      avgMs: num(d.avgMsPerBlock),
      tested: num(d.regionsTested),
      at: Date.now(),
    };
  }
  // The last surface read test of this drive: from this session, or kept on
  // the guided job (so a restart in the middle of a job does not lose it). A
  // result only counts for a disk of the same number AND size, so a swapped
  // drive never inherits another drive's result.
  function sameDisk(s, dr) {
    return !!s && num(s.disk, -1) === num(dr && dr.number, -2) && (!num(s.sizeGB) || !num(dr && dr.sizeGB) || num(s.sizeGB) === num(dr.sizeGB))
      && (typeof s.sig !== 'number' || s.sig === driveSig(dr));
  }
  function surfaceFor(dr) {
    if (!dr) return null;
    const mem = surfaceByDisk[dr.number];
    if (sameDisk(mem, dr)) return mem;
    const keptList = (window.TMJobs && window.TMJobs.kept) ? window.TMJobs.kept('surface') : [];
    for (const s of keptList) if (sameDisk(s, dr)) return s;
    return null;
  }
  function keepSurface() {
    if (!(window.TMJobs && window.TMJobs.keep)) return;
    const list = [];
    for (const k of Object.keys(surfaceByDisk)) {
      const s = surfaceByDisk[k];
      list.push({ disk: num(s.disk), sizeGB: num(s.sizeGB), sig: s.sig, readErrors: num(s.readErrors), slow: num(s.slow), maxMs: num(s.maxMs), avgMs: num(s.avgMs), tested: num(s.tested), at: num(s.at) });
    }
    // Results kept earlier in the job for disks not tested again this session.
    for (const s of window.TMJobs.kept('surface')) if (!list.some((x) => x.disk === s.disk)) list.push(s);
    window.TMJobs.keep('surface', list);
  }
  // The single source of truth for a drive's health. Combines SMART (when the
  // drive actually reports it) with any surface scan that's been run, so slow or
  // unreadable regions can't sit behind a green "100%".
  function assess(dr, m) {
    const surf = surfaceFor(dr);
    const placeholder = smartIsPlaceholder(dr);
    const known = !placeholder && smartIsKnown(dr);
    let pct = known ? healthPct(dr, m) : null;
    let basis = known ? 'SMART' : (placeholder ? 'SMART not readable (USB bridge)' : 'no SMART data');
    const reasons = [];

    if (surf) {
      const base = known ? pct : 100;
      if (surf.readErrors > 0) {
        pct = Math.min(base, 10); basis = known ? 'SMART + surface read test' : 'surface read test';
        reasons.push(surf.readErrors + ' unreadable region(s) in the surface read test — the drive is failing.');
      } else if (surf.maxMs >= 1200 || surf.slow >= 10) {
        pct = Math.min(base, 42); basis = known ? 'SMART + surface read test' : 'surface read test';
        reasons.push('Slow/failing regions in the surface read test (slowest ' + Math.round(surf.maxMs) + ' ms, ' + surf.slow + ' slow spot' + (surf.slow === 1 ? '' : 's') + ') — a classic sign of a weak or dying drive.');
      } else if (surf.maxMs >= 600 || surf.slow >= 3) {
        pct = Math.min(base, 66); basis = known ? 'SMART + surface read test' : 'surface read test';
        reasons.push(surf.slow + ' slow region' + (surf.slow === 1 ? '' : 's') + ' in the surface read test (slowest ' + Math.round(surf.maxMs) + ' ms) — worth watching / backing up.');
      } else if (surf.slow >= 1) {
        pct = Math.min(base, 82); basis = known ? 'SMART + surface read test' : 'surface read test';
        reasons.push('A couple of mildly slow spots in the surface read test (slowest ' + Math.round(surf.maxMs) + ' ms) — minor, keep an eye on it.');
      } else {
        // Clean surface scan. With real SMART, keep the SMART %. With no SMART at
        // all (but not a bridge placeholder), the surface read is our only signal.
        // With a bridge PLACEHOLDER, a clean read only proves the media is
        // readable — not how worn the SSD is — so health must stay Unknown.
        if (known) basis = 'SMART + surface read test';
        else if (!placeholder) { pct = 90; basis = 'surface read test'; }
        reasons.push('The surface read test found no read errors or slow regions.' + (placeholder ? ' (This only confirms the media reads — it can’t reveal the drive’s true wear through the enclosure.)' : ''));
      }
    }

    if (pct == null) {
      if (placeholder) {
        return {
          pct: null, cls: 'warn', label: 'Can’t read', basis,
          reasons: ['This drive is connected through a USB enclosure/adapter that isn’t passing its real SMART data — the serial (all zeros), firmware and 0% wear shown here are placeholders from the bridge, not the drive’s true condition, so a heavily-worn drive can still look perfect. Connect it directly to a SATA/NVMe port for an accurate reading.'].concat(reasons),
        };
      }
      return {
        pct: null, cls: 'warn', label: 'Unknown', basis,
        reasons: ['This drive doesn’t report SMART data (common for USB enclosures and some adapters), so its condition can’t be read electronically. Run a Surface read test below to actually check the media.'],
      };
    }
    pct = Math.max(1, Math.min(100, Math.round(pct)));
    const label = pct >= 85 ? 'Healthy' : pct >= 55 ? 'Caution' : 'Failing';
    if (known && !surf) reasons.push('Based on SMART only. Run a Surface read test to confirm the physical media is actually reading well.');
    return { pct, cls: healthClass(pct), label, basis, reasons };
  }

  function fmtHours(h) {
    h = num(h);
    if (h <= 0) return null;
    const years = Math.floor(h / 8760);
    const days = Math.floor((h % 8760) / 24);
    if (years > 0) return `${years} yr ${days} d  (${h.toLocaleString()} h)`;
    return `${days} d  (${h.toLocaleString()} h)`;
  }

  // Total Bytes Written — NVMe Data Units Written (×512000), else SMART 241 (×512).
  function lifetimeWrites(dr, m) {
    let bytes = 0;
    if (dr.nvme && dr.nvme.dataUnitsWritten != null) bytes = num(dr.nvme.dataUnitsWritten) * 512000;
    else if (m[241] && m[241].raw != null) bytes = num(m[241].raw) * 512;
    if (bytes <= 0) return null;
    const tb = bytes / 1e12;
    if (tb >= 1) return tb.toFixed(2) + ' TB';
    return (bytes / 1e9).toFixed(1) + ' GB';
  }

  function remainingLife(dr, m) {
    const poh = num(dr.powerOnHours);
    const isSSD = dr.nvme != null || /ssd/i.test(dr.mediaType || '') || dr.wearPct != null || hasAttr(m, 231) || hasAttr(m, 233) || hasAttr(m, 177);
    if (isSSD) {
      let used = num(dr.wearPct);
      if (dr.nvme && dr.nvme.percentageUsed != null) used = num(dr.nvme.percentageUsed);
      if (!used && m[233]) used = 100 - num(m[233].value); // media wear-out normalised
      if (!used && m[231]) used = 100 - num(m[231].value); // life-left normalised
      if (used > 0 && poh > 0) {
        const remH = poh * (100 - used) / used;
        const yrs = remH / 8760;
        return { text: `~${yrs.toFixed(1)} yr left`, note: `estimate from ${used}% life used at the current write rate` };
      }
      if (used === 0) return { text: '> 5 yr (minimal wear)', note: 'SSD reports essentially no wear yet' };
      return { text: 'n/a', note: 'drive does not report wear' };
    }
    // HDD: compare against a typical 5-year design life.
    if (poh > 0) {
      const designH = 43800;
      const remH = designH - poh;
      if (remH > 0) return { text: `~${(remH / 8760).toFixed(1)} yr left`, note: 'rough estimate vs a typical 5-yr design life' };
      return { text: 'past typical design life', note: 'beyond a typical 5-yr design life — monitor closely' };
    }
    return null;
  }

  function healthClass(p) { return p >= 85 ? 'good' : p >= 55 ? 'warn' : 'bad'; }
  function tempClass(t) { return t >= 60 ? 'bad' : t >= 50 ? 'warn' : 'good'; }

  async function load() {
    if (loading) return;
    loading = true;
    loaded = true;
    els.status.hidden = false;
    els.error.hidden = true;
    els.list.hidden = true;
    try {
      const res = await ((window.TMPrefetch && window.TMPrefetch.take('drives')) || window.drives.list());
      if (!res || res.ok !== true) { showError(res ? res.error : 'Unknown error'); return; }
      render(arr(res.data && res.data.drives));
      signalJob();
    } catch (e) {
      showError((e && e.message) || String(e));
    } finally {
      loading = false;
    }
  }

  // The guided job's "Drive health" step, from the same verdict as the cards
  // (surface read tests included). The app's own stick is left out, and so are
  // other USB drives whose health cannot be read.
  function signalJob() {
    // A USB drive whose health can be read still counts: on a data job the
    // customer's drive is often in a USB dock, and a failing one must show here.
    const ds = lastDrives.filter((d) => d && !d.appStick && (!isExternal(d) || window.tmDriveHealth(d) != null));
    if (!window.TMJobs || !ds.length) return;
    const jh = ds.map((d) => window.tmDriveHealth(d)).filter((h) => h != null), jw = jh.length ? Math.min.apply(null, jh) : null;
    window.TMJobs.signal('drives', jw == null ? { text: 'Health not readable', kind: 'warn', done: false } : { text: 'Worst drive ' + jw + '%' + (jh.length < ds.length ? ', ' + (ds.length - jh.length) + ' not readable' : ''), kind: jw < 55 ? 'bad' : (jw < 85 || jh.length < ds.length) ? 'warn' : 'ok' });
  }

  function showError(msg) {
    els.status.hidden = true;
    els.list.hidden = true;
    els.errorDetail.textContent = msg || '(no detail)';
    els.error.hidden = false;
  }

  function bar(label, value, max, cls, valueText) {
    const wrap = el('div', 'gauge');
    const top = el('div', 'gauge__top');
    top.append(el('span', 'gauge__label', label), el('span', 'gauge__val', valueText));
    const track = el('div', 'gauge__track');
    const fill = el('div', 'gauge__fill ' + (cls || ''));
    fill.style.width = Math.max(0, Math.min(100, (value / max) * 100)) + '%';
    track.appendChild(fill);
    wrap.append(top, track);
    return wrap;
  }

  function metric(label, value, cls) {
    const b = el('div', 'metric' + (cls ? ' metric--' + cls : ''));
    b.appendChild(el('div', 'metric__val', value));
    b.appendChild(el('div', 'metric__lbl', label));
    return b;
  }

  function smartTable(dr) {
    const attrs = arr(dr.smartAttributes).filter((a) => a && a.id != null);
    if (!attrs.length) return null;
    attrs.sort((a, b) => a.id - b.id);
    const t = el('table', 'smart-table');
    const thead = el('thead');
    const htr = el('tr');
    for (const h of ['ID', 'Attribute', 'Value', 'Worst', 'Thresh', 'Raw', '']) htr.appendChild(el('th', null, h));
    thead.appendChild(htr);
    t.appendChild(thead);
    const tb = el('tbody');
    for (const a of attrs) {
      const tr = el('tr');
      tr.appendChild(el('td', 'smart-id', String(a.id)));
      tr.appendChild(el('td', null, SMART_NAMES[a.id] || ('Attribute ' + a.id)));
      tr.appendChild(el('td', null, a.value != null ? String(a.value) : '—'));
      tr.appendChild(el('td', null, a.worst != null ? String(a.worst) : '—'));
      tr.appendChild(el('td', null, a.threshold != null ? String(a.threshold) : '—'));
      tr.appendChild(el('td', 'smart-raw', String(num(a.raw))));
      let status = 'OK', cls = 'ok';
      const prefail = a.threshold != null && a.value != null && a.threshold > 0 && a.threshold < 254 && a.value <= a.threshold && a.worst != null && a.worst <= a.threshold;
      if (prefail) { status = 'FAIL'; cls = 'bad'; }
      else if (RAW_BAD.has(a.id) && num(a.raw) > 0) { status = 'Watch'; cls = 'warn'; }
      const st = el('td', 'smart-st smart-st--' + cls, status);
      tr.appendChild(st);
      tb.appendChild(tr);
    }
    t.appendChild(tb);
    return t;
  }

  function nvmeTable(dr) {
    const nv = dr.nvme;
    if (!nv) return null;
    const rows = [
      ['Percentage used', num(nv.percentageUsed) + ' %', num(nv.percentageUsed) >= 80 ? 'bad' : num(nv.percentageUsed) >= 50 ? 'warn' : 'ok'],
      ['Available spare', num(nv.availableSpare) + ' %', (num(nv.availableSpare) <= 0 || (num(nv.spareThreshold) > 0 && num(nv.availableSpare) <= num(nv.spareThreshold))) ? 'bad' : 'ok'],
      ['Spare threshold', num(nv.spareThreshold) + ' %', 'ok'],
      ['Media / data errors', String(num(nv.mediaErrors)), num(nv.mediaErrors) > 0 ? 'bad' : 'ok'],
      ['Unsafe shutdowns', String(num(nv.unsafeShutdowns)), 'ok'],
      ['Critical warning flags', '0x' + (num(nv.criticalWarning)).toString(16), num(nv.criticalWarning) !== 0 ? 'bad' : 'ok'],
      ['Data units written', (num(nv.dataUnitsWritten) * 512000 / 1e12).toFixed(2) + ' TB', 'ok'],
      ['Data units read', (num(nv.dataUnitsRead) * 512000 / 1e12).toFixed(2) + ' TB', 'ok'],
    ];
    const t = el('table', 'smart-table');
    const tb = el('tbody');
    for (const [k, v, cls] of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', null, k));
      tr.appendChild(el('td', 'smart-raw', v));
      tr.appendChild(el('td', 'smart-st smart-st--' + cls, cls === 'bad' ? 'Attention' : 'OK'));
      tb.appendChild(tr);
    }
    t.appendChild(tb);
    return t;
  }

  const SOURCE_LABEL = {
    'ata-passthrough': 'Live ATA SMART (direct pass-through)',
    'nvme-log': 'Live NVMe SMART / health log',
    'nvme-usb-asmedia': 'Live NVMe SMART via USB bridge (ASMedia)',
    'nvme-usb-realtek': 'Live NVMe SMART via USB bridge (Realtek)',
    'nvme-usb-jmicron': 'Live NVMe SMART via USB bridge (JMicron)',
    'reliability-counter': 'Windows reliability counters (limited — no sector-level SMART)',
    'none': 'No SMART source available',
    'error': 'SMART read error',
  };

  // ---- Surface / speed test UI per drive ----
  function runTest(dr, kind, btn, box) {
    const disk = dr.number;
    const key = disk + ':' + kind;
    box.innerHTML = '';
    box.hidden = false;
    const prog = el('div', 'test-prog');
    prog.appendChild(el('div', 'spinner spinner--sm', ''));
    const txt = el('span', 'test-prog__txt', kind === 'surface' ? 'Starting surface read test…' : 'Starting speed test…');
    prog.appendChild(txt);
    box.appendChild(prog);
    progressNodes[key] = txt;
    btn.disabled = true;
    const other = btn.parentNode.querySelectorAll('button');
    other.forEach((b) => (b.disabled = true));
    window.TMActivity && window.TMActivity.start(key, (kind === 'surface' ? 'Surface read test' : 'Drive speed test') + ' (disk ' + disk + ')');

    const call = kind === 'surface' ? window.drives.surfaceTest(disk) : window.drives.speedTest(disk);
    call.then((res) => {
      delete progressNodes[key];
      box.innerHTML = '';
      if (!res || res.ok !== true) { box.appendChild(el('p', 'test-err', 'Test failed: ' + ((res && res.error) || 'unknown'))); return; }
      const d = res.data || {};
      if (d.error === 'admin') { box.appendChild(el('p', 'test-err', 'This test needs administrator rights. Use “Run as administrator”, then try again.')); return; }
      if (d.error === 'size') { box.appendChild(el('p', 'test-err', 'Could not read this disk’s size.')); return; }
      if (d.error === 'open') { box.appendChild(el('p', 'test-err', 'Could not open the disk for testing (' + (d.detail || '') + ').')); return; }
      if (kind === 'surface') {
        renderSurface(box, d);
        // Feed the result back into the health verdict so slow/unreadable
        // regions can't sit behind a green percentage.
        surfaceByDisk[dr.number] = summariseSurface(d, dr);
        keepSurface();
        if (cardRefreshers[dr.number]) cardRefreshers[dr.number]();
        signalJob();
        box.appendChild(el('p', 'muted test-note', 'Health re-evaluated using this scan — see the Health ring above.'));
      } else renderSpeed(box, d);
    }).catch((e) => {
      delete progressNodes[key];
      box.innerHTML = '';
      box.appendChild(el('p', 'test-err', 'Test failed: ' + ((e && e.message) || String(e))));
    }).finally(() => {
      window.TMActivity && window.TMActivity.end(key);
      other.forEach((b) => (b.disabled = false));
    });
  }

  function renderSurface(box, d) {
    const errs = num(d.readErrors);
    const slow = arr(d.slowRegions).length;
    const cls = errs > 0 ? 'bad' : slow > 0 ? 'warn' : 'good';
    const head = el('div', 'test-result test-result--' + cls);
    head.appendChild(el('strong', null, errs > 0 ? `${errs} unreadable region(s) found` : slow > 0 ? 'Readable, but some slow regions' : 'No read errors — surface looks healthy'));
    head.appendChild(el('span', 'muted', `  ${num(d.regionsTested)} regions sampled across the whole disk · avg ${num(d.avgMsPerBlock)} ms/block · slowest ${num(d.maxMsPerBlock)} ms`));
    box.appendChild(head);
    if (arr(d.badRegionsGB).length) {
      box.appendChild(el('p', 'test-detail', 'Unreadable near: ' + arr(d.badRegionsGB).map((g) => g + ' GB').join(', ')));
    }
    if (slow) {
      box.appendChild(el('p', 'test-detail', 'Slow spots: ' + arr(d.slowRegions).slice(0, 12).map((s) => `${s.atGB} GB (${s.ms} ms)`).join(', ')));
    }
    box.appendChild(el('p', 'muted test-note', 'Sampled surface read test (reads 1 MB blocks spread edge-to-edge). For a full sector-by-sector pass use chkdsk /r. The File-system check on the Issue Scanner tab checks the file system, not the drive’s surface.'));
  }

  function renderSpeed(box, d) {
    const row = el('div', 'test-speed');
    if (d.readMBps != null) row.appendChild(metric('Sequential read', d.readMBps + ' MB/s', d.readMBps >= 200 ? 'good' : d.readMBps >= 80 ? 'warn' : 'bad'));
    else if (d.readError) row.appendChild(metric('Read', 'error', 'bad'));
    if (d.writeMBps != null) row.appendChild(metric('Sequential write' + (d.writeDrive ? ' (' + d.writeDrive + ')' : ''), d.writeMBps + ' MB/s', d.writeMBps >= 150 ? 'good' : d.writeMBps >= 60 ? 'warn' : 'bad'));
    box.appendChild(row);
    if (d.writeNote) box.appendChild(el('p', 'muted test-note', d.writeNote));
    if (d.writeError) box.appendChild(el('p', 'muted test-note', 'Write test skipped: ' + d.writeError));
    box.appendChild(el('p', 'muted test-note', 'Read is measured straight off the disk; write uses a temporary file flushed to the hardware, then deleted.'));
  }

  // ---- Counterfeit / fake-capacity test (write-verify fill test) ----
  function startCapacityUI(dr, btn, box) {
    box.innerHTML = '';
    box.hidden = false;
    const vols = arr(dr.volumes).filter((v) => v && v.drive && /^[A-Za-z]:/.test(v.drive));
    if (!vols.length) {
      box.appendChild(el('p', 'test-err', 'This drive has no formatted volume with a drive letter. Format it first (Storage → Backup & Clone → Disk Map → Format), then test.'));
      return;
    }
    const warn = el('div', 'cap-warn');
    warn.appendChild(el('strong', null, 'Counterfeit-capacity test'));
    warn.appendChild(el('p', 'muted', 'Writes uniquely-stamped data across the free space and reads it all back. If the drive is genuine, files already on it are not touched. If it is counterfeit, this test can overwrite them. Copy anything needed off the drive first. Best run on an empty or freshly-formatted drive. For certainty, test an amount larger than this PC’s RAM.'));
    box.appendChild(warn);

    const opts = el('div', 'cap-opts');
    let volSel = null;
    if (vols.length > 1) {
      volSel = el('select', 'select');
      for (const v of vols) {
        const o = el('option', null, v.drive + ' ' + (v.label || '') + ' (' + (v.freeGB != null ? v.freeGB + ' GB free' : '') + ')');
        o.value = v.drive.substring(0, 1);
        volSel.appendChild(o);
      }
      const l = el('label', 'field'); l.appendChild(el('span', null, 'Volume'));
      const r = el('div', 'field__row'); r.appendChild(volSel); l.appendChild(r); opts.appendChild(l);
    }
    const amtSel = el('select', 'select');
    [['Full free space (most thorough)', 0], ['Quick — up to 32 GB', 32], ['Up to 64 GB', 64], ['Up to 128 GB', 128]].forEach(([lab, val]) => {
      const o = el('option', null, lab); o.value = String(val); amtSel.appendChild(o);
    });
    const al = el('label', 'field'); al.appendChild(el('span', null, 'Amount to test'));
    const ar = el('div', 'field__row'); ar.appendChild(amtSel); al.appendChild(ar); opts.appendChild(al);
    box.appendChild(opts);

    const chosenVol = () => {
      const letter = volSel ? volSel.value : vols[0].drive.substring(0, 1);
      return vols.find((v) => v.drive.substring(0, 1).toUpperCase() === String(letter).toUpperCase()) || vols[0];
    };
    // Filling a big drive can take longer than the six hours the test is
    // allowed, so large volumes start on the quick option.
    const pickDefaultAmount = () => { amtSel.value = num(chosenVol().sizeGB) > 256 ? '32' : '0'; };
    pickDefaultAmount();
    if (volSel) volSel.addEventListener('change', pickDefaultAmount);

    const actions = el('div', 'cap-actions');
    const start = el('button', 'btn btn--primary btn--sm', 'Start capacity test');
    start.type = 'button';
    start.addEventListener('click', async () => {
      const v = chosenVol();
      const letter = v.drive.substring(0, 1).toUpperCase();
      const maxGB = parseInt(amtSel.value, 10) || 0;
      // Anything already on the drive is at risk if it turns out to be a fake.
      const usedGB = num(v.sizeGB) - num(v.freeGB);
      if (usedGB > 0.1) {
        start.disabled = true;
        let go = false;
        try {
          go = await window.tmConfirm('Run the capacity test on ' + letter + ':' + (v.label ? ' (' + v.label + ')' : '') + ', ' + num(v.sizeGB) + ' GB?\n\nThis drive has about ' + (Math.round(usedGB * 10) / 10) + ' GB of files on it. If the drive is counterfeit, the test can overwrite them and they cannot be recovered. Copy anything needed off the drive first.');
        } finally { start.disabled = false; }
        if (!go) return;
      }
      runCapacity(dr, letter, maxGB, btn, box);
    });
    actions.appendChild(start);
    box.appendChild(actions);
  }

  function runCapacity(dr, letter, maxGB, btn, box) {
    const path = letter.toUpperCase() + ':\\';
    box.innerHTML = '';
    const prog = el('div', 'test-prog');
    prog.appendChild(el('div', 'spinner spinner--sm', ''));
    const txt = el('span', 'test-prog__txt', 'Starting capacity test…');
    prog.appendChild(txt);
    box.appendChild(prog);
    const cancel = el('button', 'btn btn--ghost btn--sm btn--danger', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { cancel.disabled = true; cancel.textContent = 'Cancelling…'; window.drives.capacityCancel(); });
    box.appendChild(cancel);
    progressNodes['capacity:' + path] = txt;

    const sib = btn.parentNode.querySelectorAll('button');
    sib.forEach((b) => (b.disabled = true));
    window.TMActivity && window.TMActivity.start('capacity:' + path, 'Capacity test (' + letter.toUpperCase() + ':)');

    window.drives.capacityTest({ path, maxGB }).then((res) => {
      delete progressNodes['capacity:' + path];
      box.innerHTML = '';
      // Main's own refusals and its time-limit message are already whole sentences.
      if (res && res.ok !== true && res.error && (res.timedOut || res.refused)) { box.appendChild(el('p', 'test-err', res.error)); return; }
      if (!res || res.ok !== true) { box.appendChild(el('p', 'test-err', 'Test failed: ' + ((res && res.error) || 'unknown'))); return; }
      renderCapacity(box, res.data || {});
    }).catch((e) => {
      delete progressNodes['capacity:' + path];
      box.innerHTML = '';
      box.appendChild(el('p', 'test-err', 'Test failed: ' + ((e && e.message) || String(e))));
    }).finally(() => {
      window.TMActivity && window.TMActivity.end('capacity:' + path);
      sib.forEach((b) => (b.disabled = false));
    });
  }

  function renderCapacity(box, d) {
    if (d.error) {
      const map = {
        'is-system': 'The Windows / system drive can’t be fill-tested.',
        'no-free-space': 'No free space to test — free some space or reformat first.',
        'too-small': 'Not enough free space to run a meaningful test.',
        'not-found': 'That drive was not found.',
        'bad-path': 'Invalid drive.',
        'no-path': 'No drive chosen.',
      };
      box.appendChild(el('p', 'test-err', map[d.error] || ('Test error: ' + d.error)));
      return;
    }
    if (d.cancelled && d.timeLimit) { box.appendChild(el('p', 'test-err', 'The test was stopped because it was about to pass its 6-hour limit, so there is no result. The test files were removed. Run it again with a smaller amount, such as “Quick — up to 32 GB”.')); return; }
    if (d.cancelled) { box.appendChild(el('p', 'muted test-note', 'Test cancelled. Temporary test files were cleaned up.')); return; }
    const cls = d.fake ? 'bad' : 'good';
    const head = el('div', 'test-result test-result--' + cls);
    if (d.fake) {
      head.appendChild(el('strong', null, 'Fake / mis-reporting drive'));
      head.appendChild(el('span', 'muted', '  Reports ' + fmtBytes(d.claimedSizeBytes) + ', but only about ' + fmtBytes(d.realCapacityBytes) + ' is real.'));
    } else {
      // A quick/partial run only proves the part that was written — a drive that
      // lies only beyond that point would still pass. Don't let the headline read
      // as a full clean pass when only part of the drive was tested.
      const full = d.writtenBytes >= d.targetBytes;
      head.appendChild(el('strong', null, full ? 'No fakery detected' : 'No fakery detected in the ' + fmtBytes(d.verifiedBytes) + ' tested'));
      head.appendChild(el('span', 'muted', '  Verified ' + fmtBytes(d.verifiedBytes) + ' written and read back correctly' + (full ? ' across the whole free space.' : ' (partial test — see note below).')));
    }
    box.appendChild(head);

    const row = el('div', 'test-speed');
    row.appendChild(metric('Reported size', d.claimedSizeBytes != null ? fmtBytes(d.claimedSizeBytes) : 'Unknown'));
    row.appendChild(metric('Real capacity', fmtBytes(d.realCapacityBytes), d.fake ? 'bad' : 'good'));
    row.appendChild(metric('Written', fmtBytes(d.writtenBytes)));
    row.appendChild(metric('Verified', fmtBytes(d.verifiedBytes)));
    box.appendChild(row);

    if (d.fake) {
      let why = 'Data read back did not match what was written.';
      if (d.firstBadOffset >= 0) why = 'Verification first failed at ' + fmtBytes(d.firstBadOffset) + ' — beyond this point the drive wrapped around or returned blank data, so that space does not physically exist.';
      else if (d.writeError) why = 'The drive refused further writes well short of its claimed size (' + d.writeError + ').';
      box.appendChild(el('p', 'test-detail', why));
      box.appendChild(el('p', 'muted test-note', 'Recommendation: this drive cannot safely hold its advertised capacity. Reformat it down to the real size, or return/replace it.'));
    } else if (d.writtenBytes < d.targetBytes) {
      box.appendChild(el('p', 'muted test-note', 'Only part of the drive was tested. For full certainty, run again with “Full free space”.'));
    }
    box.appendChild(el('p', 'muted test-note', 'For a reliable verdict the amount tested should exceed this PC’s RAM, so reads come from the device and not the cache.'));
  }

  function driveCard(dr) {
    const m = attrMap(dr);
    const card = el('section', 'drive-card');
    const perf = performancePct(dr, m);
    // Performance % is derived from SMART reliability attributes. When the drive
    // reports no trustworthy SMART (e.g. a USB-bridged disk showing placeholders),
    // the number is a fabricated 100% — we must not present it as a real reading.
    // A surface scan measures responsiveness directly, so it re-qualifies perf below.
    const perfKnown = smartIsKnown(dr);

    // Header
    const head = el('div', 'drive-head');
    const title = el('div', 'drive-title');
    title.appendChild(el('h3', null, dr.model || 'Drive ' + dr.number));
    const sub = el('div', 'drive-sub');
    sub.textContent = [dr.mediaType, dr.interface || dr.busType, dr.sizeGB ? dr.sizeGB + ' GB' : '', 'Disk ' + dr.number]
      .filter(Boolean).join('  ·  ');
    title.appendChild(sub);
    head.appendChild(title);

    const ring = el('div', 'drive-health');
    const ringInner = el('div', 'drive-health__inner');
    const pctEl = el('span', 'drive-health__pct', '');
    const labelEl = el('small', null, 'Health');
    ringInner.append(pctEl, labelEl);
    ring.appendChild(ringInner);
    head.appendChild(ring);
    card.appendChild(head);

    // Metric strip (HD Sentinel-style)
    const strip = el('div', 'metric-strip');
    const healthMetric = metric('Health', '', 'warn');
    const healthMetricVal = healthMetric.querySelector('.metric__val');
    strip.appendChild(healthMetric);
    const perfMetric = metric('Performance', perfKnown ? perf + '%' : 'Unknown', perfKnown ? healthClass(perf) : 'warn');
    const perfMetricVal = perfMetric.querySelector('.metric__val');
    strip.appendChild(perfMetric);
    const poh = fmtHours(dr.powerOnHours);
    if (poh) strip.appendChild(metric('Power-on time', poh));
    const rem = remainingLife(dr, m);
    if (rem) strip.appendChild(metric('Est. remaining life', rem.text));
    const tbw = lifetimeWrites(dr, m);
    if (tbw) strip.appendChild(metric('Lifetime writes', tbw));
    if (dr.powerCycles != null) strip.appendChild(metric('Power cycles', String(num(dr.powerCycles))));
    card.appendChild(strip);

    // Combined health verdict (SMART + any surface scan), re-evaluated on demand.
    const verdict = el('div', 'drive-verdict');
    card.appendChild(verdict);
    function applyAssess() {
      const a = assess(dr, m);
      ring.className = 'drive-health drive-health--' + a.cls;
      ring.style.setProperty('--pct', a.pct == null ? 0 : a.pct);
      pctEl.textContent = a.pct == null ? '?' : (a.pct + '%');
      labelEl.textContent = a.pct == null ? 'Unknown' : 'Health';
      healthMetric.className = 'metric metric--' + a.cls;
      healthMetricVal.textContent = a.pct == null ? 'Unknown' : (a.pct + '%');
      // Slow regions also drag performance down, so it can't read 100% next to a failing drive.
      // A surface scan is a direct measurement, so it gives a real performance figure even
      // when SMART is unreadable; without SMART and without a scan we have nothing, so 'Unknown'.
      const surf = surfaceFor(dr);
      if (!perfKnown && !surf) {
        perfMetric.className = 'metric metric--warn';
        perfMetricVal.textContent = 'Unknown';
      } else {
        let pf = perf;
        if (surf) {
          if (surf.maxMs >= 1200 || surf.slow >= 10) pf = Math.min(pf, 40);
          else if (surf.maxMs >= 600 || surf.slow >= 3) pf = Math.min(pf, 65);
          else if (surf.slow >= 1) pf = Math.min(pf, 85);
        }
        pf = Math.max(1, Math.round(pf));
        perfMetric.className = 'metric metric--' + healthClass(pf);
        perfMetricVal.textContent = pf + '%';
      }
      verdict.className = 'drive-verdict drive-verdict--' + a.cls;
      verdict.innerHTML = '';
      const line = el('div', 'drive-verdict__line');
      line.append(el('strong', null, a.label), el('span', 'muted', '  ·  based on ' + a.basis));
      verdict.appendChild(line);
      for (const r of a.reasons) verdict.appendChild(el('p', 'drive-verdict__reason', r));
    }
    cardRefreshers[dr.number] = applyAssess;
    applyAssess();

    if (rem && rem.note) {
      const n = el('p', 'muted drive-estnote', '“Est. remaining life” is an ' + rem.note + '.');
      card.appendChild(n);
    }

    // Gauges
    const gauges = el('div', 'drive-gauges');
    const temp = num(dr.temperatureC);
    if (temp > 0) gauges.appendChild(bar('Temperature', temp, 70, tempClass(temp), temp + ' °C'));
    if (dr.wearPct != null) gauges.appendChild(bar('Life used (SSD wear)', num(dr.wearPct), 100, num(dr.wearPct) >= 80 ? 'bad' : num(dr.wearPct) >= 50 ? 'warn' : 'good', num(dr.wearPct) + '%'));
    if (gauges.children.length) card.appendChild(gauges);

    // Specs
    const specs = el('div', 'kv drive-specs');
    const add = (k, v) => { if (v == null || v === '') return; specs.append(el('div', 'kv__k', k), el('div', 'kv__v', String(v))); };
    add('Serial', dr.serial);
    add('Firmware', dr.firmware);
    add('Interface', dr.interface || dr.busType);
    add('Bus type', dr.busType); // RAID/SCSI on NVMe media = behind Intel VMD/RST
    add('Media', dr.mediaType);
    if (num(dr.spindleSpeed) > 0) add('Spindle', dr.spindleSpeed + ' RPM');
    add('Health read from', dr.nvme ? 'NVMe health log' : (arr(dr.smartAttributes).length ? 'SMART attributes (ATA)' : 'Windows reliability counters'));
    add('Reported status', dr.health);
    card.appendChild(specs);

    // Tests (surface + capacity). The read/write SPEED test now lives once, in
    // the Storage hub's Disk Tools > Speed sub-tab (it was duplicated here).
    const testWrap = el('div', 'drive-tests');
    const btnRow = el('div', 'drive-tests__btns');
    const resBox = el('div', 'drive-tests__box');
    resBox.hidden = true;
    const bSurface = el('button', 'btn btn--ghost btn--sm', 'Surface read test');
    const bCap = el('button', 'btn btn--ghost btn--sm', 'Capacity test');
    bSurface.type = 'button'; bCap.type = 'button';
    bSurface.addEventListener('click', () => runTest(dr, 'surface', bSurface, resBox));
    bCap.addEventListener('click', () => startCapacityUI(dr, bCap, resBox));
    btnRow.append(bSurface, bCap);
    // Send just THIS drive to a Syncro ticket — so a tech can send a customer's
    // drive without also sending the drives in their own machine.
    if (window.tmSyncroPost) {
      const bSyncro = el('button', 'btn btn--ghost btn--sm', 'Send to Syncro');
      bSyncro.type = 'button';
      bSyncro.addEventListener('click', () => postWhenReady(bSyncro, 'TM Toolset — Drive Health: ' + (dr.model || ('Disk ' + dr.number)), () => buildOneDriveSyncroHtml(dr)));
      btnRow.append(bSyncro);
    }
    testWrap.append(btnRow, resBox);
    card.appendChild(testWrap);

    // SMART / NVMe detail
    const nt = nvmeTable(dr);
    const st = smartTable(dr);
    if (nt) {
      card.appendChild(el('h4', 'info-sub', 'NVMe health log'));
      card.appendChild(nt);
    } else if (st) {
      card.appendChild(el('h4', 'info-sub', 'SMART attributes'));
      card.appendChild(st);
    } else {
      const note = el('p', 'muted');
      note.style.fontSize = '12px';
      note.textContent = (dr.smartSource === 'reliability-counter' || dr.smartSource === 'none')
        ? 'Full SMART could not be read directly — run as administrator (and note USB-bridged drives often block SMART). Health is from the Windows reliability counters and the drive’s reported status only.'
        : 'No detailed SMART attributes were returned for this drive.';
      card.appendChild(note);
    }
    // Data-source line, so it is clear where the numbers came from.
    const src = el('p', 'muted drive-source', 'SMART source: ' + (SOURCE_LABEL[dr.smartSource] || dr.smartSource || 'unknown'));
    card.appendChild(src);
    // Diagnostic: when a USB-bridged drive couldn't be read, show exactly what the
    // vendor-bridge probe did (and whether we're elevated), so a failure is legible.
    if (dr.bridgeDiag) {
      card.appendChild(el('p', 'muted drive-source', 'USB-bridge probe: ' + dr.bridgeDiag + (dr.isAdmin === false ? '  ·  NOT running as administrator — the bridge read needs admin' : '  ·  admin OK')));
    }

    // Volumes
    const vols = arr(dr.volumes);
    if (vols.length) {
      card.appendChild(el('h4', 'info-sub', 'Volumes'));
      for (const v of vols) {
        const pct = v.sizeGB ? (1 - v.freeGB / v.sizeGB) * 100 : 0;
        card.appendChild(bar(`${v.drive} ${v.label || ''}`.trim(), pct, 100, pct >= 90 ? 'bad' : pct >= 85 ? 'warn' : 'good', `${v.freeGB} GB free of ${v.sizeGB} GB`));
      }
    }

    // TRIM, defragmentation and the weekly optimisation task (drives-opt.js).
    if (window.TMDriveOpt) card.appendChild(window.TMDriveOpt.section(dr));

    return card;
  }

  // One drive's HTML block for a Syncro ticket. Uses the SAME combined verdict as
  // the on-screen card (assess folds in any surface-scan result), so a drive the
  // app shows as "Failing" can never be posted to the ticket as healthy.
  function driveSyncroRow(dr) {
    const e = window.tmEsc || ((s) => s);
    const m = attrMap(dr);
    const a = assess(dr, m);
    const perf = performancePct(dr, m);
    const healthStr = a.pct == null ? (e(a.label) + ' — ' + e(a.basis)) : (a.pct + '% · ' + e(a.label));
    let html = '<p><strong>' + e(dr.model || ('Disk ' + dr.number)) + '</strong> — ' +
      [dr.mediaType, dr.interface || dr.busType, dr.sizeGB ? dr.sizeGB + ' GB' : ''].filter(Boolean).map(e).join(' · ') + '<br>' +
      'Health <strong>' + healthStr + '</strong>' +
      (a.pct == null ? '' : ' · Performance ' + perf + '%') +
      (dr.temperatureC != null ? ' · ' + e(dr.temperatureC) + ' °C' : '') +
      (dr.powerOnHours != null ? ' · ' + e(dr.powerOnHours) + ' h on' : '') +
      (dr.wearPct != null && smartIsKnown(dr) ? ' · wear ' + e(dr.wearPct) + '%' : '') +
      '<br><em>Based on:</em> ' + e(a.basis) + ' · <em>SMART source:</em> ' + e(dr.smartSource || 'n/a') +
      (window.TMDriveOpt && window.TMDriveOpt.syncroLine(dr) ? '<br>' + e(window.TMDriveOpt.syncroLine(dr)) : '') +
      '<br>' + driveIdLine(dr) + '</p>';
    // Carry the specific surface-scan / health reasons into the note too.
    if (a.reasons && a.reasons.length) html += '<ul>' + a.reasons.map((r) => '<li>' + e(r) + '</li>').join('') + '</ul>';
    return html;
  }
  // Serial and firmware for warranty claims. A USB adapter that hides the real
  // serial (all zeros) is said plainly rather than posted as if it were real.
  function driveIdLine(dr) {
    const e = window.tmEsc || ((s) => s);
    const serial = (dr.serial || '').trim();
    const fw = (dr.firmware || '').trim();
    const sPart = serialIsPlaceholder(serial)
      ? 'Serial <strong>not readable</strong>' + (looksBridged(dr) ? ' (hidden by the USB adapter; connect the drive directly to read it)' : '')
      : 'Serial <strong>' + e(serial) + '</strong>';
    return sPart + (fw && !/^0+$/.test(fw) ? ' · Firmware ' + e(fw) : '');
  }
  // Wait for the optimisation status so it's in the note. The button is busy meanwhile (so a second
  // click can't post twice), and the ticket is checked again before posting.
  async function postWhenReady(btn, subject, buildHtml) {
    if (btn.getAttribute('aria-busy') === 'true') return;
    const before = window.activeTicket && window.activeTicket.get && window.activeTicket.get();
    const label = btn.textContent; btn.setAttribute('aria-busy', 'true'); btn.disabled = true; btn.textContent = 'Sending…';
    try { if (window.TMDriveOpt) await window.TMDriveOpt.ready(); }
    finally { btn.removeAttribute('aria-busy'); btn.disabled = false; btn.textContent = label; }
    const after = window.activeTicket && window.activeTicket.get && window.activeTicket.get();
    if (before && after && before.id !== after.id) {
      const t = document.getElementById('toast');
      if (t) { t.textContent = 'Ticket changed while loading — click Send to Syncro again to post to the current ticket.'; t.className = 'toast toast--show toast--error'; setTimeout(() => (t.className = 'toast'), 4200); }
      return;
    }
    window.tmSyncroPost(btn, subject, buildHtml());
  }
  function syncroWrap(rowsHtml, pcText) {
    const e = window.tmEsc || ((s) => s);
    return ['<p><strong>TM Toolset — Drive Health</strong><br>' + e(new Date().toLocaleString('en-GB')) + '</p>', rowsHtml, pcText ? '<p>' + e(pcText) + '</p>' : '',
      '<p><em>Generated by TM Toolset · Technical Merritt Computer Services</em></p>'].join('\n');
  }
  // All drives (the tab-level "Send to Syncro" button).
  function buildSyncroHtml() {
    if (!lastDrives.length) return '';
    const pc = window.TMDriveOpt ? (window.TMDriveOpt.hasInfo() ? window.TMDriveOpt.pcLine() : 'Drive optimisation status not read yet.') : '';
    return syncroWrap(lastDrives.map(driveSyncroRow).join('\n'), pc);
  }
  // A single drive (the per-card button) — so one drive can go to a ticket
  // without sending every drive in the technician's own machine.
  function buildOneDriveSyncroHtml(dr) {
    return syncroWrap(driveSyncroRow(dr), window.TMDriveOpt ? window.TMDriveOpt.pcLine(dr) : '');
  }

  function render(ds) {
    lastDrives = ds;
    els.status.hidden = true;
    els.error.hidden = true;
    els.list.hidden = false;
    els.list.innerHTML = '';
    if (!ds.length) {
      els.list.appendChild(el('p', 'muted', 'No drives detected.'));
      return;
    }
    const note = el('p', 'muted drives-note');
    note.textContent = 'SMART is read directly from each drive (ATA pass-through / NVMe health log), the same way smartctl does — run as administrator for this. Health and Performance are TM Toolset’s own weightings of those live values; another tool may weight them differently, but the raw numbers on each card are the drive’s own.';
    els.list.appendChild(note);
    for (const dr of ds) els.list.appendChild(driveCard(dr));
    // Refresh re-reads the optimisation status too (TRIM, weekly task, last optimised).
    if (window.TMDriveOpt) window.TMDriveOpt.refresh();
  }

  // A drive that is not part of the customer's PC: the USB stick TM Toolset
  // runs from (main marks it appStick), or any USB or SD/MMC drive plugged in.
  // These are never scored as the customer's storage.
  function isExternal(dr) {
    if (!dr) return false;
    if (dr.appStick === true) return true;
    // The disk Windows runs from is the customer's own, whatever its bus (eMMC
    // laptops report SD or MMC).
    if (dr.systemDisk === true) return false;
    const bus = String(dr.busType || '').toLowerCase();
    return bus === 'usb' || bus === 'sd' || bus === 'mmc';
  }

  // The one drive-health verdict, shared by Drive Health, the customer report,
  // the Overview, the Health Passport and the guided job: SMART plus any surface
  // read test of this drive (from this session or kept on the job). pct is null
  // when nothing trustworthy could be read, so callers show "unknown" instead
  // of a made-up percentage.
  window.tmDriveAssess = (dr) => {
    const a = assess(dr, attrMap(dr));
    return { pct: a.pct, label: a.label, cls: a.cls, basis: a.basis, surfaceTested: !!surfaceFor(dr), external: isExternal(dr), appStick: !!(dr && dr.appStick) };
  };
  window.tmDriveHealth = (dr) => window.tmDriveAssess(dr).pct;
  // The worst of the customer's drives as Drive Health last read them, for the
  // Information tab. null until Drive Health has loaded the drives.
  window.tmDriveWorst = () => {
    const ds = lastDrives.filter((d) => !isExternal(d));
    if (!ds.length) return null;
    let worst = null, unknown = 0;
    for (const d of ds) {
      const a = window.tmDriveAssess(d);
      if (a.pct == null) { unknown++; continue; }
      if (!worst || a.pct < worst.pct) worst = { pct: a.pct, label: a.label, basis: a.basis, model: d.model || ('Disk ' + d.number) };
    }
    return worst ? Object.assign(worst, { unknown }) : { pct: null, label: 'Unknown', basis: '', model: '', unknown };
  };
  window.tmDriveExternal = isExternal;
  // The drive with C: on it (where the customer's files are), once the drives
  // have been read: { pct } with pct null when its health cannot be read, or
  // null when the drives have not been read. Used by the file backup.
  window.tmSystemDriveHealth = () => {
    const dr = lastDrives.find((d) => arr(d && d.volumes).some((v) => v && /^C:/i.test(String(v.drive || ''))));
    return dr ? { pct: window.tmDriveHealth(dr) } : null;
  };

  window.addEventListener('DOMContentLoaded', () => {
    els.status = $('#drivesStatus');
    els.error = $('#drivesError');
    els.errorDetail = $('#drivesErrorDetail');
    els.list = $('#drivesList');
    els.refresh = $('#drivesRefresh');
    els.syncro = $('#drivesSyncro');
    if (!els.list) return;
    els.refresh && els.refresh.addEventListener('click', load);
    els.syncro && els.syncro.addEventListener('click', () => {
      const post = () => postWhenReady(els.syncro, 'TM Toolset — Drive Health', buildSyncroHtml);
      if (!loaded) {
        // First click auto-loads, then posts. load() is async and the top bar is
        // reachable meanwhile, so re-check the ticket didn't change during the load
        // before posting — otherwise the report could land on the wrong ticket.
        const before = window.activeTicket && window.activeTicket.get();
        load().then(() => {
          const after = window.activeTicket && window.activeTicket.get();
          if (before && after && before.id !== after.id) {
            const t = document.getElementById('toast');
            if (t) { t.textContent = 'Ticket changed while loading — click Send to Syncro again to post to the current ticket.'; t.className = 'toast toast--show toast--error'; setTimeout(() => (t.className = 'toast'), 4200); }
            return;
          }
          post();
        });
      } else post();
    });
    if (window.drives && window.drives.onTestProgress) {
      window.drives.onTestProgress((p) => {
        const key = p.kind === 'capacity' ? ('capacity:' + (p.path || '')) : (p.disk + ':' + p.kind);
        const node = progressNodes[key];
        if (node) node.textContent = p.msg;
        window.TMActivity && window.TMActivity.update(key, p.msg);
      });
    }
    // Surface read tests kept on the guided job arrive once the job has loaded.
    window.addEventListener('tm-job-ready', () => { for (const k of Object.keys(cardRefreshers)) cardRefreshers[k](); });
    // Loaded lazily when the Storage hub shows the Drive Health sub-tab.
    window.addEventListener('tm-storage-show', (e) => { if (e.detail === 'health' && !loaded) load(); });
  });
})();
