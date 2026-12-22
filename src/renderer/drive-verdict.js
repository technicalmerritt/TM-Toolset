'use strict';

// Drive health verdict: the ONE place the health percentage and its bands are
// worked out, so Drive Health (drives-ui.js) and Boot repair (bootrepair-ui.js)
// can never disagree about the same drive. Pure functions only: no DOM, no IPC.
//
// Loaded by a <script> tag before drives-ui.js and bootrepair-ui.js, as
// window.TMDriveVerdict. Main's boot repair rules require the same file for
// worse() (src/main/bootrepair/rules.js).
//
// A serial number is only ever looked at to tell an all-zero placeholder from a
// real one (serialIsPlaceholder). It is never returned, kept or shown here.
(function (root) {
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v, d = 0) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }

  function attrMap(dr) {
    const m = {};
    for (const a of arr(dr.smartAttributes)) if (a && a.id != null) m[a.id] = a;
    return m;
  }
  function rawOf(m, id) { return m[id] ? num(m[id].raw) : 0; }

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

  // ---- SSD wear: how much of the rated life is used ----
  // Windows' own wear counter is often missing or a plain 0 for a SATA SSD, so the
  // drive's own "life left" reading is used too. The same attribute number means
  // different things on different makes (231 is life left on a Kingston and a
  // temperature on others), so ONLY the models listed here are read. The list
  // follows smartmontools' drive database (drivedb.h) and published readings.
  // The normalised value (100 when new) is the life left; the raw number is not.
  // check(value, raw) returns false when a drive's own two figures disagree.
  const LIFE_LEFT = [
    { id: 202, model: /^(crucial[_ ]?)?ct\d+(mx[1-5]00|m5[05]0|bx[35]00)ssd/i, check: (v, raw) => v === Math.max(0, 100 - raw) },
    { id: 202, model: /^(micron[_ ])?(m5[05]0|m510|m600|1100|1300)[_ -](mtfd|eefd|sata)/i, check: (v, raw) => v === Math.max(0, 100 - raw) },
    { id: 177, model: /^samsung ssd (750|8[3-7]0)\b/i },
    { id: 177, model: /^(samsung )?mz[7nmy][a-z0-9]{2}\d{3}/i },
    { id: 231, model: /^kingston\s+(suv[45]00|sa400|skc[46]00|skc310|shss3)/i },
    { id: 231, model: /^(sk ?hynix (sc[34]\d\d|sh920)|hfs\d{3}g3|shgs31-)/i },
    { id: 233, model: /^intel ssd(sc2[bck]|mcea|sckj|sc2b|sckk)[wf]/i },
  ];
  // { used, from } : used is 0 to 100+ (% of rated life), from is 'drive' or
  // 'windows'. null when it is a hard disk or nothing reports wear.
  // sure is false for a bare 0 from Windows on a SATA or USB SSD: many report 0
  // when they give Windows no figure at all, so it is not proof of a fresh drive.
  function ssdWear(dr) {
    const d = dr || {};
    if (d.nvme) return { used: Math.max(0, num(d.nvme.percentageUsed)), from: 'drive', sure: true };
    if (/hdd/i.test(d.mediaType || '') || num(d.spindleSpeed) > 1 && num(d.spindleSpeed) < 100000) return null;
    const win = typeof d.wearPct === 'number' && d.wearPct >= 0 && d.wearPct <= 255 ? d.wearPct : null;
    let own = null;
    const model = String(d.model || '').trim(), m = attrMap(d);
    for (const r of LIFE_LEFT) {
      if (!r.model.test(model)) continue;
      const a = m[r.id];
      if (!a || !Number.isInteger(a.value) || a.value < 0 || a.value > 100) break;
      if (r.check ? !r.check(a.value, num(a.raw, -1)) : a.value < 1) break;
      own = 100 - a.value;
      break;
    }
    if (own != null) return { used: Math.max(own, num(win)), from: own >= num(win) ? 'drive' : 'windows', sure: true };
    if (win == null) return null;
    return { used: win, from: 'windows', sure: win > 0 || /nvme/i.test(d.busType || '') };
  }

  // NVMe "critical warning" flags, set by the drive itself (health log, byte 0).
  const CW_SPARE = 0x01, CW_TEMP = 0x02, CW_RELIABILITY = 0x04, CW_READONLY = 0x08, CW_BACKUP = 0x10, CW_PMR = 0x20;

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
      // Spare that is well down but still above the drive's own limit: blocks have
      // worn out and been replaced, so never Healthy. Not Failing on this alone: the
      // drive judges spare against its limit, and has not raised its warning.
      else if (num(nv.availableSpare) < 85) h = Math.min(h, Math.max(55, num(nv.availableSpare)));
      if (num(nv.mediaErrors) > 0) h -= Math.min(45, 10 + num(nv.mediaErrors));
      // The drive's own critical warning. Too hot or too cold (0x02) is not a worn-out
      // drive, so on its own it is Caution; every other warning is Failing.
      const cw = num(nv.criticalWarning);
      if ((cw & ~CW_TEMP) !== 0) h = Math.min(h, 25);
      else if (cw !== 0) h = Math.min(h, 84);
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
    const wear = ssdWear(dr);
    if (wear) h -= wear.used;
    if (hs && hs !== 'healthy') h = Math.min(h, 40);
    return Math.max(1, Math.min(100, Math.round(h)));
  }

  // Why the SMART figure is what it is, in plain words, worst first. Every sum in
  // healthPct that takes points off has a line here, so a low figure is never shown
  // without its reason. fault is true when the drive reports a fault, not just wear:
  // how long it will last cannot then be worked out from wear.
  function smartReasons(dr) {
    const d = dr || {};
    const out = [];
    let fault = false;
    const bad = (t) => { fault = true; out.push(t); };
    const many = (n, one, more) => n.toLocaleString('en-GB') + ' ' + (n === 1 ? one : more);
    const nv = d.nvme;
    if (nv) {
      const cw = num(nv.criticalWarning), spare = num(nv.availableSpare), thr = num(nv.spareThreshold), used = num(nv.percentageUsed), errs = num(nv.mediaErrors);
      if (cw & CW_RELIABILITY) bad('The drive’s own warning: it is no longer reliable, because of serious media errors or an internal fault. Copy the data off and replace the drive.');
      if (cw & CW_READONLY) bad('The drive’s own warning: it has locked itself to read-only. Copy the data off and replace the drive.');
      if ((cw & CW_SPARE) || spare <= 0 || (thr > 0 && spare <= thr)) bad('Spare space for replacing worn-out blocks is down to ' + spare + '%' + (thr > 0 ? ' (the drive’s own limit is ' + thr + '%)' : '') + '. Copy the data off and replace the drive.');
      else if (spare < 85) bad('Spare space for replacing worn-out blocks is down to ' + spare + '%' + (thr > 0 ? ' (the drive’s own limit is ' + thr + '%)' : '') + '. Keep a backup and check the drive again soon.');
      if (cw & CW_BACKUP) bad('The drive’s own warning: its power-loss protection has failed, so a power cut could lose data.');
      if (cw & ~(CW_SPARE | CW_TEMP | CW_RELIABILITY | CW_READONLY | CW_BACKUP)) bad('The drive has raised a critical warning (0x' + cw.toString(16) + ').');
      if (errs > 0) bad('The drive has recorded ' + many(errs, 'media error', 'media errors') + ': data it could not read back correctly.');
      if (cw & CW_TEMP) out.push('The drive’s own warning: its temperature is outside its safe range. Check the cooling, then read it again.');
      if (used >= 100) out.push('The drive has used all of its rated life. It may keep working, but plan to replace it and keep a backup.');
      else if (used > 15) out.push(used + '% of the drive’s rated life is used.');
    } else {
      const m = attrMap(d);
      const re = rawOf(m, 5), pend = rawOf(m, 197), unc = rawOf(m, 198) + rawOf(m, 187), crc = rawOf(m, 199);
      if (pend > 0) bad(many(pend, 'sector is', 'sectors are') + ' waiting to be replaced because the drive could not read ' + (pend === 1 ? 'it' : 'them') + '. Copy the data off.');
      if (unc > 0) bad('The drive has recorded ' + many(unc, 'error', 'errors') + ' it could not correct.');
      if (re > 0) bad('The drive has replaced ' + many(re, 'bad sector', 'bad sectors') + ' with spare ones.');
      let past = 0, near = 0;
      for (const a of arr(d.smartAttributes)) {
        if (!a || a.threshold == null || a.value == null || !(a.threshold > 0 && a.threshold < 254)) continue;
        if (a.value <= a.threshold && a.worst != null && a.worst <= a.threshold) past++;
        else if (a.value - a.threshold <= 12) near++;
      }
      if (past) bad(many(past, 'SMART reading has', 'SMART readings have') + ' reached the drive maker’s failure limit (marked FAIL in the table).');
      if (near) out.push(many(near, 'SMART reading is', 'SMART readings are') + ' close to the drive maker’s failure limit.');
      if (crc > 0) out.push(many(crc, 'data cable error', 'data cable errors') + ' recorded. This is usually the cable or the socket, not the drive.');
      const w = ssdWear(d), used = w ? w.used : 0;
      if (used >= 100) out.push('The drive has used all of its rated life. It may keep working, but plan to replace it and keep a backup.');
      else if (used > 15) out.push(used + '% of the drive’s rated life is used.');
    }
    const hs = String(d.health || '').trim();
    if (hs && hs.toLowerCase() !== 'healthy') out.push('Windows reports this drive’s status as “' + hs.slice(0, 40) + '”.');
    return { reasons: out, fault };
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

  // The bands: 85 and up Healthy, 55 to 84 Caution, below 55 Failing.
  function healthClass(p) { return p >= 85 ? 'good' : p >= 55 ? 'warn' : 'bad'; }
  function bandLabel(p) { return p >= 85 ? 'Healthy' : p >= 55 ? 'Caution' : 'Failing'; }

  // The same bands as fixed state codes (Boot repair's words): ok, worn,
  // failing, or unknown when there is no percentage. pct is -1 when unknown.
  function stateOf(pct) {
    if (typeof pct !== 'number' || !Number.isFinite(pct)) return { state: 'unknown', pct: -1 };
    const p = Math.max(1, Math.min(100, Math.round(pct)));
    return { state: p >= 85 ? 'ok' : p >= 55 ? 'worn' : 'failing', pct: p };
  }

  // SMART only (no surface read test): what Drive Health shows for a drive it
  // has not tested. pct is null when nothing trustworthy could be read.
  function smart(dr) {
    const d = dr || {};
    const placeholder = smartIsPlaceholder(d);
    const known = !placeholder && smartIsKnown(d);
    const pct = known ? healthPct(d, attrMap(d)) : null;
    return { pct, label: pct == null ? (placeholder ? 'Can’t read' : 'Unknown') : bandLabel(pct), known, placeholder };
  }

  // Two readings of the same drive, as { state, pct }: the worse one wins.
  // Unknown never hides a known reading; for the same state, the lower known
  // percentage is kept. Always returns a fresh, cleaned object.
  const RANK = { unknown: 0, ok: 1, worn: 2, failing: 3 };
  function cleanState(h) {
    const st = h && Object.prototype.hasOwnProperty.call(RANK, String(h.state)) ? String(h.state) : 'unknown';
    const n = Number(h && h.pct);
    const pct = Number.isInteger(n) && n >= 0 && n <= 100 ? n : -1;
    return { state: st, pct: st === 'unknown' ? -1 : pct };
  }
  function worse(a, b) {
    const x = cleanState(a), y = cleanState(b);
    if (RANK[x.state] !== RANK[y.state]) return RANK[x.state] > RANK[y.state] ? x : y;
    if (x.state === 'unknown') return x;
    if (x.pct < 0) return y;
    if (y.pct < 0) return x;
    return x.pct <= y.pct ? x : y;
  }

  const api = Object.freeze({
    arr, num, attrMap, rawOf, looksBridged, serialIsPlaceholder, smartIsPlaceholder, smartIsKnown,
    healthPct, ssdWear, smartReasons, healthClass, bandLabel, stateOf, smart, cleanState, worse,
  });
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.TMDriveVerdict = api;
})(typeof window !== 'undefined' ? window : null);
