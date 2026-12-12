'use strict';

// One place that grades a battery, so the Battery tab (ring, verdict, finder),
// Overview, the Health Passport and the Customer Report always agree.
//   wear < 15   healthy
//   15 - 24.9   some wear (normal for an older laptop)
//   25 - 39.9   worn: worth offering a replacement
//   40+         replacement recommended
(function () {
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function wearOf(b) { return b && typeof b.wearPct === 'number' && Number.isFinite(b.wearPct) ? Math.max(0, Math.min(100, b.wearPct)) : null; }
  function healthOf(wear) { return wear == null ? null : Math.max(1, Math.min(100, Math.round(100 - wear))); }

  function band(wear) {
    const h = healthOf(wear);
    if (wear == null) return { key: 'unknown', cls: 'warn', short: 'Health unknown', customer: 'Unknown', health: null,
      verdict: 'Battery wear could not be read on this PC: the firmware did not report a usable design capacity. The figures shown are what Windows could read.' };
    if (wear >= 40) return { key: 'replace', cls: 'bad', short: 'Replacement recommended', customer: 'Replace soon', health: h,
      verdict: 'Heavily worn: it holds only ' + h + '% of its design capacity. Recommend replacement.' };
    if (wear >= 25) return { key: 'worn', cls: 'warn', short: 'Worn: worth quoting', customer: 'Worn', health: h,
      verdict: 'Noticeable wear: it holds ' + h + '% of its design capacity, so runtime is clearly shorter. Worth offering a replacement.' };
    if (wear >= 15) return { key: 'fair', cls: 'good', short: 'Some wear', customer: 'Good', health: h,
      verdict: 'Some wear (holds ' + h + '% of its design capacity), normal for an older laptop. No replacement needed.' };
    return { key: 'good', cls: 'good', short: 'Healthy', customer: 'Good', health: h,
      verdict: 'Battery is in good health: it holds ' + h + '% of its design capacity.' };
  }

  // A USB UPS reports to Windows as a battery; it is not a laptop pack.
  function isUps(b) {
    if (!b) return false;
    const s = [b.id, b.manufacturer].join(' ');
    return /\bUPS\b|American Power|\bAPC\b|Back-?UPS|Smart-?UPS|Eaton|CyberPower|Powercom|Riello/i.test(s) || /^PbAc$/i.test(String(b.chemistry || '').trim());
  }
  function packs(data) { return arr(data && data.batteries).filter((b) => b && !isUps(b)); }
  function upsList(data) { return arr(data && data.batteries).filter((b) => b && isUps(b)); }

  // The pack that matters most: the most worn one, but a pack whose wear can't
  // be read ranks above a healthy one (it can't be assumed fine).
  function rank(b) { const w = wearOf(b); return w == null ? 24.99 : w; }
  function primary(data) { const ps = packs(data); return ps.length ? ps.slice().sort((a, b) => rank(b) - rank(a))[0] : null; }

  // What the read means overall:
  //   error       the script failed
  //   unreadable  Windows sees a battery but its report gave no packs
  //   none        no battery (desktop, or a laptop whose pack isn't reporting)
  //   ups-only    only a UPS
  //   ok          laptop pack(s) read
  function outcome(data) {
    if (!data || data.error) return 'error';
    const all = arr(data.batteries).filter(Boolean);
    if (!all.length) {
      if (data.reportRead === false && (Number(data.wmiBatteryCount) > 0 || data.currentChargePct != null)) return 'unreadable';
      return 'none';
    }
    return packs(data).length ? 'ok' : 'ups-only';
  }

  // Capacities are mWh unless the firmware reports relative units, or the
  // numbers are implausibly small for a laptop pack (< 5 Wh).
  function capacityUsable(b) { return !!b && !b.relativeCapacity && Number(b.designCapacity || b.fullChargeCapacity) >= 5000; }
  function wh(mwh) { return (Number(mwh) / 1000).toFixed(1) + ' Wh'; }
  function isLaptopRole(data) { const r = data && data.report && data.report.system && data.report.system.platformRole; return r ? /mobile|slate|tablet/i.test(r) : null; }

  window.TMBattery = { arr, wearOf, healthOf, band, isUps, packs, upsList, primary, outcome, capacityUsable, wh, isLaptopRole };
})();
