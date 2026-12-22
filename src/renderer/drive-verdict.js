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

  // The most a drive with a pending or uncorrectable sector (or an NVMe media
  // error) can score: the top of the Caution band, so it is never "Healthy".
  const BAD_SECTOR_CAP = 84;

  // ---- SSD wear: how much of the rated life is used ----
  // Windows' own wear counter is often missing or a plain 0 for a SATA SSD, so the
  // drive's own "life left" reading is used too. The same attribute number means
  // different things on different makes: 231 is life left on one drive and a
  // temperature on another, and on a Kingston A400 only the RAW number is life left
  // (its normalised value can be the life used). So ONLY the models and firmware
  // listed here are read, each in its own way. Every row was checked against
  // published smartctl readings from drives that also report their own endurance
  // figure (FOLLOWUPS 47): do not add a row without the same check.
  // left(value, raw) gives the % of rated life left, or null when it makes no sense.
  // A plain 0 is probably a worn-out drive, so it is never Healthy. The exception is the
  // drives read by byRaw: they store 0 for "not filled in" (every one that also reports
  // its own endurance figure was nearly new), so there it says nothing.
  // atLeast: on this model the figure is right or too hopeful, never too harsh, so it
  // is a minimum.
  const pc = (n) => (Number.isInteger(n) && n >= 0 && n <= 100 ? n : null);
  const byValue = (v) => pc(v);
  const byRaw = (v, raw) => pc(raw) || null;
  // Only when both numbers agree: on some firmware one of them is the life USED.
  const byAgreed = (v, raw) => (v === raw ? pc(v) : null);
  // raw is the % used and value is what is left; value wraps round once past 100% used.
  const byBoth = (v, raw) => (raw >= 100 && raw <= 1000 ? 0 : v === 100 - raw ? pc(v) : null);
  // 230 is three 16-bit words; the high byte of the middle one is the % used.
  const byWord = (v, raw) => (raw > 0xffffff ? 100 - Math.min(100, Math.floor(raw / 0x1000000) % 256) : null);
  const LIFE_LEFT = [
    // Crucial and Micron
    { id: 202, model: /^(crucial_)?ct\d+(mx[35]00|bx300)ssd/i, left: byBoth },
    { id: 202, model: /^(micron_)?(1100|1300)_/i, left: byBoth },
    { id: 202, model: /^ct\d+bx500ssd/i, firmware: /^M6CR02/, left: byValue },
    { id: 202, model: /^ct\d+bx500ssd/i, left: byValue, atLeast: true },
    // Samsung, shop and laptop models
    { id: 177, model: /^samsung ssd (750|8[3-7]0|pm871)/i, left: byValue },
    { id: 177, model: /^(samsung )?mz[7n]l[hm3]/i, left: byValue },
    { id: 173, model: /^(samsung )?mz[7n](ln|ty|lh)/i, left: byValue },
    // Kingston
    { id: 231, model: /^kingston\s+sa400/i, firmware: /^SBF/, left: byRaw },
    { id: 231, model: /^kingston\s+sa400/i, firmware: /^03070009/, left: byBoth },
    { id: 231, model: /^kingston\s+sa400/i, left: byAgreed, atLeast: true },
    { id: 231, model: /^kingston\s+(shss37|skc400)/i, left: byRaw },
    { id: 231, model: /^kingston\s+suv[45]00/i, left: byBoth },
    { id: 231, model: /^kingston\s+(skc600|skc300|sv300|shfs37|sh103|sms200)/i, left: byValue },
    // Phison drives
    { id: 231, model: /^pny cs900/i, firmware: /^CS900/, left: byRaw },
    { id: 231, model: /^patriot burst/i, firmware: /^SBFM/, left: byRaw },
    { id: 231, model: /barracuda .*ssd za\d+cm/i, firmware: /^ST[RWQZ]/, left: byRaw },
    // SK hynix, Intel 530 and Toshiba (whose scale runs from 200 down to 100)
    { id: 177, model: /^(sk ?)?hynix sc(311|401)/i, left: byValue },
    { id: 233, model: /^intel ssdsc2b[wf]\d+a4/i, left: byValue },
    { id: 173, model: /^toshiba[ -](tr150|q300|thns[fn]j|thnsnk|ksg60)/i, firmware: /^(?!SBF)/, left: (v) => pc(v - 100) },
    // WD and SanDisk
    { id: 230, model: /^wdc\s+wd(s\d+[gt][12][bgr]0[ab]|bnce)|^sandisk (sd(ssd|[89])|ssd plus|ultra ii|x400)/i, left: byWord },
  ];
  const lifeRules = (d) => {
    const model = String(d.model || '').trim(), firmware = String(d.firmware || '').trim();
    return LIFE_LEFT.filter((r) => r.model.test(model) && (!r.firmware || r.firmware.test(firmware)));
  };
  // The life-left attribute of a listed model, read or not. It is never judged against
  // its threshold as well: on some of these its value is not the life left.
  const lifeAttr = (d, m) => { const r = lifeRules(d).find((x) => m[x.id]); return r ? r.id : null; };
  // true: an SSD. false: a hard disk. null: nothing says which. The model comes before
  // Windows' media type, which is often wrong or "Unspecified" behind an adapter.
  function isSsd(dr) {
    const d = dr || {}, m = attrMap(d);
    if (d.nvme || /nvme/i.test(d.busType || '') || lifeRules(d).length || /\bssd|ssd\d*\b/i.test(d.model || '') || /ssd/i.test(d.mediaType || '')) return true;
    if (num(d.spindleSpeed) > 1 && num(d.spindleSpeed) < 100000) return false;
    if (rawOf(m, 3) > 0) return false; // spin-up time: only a hard disk has one
    if (num(d.wearPct) > 0) return true; // nothing says it spins, and it has wear
    if (/hdd/i.test(d.mediaType || '')) return false;
    if (m[177] || m[233]) return true;
    return null;
  }
  // { used, from, sure } : used is 0 to 100+ (% of rated life), from is 'drive' or
  // 'windows'. null when it is a hard disk or nothing reports wear.
  // atLeast: the real wear may be higher.
  // sure is false for a bare 0 from Windows on a SATA or USB SSD: it can mean the
  // drive gives Windows no figure, so it is not proof of a fresh drive.
  // zero is true when the drive's own life-left reading is a plain 0 (see above).
  function ssdWear(dr) {
    const d = dr || {};
    if (d.nvme) return { used: Math.max(0, num(d.nvme.percentageUsed)), from: 'drive', sure: true };
    const kind = isSsd(d);
    if (kind === false) return null;
    const win = typeof d.wearPct === 'number' && d.wearPct >= 0 && d.wearPct <= 255 ? d.wearPct : null;
    const m = attrMap(d);
    const r = lifeRules(d).find((x) => m[x.id]);
    const a = r && m[r.id];
    const left = a && Number.isInteger(a.value) ? r.left(a.value, num(a.raw, -1)) : null;
    // These say 100% used in so many words; any other 0 is only probably that.
    const usedUp = r && (r.left === byBoth || r.left === byWord || (r.id === 202 && num(a.raw) >= 100));
    if (left === 0 && !usedUp && num(win) < 100) return { used: num(win), from: 'windows', sure: num(win) > 0, zero: true };
    if (left != null && 100 - left >= num(win)) {
      const w = { used: 100 - left, from: 'drive', sure: true };
      if (r.atLeast) { w.atLeast = true; w.sure = w.used > 0; }
      return w;
    }
    if (win == null || (kind === null && win === 0)) return null;
    const out = { used: win, from: 'windows', sure: win > 0 || left != null || /nvme/i.test(d.busType || '') };
    return out;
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
      // Any media error is lost or unreadable data: never Healthy (84 is the top of Caution).
      if (num(nv.mediaErrors) > 0) h = Math.min(h, BAD_SECTOR_CAP);
      // The drive's own critical warning. Too hot or too cold (0x02) is not a worn-out
      // drive, so on its own it is Caution; every other warning is Failing. The figures
      // are set, not measured. 0x04 (reliability degraded) uses 35, the figure Hard Disk
      // Sentinel shows for it, so the two tools agree; the rest are worse still.
      const cw = num(nv.criticalWarning);
      if ((cw & ~(CW_TEMP | 0x04)) !== 0) h = Math.min(h, 25);
      else if ((cw & 0x04) !== 0) h = Math.min(h, 35);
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
    // Wear comes off first, so a little of it can't push a drive capped at Caution
    // below into Failing. The attribute it was read from is not counted again as a
    // failed reading: worn out is not the same as faulty.
    const wear = ssdWear(dr), lifeId = lifeAttr(dr, m);
    if (wear) h -= wear.used;
    if (wear && wear.zero) h = Math.min(h, 84);
    for (const a of arr(dr.smartAttributes)) {
      if (!a || a.id === lifeId) continue;
      if (a.threshold != null && a.value != null && a.threshold > 0 && a.threshold < 254) {
        if (a.value <= a.threshold && a.worst != null && a.worst <= a.threshold) {
          h = Math.min(h, winHealthy ? 56 : 10); // Caution, not Failing, when Windows says Healthy
        } else if (a.value - a.threshold <= 12) h -= 12;
      }
    }
    // Any pending (197) or uncorrectable (198, 187) sector is a sector the drive
    // could not read: never Healthy, however few there are. The sums above still
    // lower the figure further as the count grows.
    if (pend > 0 || unc > 0) h = Math.min(h, BAD_SECTOR_CAP);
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
      const w = ssdWear(d), used = w ? w.used : 0, lifeId = lifeAttr(d, m);
      let past = 0, near = 0;
      for (const a of arr(d.smartAttributes)) {
        if (!a || a.id === lifeId || a.threshold == null || a.value == null || !(a.threshold > 0 && a.threshold < 254)) continue;
        if (a.value <= a.threshold && a.worst != null && a.worst <= a.threshold) past++;
        else if (a.value - a.threshold <= 12) near++;
      }
      if (past) bad(many(past, 'SMART reading has', 'SMART readings have') + ' reached the drive maker’s failure limit (marked FAIL in the table).');
      if (near) out.push(many(near, 'SMART reading is', 'SMART readings are') + ' close to the drive maker’s failure limit.');
      if (crc > 0) out.push(many(crc, 'data cable error', 'data cable errors') + ' recorded. This is usually the cable or the socket, not the drive.');
      if (w && w.zero) out.push('The drive’s own “life left” reading is 0, so it is probably worn out. Keep a backup, and check it with the drive maker’s own tool.');
      if (used >= 100) out.push('The drive has used all of its rated life. It may keep working, but plan to replace it and keep a backup.');
      else if (used > 15 || (used >= 5 && healthPct(d, m) < 85)) out.push((w.atLeast ? 'At least ' : '') + used + '% of the drive’s rated life is used.');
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
      const w = ssdWear(dr);
      if (w && w.sure && !serialIsPlaceholder(dr.serial)) return true;
      // Windows' own warning about a drive is never dropped for want of other readings.
      if (/^(warning|unhealthy)$/i.test(dr.health || '') && !serialIsPlaceholder(dr.serial)) return true;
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

  // The grade for the few drive facts another tab holds (the Issue Scanner):
  // Windows' own health word, estimated wear, and the SMART sector counts. It
  // runs the same sums as healthPct, so the scanner names the grade Drive Health
  // would give the same facts and never keeps a copy of the sums.
  // facts: { health, wearPct, reallocated, pending, offlineUncorrectable, reportedUncorrectable }
  function gradeFacts(facts) {
    const f = facts && typeof facts === 'object' ? facts : {};
    const attrs = [];
    const put = (id, v) => { if (num(v) > 0) attrs.push({ id, raw: num(v) }); };
    put(5, f.reallocated);
    put(197, f.pending);
    put(198, f.offlineUncorrectable);
    put(187, f.reportedUncorrectable);
    const dr = { health: typeof f.health === 'string' ? f.health : '', wearPct: Math.max(0, num(f.wearPct)), smartAttributes: attrs };
    const pct = healthPct(dr, attrMap(dr));
    return { pct, label: bandLabel(pct), state: stateOf(pct).state };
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
    healthPct, isSsd, ssdWear, smartReasons, healthClass, bandLabel, stateOf, smart, gradeFacts, cleanState, worse, BAD_SECTOR_CAP,
  });
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.TMDriveVerdict = api;
})(typeof window !== 'undefined' ? window : null);
