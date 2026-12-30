'use strict';

// The customer report, built from the job record and the readings taken now
// (window.TMReportBuild; module.exports when loaded in node for tests and by
// main, which checks a PDF's page starts with PAGE_HEAD and its CSP).
//
// Pure functions: no DOM, no window globals, no network. report-ui.js gathers
// the readings and passes them in already digested (drive health %, battery
// band, crash tally, insights), so the same input always gives the same page.
//
//   buildReport(data, { audience: 'customer' | 'technician' })  page body HTML
//   model(data)                     the facts both copies are drawn from
//   customerHtml(m) / technicianHtml(m)
//   standalone(bodyHtml, title)     a whole page for Save as HTML and the PDF
//   syncroCustomerHtml(m) / syncroTechHtml(m)  plain HTML for the two posts
//
// Every value from outside goes through esc(). No style="" attributes, so the
// app's CSP never has to allow inline styles; the look comes from REPORT_CSS.
// The customer copy only claims work that was recorded or ticked, never shows
// trade prices, part codes, keys, network addresses, exit codes or times, and
// the customer's name only appears in its meta line. Neither Syncro body ever
// carries the customer's name.
(function () {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAY = 86400000;
  const KEEP_DAYS = 90;

  const REPORT_CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';
  // How every whole page starts: the CSP comes first in <head>, so it covers
  // everything after it (main refuses a PDF page that does not start so).
  const PAGE_HEAD = '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' + REPORT_CSP;
  const LOGO_DATA_RE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

  const REPORT_CSS = [
    '.rep-doc{background:#fff;color:#1a2230;max-width:820px;width:100%;margin:0 auto;padding:30px 36px;border-radius:10px;box-shadow:0 6px 28px rgba(0,0,0,.35);font:13px/1.5 "Poppins",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-sizing:border-box;text-align:left;}',
    '.rep-doc *{box-sizing:border-box;}',
    '.rep-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;border-bottom:3px solid #f26419;padding-bottom:14px;}',
    '.rep-head img{height:44px;width:auto;max-width:100%;display:block;}',
    '.rep-brand{font-size:17px;font-weight:600;color:#1a2230;}',
    '.rep-title{text-align:right;}',
    '.rep-title h2{margin:0;font-size:21px;color:#1a2230;}',
    '.rep-title span{color:#6b7280;font-size:12px;}',
    '.rep-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:4px 24px;margin:14px 0;}',
    '.rep-meta span{color:#6b7280;display:block;font-size:12px;}',
    '.rep-meta b{color:#1a2230;}',
    '.rep-verdict{background:#f4f7fb;border-left:4px solid #1f9d55;border-radius:8px;padding:11px 15px;font-size:13.5px;margin:0;color:#1a2230;}',
    '.rep-verdict--warn{border-left-color:#d9822b;}',
    '.rep-partial{margin:8px 0 0;color:#b45309;font-size:12.5px;}',
    '.rep-sec{margin:20px 0 0;}',
    '.rep-sec h3{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#f26419;border-bottom:1px solid #e5e7eb;padding-bottom:5px;margin:0 0 10px;}',
    '.rep-sec p{margin:8px 0 0;}',
    '.rep-sec h3+p{margin-top:0;}',
    '.rep-did{margin:0;padding-left:18px;display:grid;gap:4px;}',
    '.rep-did li::marker{color:#1f9d55;}',
    '.rep-dtw{overflow-x:auto;}',
    '.rep-dt{width:100%;border-collapse:collapse;font-size:13px;background:#fff;color:#1a2230;}',
    '.rep-dt th,.rep-dt td{text-align:left;padding:7px 8px;border-bottom:1px solid #eceff3;vertical-align:top;}',
    '.rep-dt th{color:#6b7280;font-weight:600;font-size:11px;text-transform:uppercase;background:#fff;}',
    '.rep-dt td.rep-ar{color:#1f9d55;font-weight:700;white-space:nowrap;}',
    '.rep-dt td.rep-dim{color:#6b7280;}',
    '.rep-pill{font-size:11px;font-weight:700;padding:2px 9px;border-radius:999px;display:inline-block;white-space:nowrap;color:#374151;background:#eef0f3;}',
    '.rep-pill--good{color:#1f7a44;background:#e6f6ed;}',
    '.rep-pill--warn{color:#b45309;background:#fef3c7;}',
    '.rep-pill--bad{color:#b91c1c;background:#fee2e2;}',
    '.rep-pill--info{color:#1e4fa3;background:#e4edfb;}',
    '.rep-adv{display:grid;gap:8px;}',
    '.rep-adv>div{display:grid;grid-template-columns:92px minmax(0,1fr);gap:10px;align-items:start;border:1px solid #eceff3;border-radius:8px;padding:9px 12px;}',
    '.rep-adv b{display:block;}',
    '.rep-adv small{color:#6b7280;font-size:12px;}',
    '.rep-sec p.rep-note{color:#6b7280;font-size:12px;}',
    '.rep-kv{display:grid;grid-template-columns:170px minmax(0,1fr);gap:4px 12px;}',
    '.rep-kv .rep-k{color:#6b7280;}',
    '.rep-qc{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:4px 18px;}',
    '.rep-qc span::before{content:"\\2713  ";color:#1f9d55;font-weight:700;}',
    '.rep-foot{margin-top:24px;border-top:1px solid #e5e7eb;padding-top:10px;color:#6b7280;font-size:11px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;}',
    '.rep-techrow td:first-child{white-space:nowrap;color:#6b7280;}',
    '.rep-techrow td:nth-child(3){white-space:nowrap;}',
    '.rep-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;}',
    '@media (max-width:560px){.rep-doc{padding:20px 16px;}.rep-adv>div,.rep-kv{grid-template-columns:minmax(0,1fr);}.rep-title{text-align:left;}}',
    '@media print{@page{size:A4;margin:12mm;}.rep-doc{box-shadow:none;max-width:none;border-radius:0;padding:0;}}',
  ].join('');

  // ---------- small helpers ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  function text(v, max) {
    if (typeof v !== 'string' && !isNum(v)) return '';
    return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function listJoin(a) {
    const l = a.filter(Boolean);
    if (l.length < 2) return l.join('');
    return l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
  }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  const pad = (n) => String(n).padStart(2, '0');
  function dayStr(ms) { const d = new Date(ms); return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear(); }
  function whenStr(ms) { const d = new Date(ms); return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function hm(ms) { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function isoDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m || +m[2] < 1 || +m[2] > 12) return '';
    return (+m[3]) + ' ' + MON[+m[2] - 1] + ' ' + m[1];
  }
  // "16 Dec 2026", "15 – 16 Dec 2026", "28 Nov – 2 Dec 2026".
  function dateRange(from, to) {
    if (!isNum(from) || from <= 0) return dayStr(to);
    const a = new Date(from), b = new Date(to);
    if (a.toDateString() === b.toDateString() || from > to) return dayStr(to);
    if (a.getFullYear() === b.getFullYear()) {
      if (a.getMonth() === b.getMonth()) return a.getDate() + ' – ' + dayStr(to);
      return a.getDate() + ' ' + MON[a.getMonth()] + ' – ' + dayStr(to);
    }
    return dayStr(from) + ' – ' + dayStr(to);
  }
  function gb(v) { return isNum(v) ? (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + ' GB' : ''; }
  function sizeStr(g) { return isNum(g) && g > 0 ? (g >= 1000 ? Math.round(g / 100) / 10 + ' TB' : Math.round(g) + ' GB') : ''; }
  function tidyCpu(s) {
    return text(s, 120).replace(/\((R|TM|C)\)/gi, '').replace(/\s+CPU\b/i, '').replace(/\s*@.*$/, '').replace(/\s+(with Radeon.*|w\/ Radeon.*)$/i, '').replace(/\s+/g, ' ').trim();
  }

  // Same bands as the Privacy tab.
  // The report's title follows the job type (0.85.5): a set-up is a handover,
  // a health check or a visit is not a "service".
  const JOB_TITLES = { newpc: 'New PC Handover', health: 'Health Check Report', visit: 'Maintenance Report', used: 'Condition Report' };
  function titleFor(job) { return (job && JOB_TITLES[job.id]) || 'Service Report'; }
  function privacyBand(pct) { return pct >= 90 ? 'Excellent' : pct >= 75 ? 'Good' : pct >= 50 ? 'Fair' : 'Needs attention'; }
  function privacyPct(p) { return p && isNum(p.priv) && isNum(p.total) && p.total > 0 ? Math.round((p.priv / p.total) * 100) : null; }
  // Drive health words, as the Drives tab and the old report used them.
  function driveWord(h) { return h >= 85 ? '' : h >= 55 ? 'worn' : 'failing'; }
  function drivePill(h) {
    if (!isNum(h)) return { cls: 'warn', text: 'SMART not readable' };
    return h >= 85 ? { cls: 'good', text: 'Good' } : h >= 55 ? { cls: 'warn', text: 'Monitor' } : { cls: 'bad', text: 'At risk' };
  }
  function healthStr(h) { if (!isNum(h)) return 'health unknown'; const w = driveWord(h); return h + '% health' + (w ? ' (' + w + ')' : ''); }

  // ---------- customer wording for advisories (MOT-style) ----------
  // sev: 3 needs attention, 2 worth doing / keep an eye, 1 easy win / good to know.
  const ADVICE = {
    'single-channel': {
      tag: 'Easy win', cls: 'info', sev: 1,
      title: (f) => 'Memory: one stick fitted, ' + (f.free === 1 || !isNum(f.free) ? 'one slot' : f.free + ' slots') + ' free',
      // Built-in graphics are only named when the PC has them and no graphics card.
      body: (f) => (f.dgpu
        ? 'Adding a matching second stick would let the memory work in pairs ("dual channel"), which makes this PC quicker, especially in games and with lots of programs open. Ask us for a price.'
        : f.igpu
          ? 'Adding a matching second stick would let the memory work in pairs ("dual channel"), which makes this PC noticeably quicker, most of all for its built-in graphics. Ask us for a price.'
          : 'Adding a matching second stick would let the memory work in pairs ("dual channel"), which makes this PC quicker with lots of programs open. Ask us for a price.'),
    },
    'ram-low': {
      tag: 'Worth doing', cls: 'warn', sev: 2,
      title: (f) => 'Memory: ' + (isNum(f.ramGB) ? Math.round(f.ramGB) + ' GB' : 'the amount fitted') + ' is tight for Windows 11',
      body: () => 'With a web browser and a few programs open, this PC will slow down. Upgrading to 16 GB would make everyday use smoother. Ask us for a price.',
    },
    'ram-bottleneck': {
      tag: 'Worth doing', cls: 'warn', sev: 2,
      title: () => 'Memory is holding this PC back',
      body: (f) => 'This PC’s graphics card is held back by only ' + (isNum(f.ramGB) ? Math.round(f.ramGB) + ' GB' : 'a small amount') + ' of memory, so games and heavy multitasking can stutter. Upgrading to 16 GB is the biggest improvement for the money. Ask us for a price.',
    },
    'xmp-off': {
      tag: 'Easy win', cls: 'info', sev: 1,
      title: () => 'Memory running below its rated speed',
      body: () => 'A setting in this PC’s BIOS would let the memory run at the speed it was sold at. We can switch it on for you.',
    },
    'secureboot-off': {
      tag: 'Good to know', cls: 'info', sev: 1,
      title: () => 'Secure Boot is switched off',
      body: () => 'Secure Boot helps protect Windows while it starts. We can switch it on for you if nothing you use needs it off.',
    },
    'drive-wearing': {
      tag: 'Keep an eye', cls: 'warn', sev: 2,
      title: () => 'Drive is wearing out',
      body: () => 'The drive still works, but it is wearing out. Keep your files backed up, and plan to replace it. Ask us for a price.',
    },
    'drive-failing': {
      tag: 'Needs attention', cls: 'bad', sev: 3,
      title: () => 'Drive is failing',
      body: () => 'This drive could stop working with little warning. Back up your files now, and replace it soon. Ask us for a price.',
    },
    'battery-worn': {
      tag: 'Worth doing', cls: 'warn', sev: 2,
      title: () => 'Battery is worn',
      body: (f) => 'It now holds about ' + (isNum(f.batHealth) ? f.batHealth + '%' : 'part') + ' of its original charge, so it runs down sooner. A new battery would bring the running time back. Ask us for a price.',
      tech: (f) => 'Battery at ' + (isNum(f.batHealth) ? f.batHealth + '%' : 'unknown') + ' of design capacity' + (isNum(f.batCycles) ? ', ' + f.batCycles + ' cycles' : '') + ': replacement recommended.',
    },
    win10: {
      tag: 'Keep an eye', cls: 'warn', sev: 2,
      title: () => 'Windows 10 support has ended',
      body: (f) => (f.win11 === 'ready'
        ? 'This PC can run Windows 11. We can upgrade it for you so it keeps getting security updates.'
        : f.win11 === 'firmware'
          ? 'This PC can run Windows 11 after a settings change. We can do that and upgrade it for you so it keeps getting security updates.'
          : f.win11 === 'no'
            ? 'This PC can’t run Windows 11, so it no longer gets free security updates. Ask us about the options.'
            : 'It no longer gets free security updates. Ask us whether this PC can move to Windows 11.'),
      tech: (f) => 'Windows 10' + (f.build ? ' (build ' + f.build + ')' : '') + ' is past end of support. Windows 11 check: ' + ({ ready: 'ready', firmware: 'ready after a firmware setting (TPM or Secure Boot)', no: 'not supported', unsure: 'not sure' }[f.win11] || 'not run (no Issue Scan)') + '.',
    },
    'av-off': {
      tag: 'Needs attention', cls: 'bad', sev: 3,
      title: () => 'No antivirus is running',
      body: () => 'This PC has no active virus protection. Ask us to set it up.',
      tech: () => 'No antivirus reported as running (Windows Security Center and Defender real-time protection).',
    },
    'not-activated': {
      tag: 'Needs attention', cls: 'bad', sev: 3,
      title: () => 'Windows is not activated',
      body: () => 'Some Windows features are limited until it is activated. Ask us about a licence.',
      tech: () => 'Windows licence status is not "Licensed".',
    },
    'storage-full': {
      tag: 'Keep an eye', cls: 'warn', sev: 2,
      title: () => 'Storage nearly full',
      body: (f) => 'Only ' + gb(f.freeGB) + ' is free on the main drive. Windows slows down and updates can fail when it is this full.',
      tech: (f) => 'C: has ' + gb(f.freeGB) + (isNum(f.freePct) ? ' (' + f.freePct + '%)' : '') + ' free.',
    },
    'scan-critical': {
      tag: 'Needs attention', cls: 'bad', sev: 3,
      // "Final" only when the scan was re-run at Finish; otherwise it is the last scan run.
      title: (f) => 'Our ' + (f.scanFinal ? 'final' : 'last') + ' scan found ' + (f.critical === 1 ? 'a serious problem' : f.critical + ' serious problems'),
      body: () => 'Your technician has noted the details on your job.',
      tech: (f) => 'Issue Scan: ' + plural(f.critical, 'critical finding') + '. See the Issue Scan tab for the detail.',
    },
  };
  // Technician-only notes (never on the customer copy).
  const TECH_ONLY = {
    'no-disk-data': 'Drive health could not be read (no SMART data). Re-run as administrator before calling the drive healthy.',
    'no-mem-data': 'Memory details could not be read.',
    reboot: 'A restart is waiting to finish updates or repairs.',
  };

  // ---------- "What we did" (customer copy) ----------
  const REPAIR_SENTENCES = {
    sfc: 'Checked and repaired Windows system files.',
    dism: 'Repaired Windows’ own repair files.',
    chkdsk: 'Checked the drive for file system errors.',
    wureset: 'Reset Windows Update so updates install properly.',
    netreset: 'Reset the network settings.',
    cleartemp: 'Cleared temporary files.',
    clearpending: 'Cleared a stuck Windows repair.',
  };
  // By outcome, when the tool's result was read. Anything else falls back to the
  // sentences above (older records, or output TM Toolset could not read).
  const REPAIR_FOUND = {
    sfc: { clean: 'Checked Windows system files: no damage found.', fixed: 'Found and repaired damaged Windows system files.' },
    dism: { clean: 'Checked Windows’ own repair files: no damage found.', fixed: 'Found and repaired damage in Windows’ own repair files.' },
    chkdsk: { clean: 'Checked the drive for file system errors: none found.', fixed: 'Found and fixed file system errors on the drive.' },
  };
  const REPAIR_OUTCOME_WORDS = { clean: 'Nothing found', fixed: 'Found and fixed', unfixed: 'Found, not fixed', pending: 'Restart needed', failed: 'Did not finish' };
  const REPAIR_NAMES = { restorepoint: 'Restore point', sfc: 'SFC', clearpending: 'Clear pending repair', dism: 'DISM', chkdsk: 'Check disk', wureset: 'Windows Update reset', netreset: 'Network reset', flushdns: 'Flush DNS', cleartemp: 'Clear temp files' };
  const HANDS_CHECKED = [['drives', 'the drive'], ['battery', 'the battery'], ['thermals', 'temperatures'], ['fans', 'the fans'], ['charger', 'the charger'], ['screenkeys', 'the screen and keyboard'], ['inside', 'inside the case'], ['lookover', 'the outside of the case'], ['unbox', 'that it arrived undamaged'], ['spec', 'the specification']];
  const HANDS_DONE = [['dust', 'cleaned out the dust'], ['paste', 'renewed the thermal paste'], ['reseat', 'reseated the memory and cables']];
  // "Record the part fitted" keeps the kind ("storage", or the step note's
  // label in lower case, "power supply").
  const PART_WORDS = { memory: 'memory', fan: 'fan', screen: 'screen', keyboard: 'keyboard', motherboard: 'motherboard', graphics: 'graphics card', power: 'power supply', 'power supply': 'power supply' };
  const SENTENCES = {
    updates: (u, d, restarted) => {
      let s;
      if (u > 0 && d > 0) s = 'Installed ' + plural(u, 'Windows update') + ' and ' + plural(d, 'driver update');
      else if (u > 0) s = 'Installed ' + plural(u, 'Windows update');
      else s = 'Installed ' + plural(d, 'driver update');
      return s + (restarted && u > 0 ? ', then restarted to finish them' : '') + '.';
    },
    upToDate: () => 'Checked Windows Update: everything is up to date.',
    debloat: (n) => 'Removed ' + n + ' pre-installed trial and advert program' + (n === 1 ? '' : 's') + '.',
    debloatask: (n) => 'Removed ' + n + ' program' + (n === 1 ? '' : 's') + ' you told us you don’t use.',
    privacy: (n) => 'Switched off ' + n + ' Windows tracking and advertising setting' + (n === 1 ? '' : 's') + '.',
    startup: (n) => 'Stopped ' + n + ' program' + (n === 1 ? '' : 's') + ' starting with Windows, so it starts up faster.',
    newdrive: (word, media) => 'Replaced the ' + (word ? word + ' ' : '') + (media === 'hdd' ? 'hard drive' : media ? 'solid-state drive' : 'drive') + ' with a new one.',
    newbattery: () => 'Fitted a new battery.',
    // A part swap on a Repair: the kind of part only, never its name or code.
    newpart: (kind) => {
      const w = PART_WORDS[kind];
      return w ? 'Fitted ' + (kind === 'memory' ? 'new ' : 'a new ') + w + '.' : 'Fitted a replacement part.';
    },
    emsisoft: (agent) => 'Set up Emsisoft Anti-Malware' + (agent ? ' and connected the PC to our support service.' : '.'),
    // Emsisoft was already protecting the PC when the job started (the step is
    // also ticked when the Issue Scan finds it running): checked, not set up.
    emsisoftHad: (agent) => 'Checked that Emsisoft Anti-Malware is running' + (agent ? ', and connected the PC to our support service.' : '.'),
    agent: () => 'Connected the PC to our support service.',
    cleanup: (mb) => 'Cleared ' + (mb >= 1000 ? Math.round(mb / 100) / 10 + ' GB' : Math.round(mb) + ' MB') + ' of temporary files.',
    backup: (until) => 'Backed up your files to our secure storage.' + (until ? ' A secure copy is held until ' + until + ', then deleted.' : ''),
    repairs: REPAIR_SENTENCES,
  };

  // Plainer QC labels for the customer (the technician copy keeps the checklist's own).
  const QC_CUSTOMER = {
    'boots-clean': 'Starts up cleanly', 'issue-resolved': 'The reported problem is fixed', updates: 'Windows updates applied',
    drivers: 'No device errors', defender: 'Antivirus active and up to date', wifi: 'Wi-Fi and network tested', audio: 'Sound tested',
    usb: 'USB ports tested', input: 'Keyboard and mouse or trackpad tested', battery: 'Battery health acceptable', storage: 'Drive health checked',
    temps: 'Temperatures and fans checked', cleanup: 'Temporary files and our tools removed', 'data-intact': 'Your files are intact', 'physical-clean': 'Cleaned',
  };
  // Condition on arrival: intake items that were marked as an issue.
  const INTAKE_ISSUE = { 'powers-on': 'Did not power on', boots: 'Did not start Windows', screen: 'Screen damage', physical: 'Marks or damage on the case', liquid: 'Signs of liquid damage' };

  // ---------- the model ----------
  function sysDrive(s) { const d = arr(s && s.drives).filter(isObj); return d.find((x) => x.sys) || d[0] || null; }
  function sameModel(a, b) {
    const ma = String(a.model || '').trim().toLowerCase(), mb = String(b.model || '').trim().toLowerCase();
    if (ma && mb && ma !== mb) return false;
    if (isNum(a.sizeGB) && isNum(b.sizeGB) && Math.abs(a.sizeGB - b.sizeGB) > Math.max(a.sizeGB, b.sizeGB) * 0.03) return false;
    return true;
  }
  // Was the part swapped? Compared by the salted hash where both sides have one
  // of the same kind, otherwise by model and size. Never by health.
  function partChanged(b, a) {
    if (!b || !a) return false;
    if (b.idh && a.idh && b.idq && b.idq === a.idq) return b.idh !== a.idh;
    return !sameModel(b, a);
  }

  // The Thermals load test before and after the clean-out (Group C, screen
  // 26): numbers only. The customer gets a section only with a before-and-after
  // pair under load; the technician copy shows whatever was read.
  const TH_TYPED_WORDS = { bi: 'before, idle', bl: 'before, under load', ai: 'after, idle', al: 'after, under load' };
  function thermalModel(raw) {
    if (!isObj(raw)) return null;
    const t = {};
    for (const k of ['bi', 'bl', 'bd', 'ai', 'al', 'ad']) t[k] = Number.isInteger(raw[k]) && raw[k] >= 1 && raw[k] <= 149 ? raw[k] : null;
    if (Object.keys(t).every((k) => t[k] == null)) return null;
    const typed = arr(raw.typed).filter((k) => Object.prototype.hasOwnProperty.call(TH_TYPED_WORDS, k) && t[k] != null);
    const col = (i, l, d) => [i != null ? 'idle ' + i + ' °C' : '', l != null ? 'under load ' + l + ' °C' : '', d != null ? 'hottest drive ' + d + ' °C' : ''].filter(Boolean).join(', ');
    const b = col(t.bi, t.bl, t.bd), a = col(t.ai, t.al, t.ad);
    const tech = [b ? 'Before: ' + b : 'Before: not read', a ? 'after: ' + a : 'after: not read'].join('; ') + '. CPU / board sensor, approximate'
      + (typed.length ? '; typed in from HWiNFO: ' + typed.map((k) => TH_TYPED_WORDS[k]).join(', ') : '') + '.';
    let cust = null;
    if (t.bl != null && t.al != null) {
      const diff = t.bl - t.al;
      const text = 'We ran the processor at full load for 3 minutes before and after cleaning. Before cleaning it reached ' + t.bl + ' °C. After cleaning it reached ' + t.al + ' °C'
        + (diff > 0 ? ', so it now runs ' + diff + ' °C cooler when it’s working hard.' : diff === 0 ? ', the same as before.' : '.');
      const nTyped = ['bl', 'al'].filter((k) => typed.includes(k)).length;
      const note = nTyped === 0 ? 'Readings from the computer’s own sensor, which is approximate.'
        : nTyped === 2 ? 'Both readings were read with HWiNFO, a temperature program.'
          : 'One reading was read with HWiNFO, a temperature program; the other is from the computer’s own sensor, which is approximate.';
      cust = { text, note };
    }
    return { tech, cust };
  }

  // ---------- Low-spec PC (0.97) ----------
  // report-ui.js passes on only what the Low-spec PC engine wrote for the
  // customer (window.lowSpec.result().report): its "What we did" sentences, up
  // to three before-and-after rows with the small print for them, the upgrade
  // advice, and one counts-only line for the technician's copy. Nothing from
  // the undo record, the technician-only readings (background processes, time
  // to start) or the list of what else was done in between is ever given to
  // this builder; and anything that is not one of the shapes below is dropped.
  const LOW_ROWS = ['startup', 'memory', 'disk'];
  const LOW_LEVELS = { 'Worth doing': { cls: 'warn', sev: 2 }, 'Worth knowing': { cls: 'info', sev: 1 } };
  const LOW_STARTUP = /^Stopped \d+ programs? starting with Windows/;
  const LOW_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six'];
  function lowSpecOf(raw) {
    const o = isObj(raw) ? raw : {};
    const rows = arr(o.rows).filter(isObj).filter((r) => LOW_ROWS.includes(r.id))
      .map((r) => ({ id: r.id, label: text(r.label, 80), before: text(r.before, 40), after: text(r.after, 40) }))
      .filter((r, i, l) => r.label && r.before && r.after && l.findIndex((x) => x.id === r.id) === i);
    const n = (v) => (Number.isInteger(v) && v >= 0 && v <= 999 ? v : 0);
    return {
      did: arr(o.did).map((s) => text(s, 400)).filter(Boolean).slice(0, 8),
      startup: n(o.startup),
      rows,
      note: rows.length ? text(o.note, 300) : '',
      advisories: arr(o.advisories).filter(isObj)
        .map((a) => ({ id: text(a.id, 20), level: LOW_LEVELS[a.level] ? a.level : 'Worth knowing', title: text(a.title, 120), text: text(a.text, 400) }))
        .filter((a) => a.id && a.title && a.text).slice(0, 4),
      syncroNote: text(o.syncroNote, 600),
    };
  }

  // From the engine's own answers (window.lowSpec.status() and .result()) to
  // the little the report may carry. The undo record, the technician-only
  // readings and advice, and what else was done between the readings stop
  // here. `since` is when this report's job started (0: no job). A reading or
  // a change from an earlier visit to the same PC never goes on today's report.
  const LOW_FRESH_MS = 12 * 3600 * 1000;
  function lowSpecFacts(status, result, since, nowMs) {
    const s = isObj(status) ? status : null, r = isObj(result) ? result : null;
    const rep = r && isObj(r.report) ? r.report : null;
    if (!s || s.available !== true || !rep) return null;
    const at0 = isNum(nowMs) ? nowMs : Date.now();
    const from = (isNum(since) && since > 0 ? since : at0) - LOW_FRESH_MS;
    const fresh = (at) => isNum(at) && at >= from && at <= at0 + 300000;
    const c = isObj(r.counts) ? r.counts : {};
    const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 999 ? v : 0);
    const out = { did: [], startup: 0, rows: [], note: '', advisories: [], syncroNote: '' };
    // The gate: the outcome of the last Apply or put back is not known (status.unsure, set by main
    // before the call and taken off only by its full answer or a later read of the PC). Nothing
    // is then said of what was changed: the engine's "not known" lines go on instead, with no
    // count and no figure. An outcome lost on an earlier visit is not today's news.
    if (isObj(s.unsure) || r.unsure === true) {
      if (isObj(s.unsure) && r.unsure === true && fresh(s.unsure.at)) {
        out.did = arr(rep.whatWeDid).filter((x) => typeof x === 'string' && x);
        if (typeof r.syncroNote === 'string') out.syncroNote = r.syncroNote;
      }
      out.advisories = arr(rep.advisories).filter(isObj).map((x) => ({ id: x.id, level: x.level, title: x.title, text: x.text }));
      return lowSpecOf(out);
    }
    // (c.earlier: changes an earlier Apply of the same run made, which were not put back)
    // When the changes were made: the last Apply; or, where a new before reading has been taken
    // since and only earlier changes are noted (still in place on this computer), the newest of those.
    const madeAt = isObj(s.applied) ? s.applied.at : (count(c.earlier) > 0 && isObj(s.earlier) ? s.earlier.at : null);
    const made = count(c.done) + count(c.earlier) > 0 && fresh(madeAt);
    if (made) {
      out.did = arr(rep.whatWeDid).filter((x) => typeof x === 'string' && x);
      out.startup = count(c.startup);
    }
    const afterAt = isObj(s.after) && isObj(s.after.figures) ? s.after.figures.at : null;
    if (rep.include === true && r.fair === true && fresh(afterAt)) {
      out.rows = arr(rep.rows).filter(isObj).map((x) => ({ id: x.id, label: x.label, before: x.before, after: x.after }));
      out.note = typeof rep.note === 'string' ? rep.note : '';
    }
    // The upgrade advice stands on its own: it is about the PC as it is now.
    out.advisories = arr(rep.advisories).filter(isObj).map((x) => ({ id: x.id, level: x.level, title: x.title, text: x.text }));
    // Changes made on this job and put back since: nothing of them goes on the
    // customer's copy, but the technician's copy still says so (counts only).
    const putBack = made && isObj(s.applied) && isObj(s.back) && isNum(s.back.at) && s.back.at > s.applied.at;
    // (and earlier changes not put back are on the technician's copy whether or not the customer's copy lists anything)
    if ((out.did.length || out.rows.length || putBack || (made && count(c.earlier) > 0)) && typeof r.syncroNote === 'string') out.syncroNote = r.syncroNote;
    return lowSpecOf(out);
  }

  function model(input) {
    const d = isObj(input) ? input : {};
    const now = isNum(d.now) ? d.now : Date.now();
    const low = lowSpecOf(d.lowspec);
    const rec = isObj(d.record) ? d.record : null;
    const live = isObj(d.live) ? d.live : {};
    const before = rec && isObj(rec.before) ? rec.before : null;
    const nowSnap = isObj(d.nowSnap) ? d.nowSnap : {};
    // Before/after compares the job's own finishing readings, with today's
    // reads filling any gap. Health now uses today's reads first.
    const cmp = Object.assign({}, nowSnap, rec && isObj(rec.after) ? rec.after : {});
    const cur = Object.assign({}, rec && isObj(rec.after) ? rec.after : {}, nowSnap);
    // A rebuild later on reads updates without asking Windows Update what is
    // waiting (pending: null): keep what the checks at Finish found, so a QC
    // tick is still weighed against it.
    if (rec && isObj(rec.after) && isObj(rec.after.updates) && isObj(nowSnap.updates)) {
      const u = Object.assign({}, rec.after.updates);
      for (const k of Object.keys(nowSnap.updates)) if (nowSnap.updates[k] != null) u[k] = nowSnap.updates[k];
      cur.updates = u;
    }
    const ch = rec && isObj(rec.changes) ? rec.changes : {};
    const deb = isObj(ch.debloat) ? ch.debloat : { n: 0, failed: 0, names: [] };
    const priv = isObj(ch.privacy) ? ch.privacy : { items: [], failed: 0, restorePoint: false };
    const sup = isObj(ch.startup) ? ch.startup : { off: [], on: [] };
    const drv = isObj(ch.drivers) ? ch.drivers : { n: 0, restart: false };
    const flags = isObj(ch.flags) ? ch.flags : {};
    const repairs = arr(ch.repairs).filter(isObj);
    const cleanupMb = isObj(ch.cleanup) && isNum(ch.cleanup.mb) ? ch.cleanup.mb : 0;
    const job = isObj(d.job) && d.job.id ? { id: String(d.job.id), name: text(d.job.name, 60) } : null;
    const temps = thermalModel(rec && isObj(ch.thermal) ? ch.thermal : d.thermal);

    // Steps: the planned list (titles) with the record's or the live state.
    const recSteps = rec && isObj(rec.steps) ? rec.steps : {};
    const steps = arr(d.steps).filter(isObj).map((s) => {
      const r = isObj(recSteps[s.id]) ? recSteps[s.id] : {};
      return { id: String(s.id || ''), title: text(s.title, 80), st: s.st || r.st || '', at: s.at || r.at || 0, note: text(s.note || r.note || '', 120), optional: !!s.optional };
    });
    const stepOf = (id) => steps.find((s) => s.id === id) || (isObj(recSteps[id]) ? { id, st: recSteps[id].st, at: recSteps[id].at, note: recSteps[id].note || '' } : null);
    const done = (id) => { const s = stepOf(id); return !!(s && s.st === 'done'); };
    const inJob = (id) => steps.some((s) => s.id === id) || !!recSteps[id];

    // Parts swapped.
    const bD = sysDrive(before), aD = sysDrive(cmp);
    const driveIdChanged = !!(bD && aD && partChanged(bD, aD));
    // A part swap on a Repair (Group C): "Record the part fitted" keeps the kind.
    // The step's note is the kind's label ("Storage"), so it survives Finish.
    const partKind = !done('partrec') ? '' : (isObj(d.part) && d.part.kind ? String(d.part.kind) : String((stepOf('partrec') || {}).note || '').trim().toLowerCase());
    const driveReplaced = done('newdrive') || driveIdChanged || partKind === 'storage';
    const bB = before && isObj(before.battery) ? before.battery : null;
    const aB = isObj(cmp.battery) ? cmp.battery : null;
    const batIdChanged = !!(bB && aB && bB.idh && aB.idh && bB.idq === aB.idq && bB.idh !== aB.idh);
    const batReplaced = done('newbattery') || batIdChanged || partKind === 'battery';

    // Facts used by the advice and the checks.
    const ram = isObj(live.ram) ? live.ram : (isObj(cur.ram) ? cur.ram : {});
    const gpus = arr(live.gpus).map((g) => text(g, 80)).filter(Boolean);
    const dgpu = live.dgpu === true;
    const igpu = text(live.igpu, 80);
    const scanAfter = rec && rec.scan && isObj(rec.scan.after) ? rec.scan.after : null;
    const scanBefore = rec && rec.scan && isObj(rec.scan.before) ? rec.scan.before : null;
    const scanNow = scanAfter || (isObj(live.scan) ? live.scan : null) || scanBefore;
    const os = isObj(live.os) ? live.os : {};
    const build = parseInt(os.build, 10) || 0;
    const isWin10 = build >= 10240 && build < 22000 && !/server|ltsc|ltsb/i.test(String(os.name || ''));
    const allDrives = arr(live.drives).filter(isObj);
    // USB drives plugged in for the job are listed, but never count against the PC.
    const liveDrives = allDrives.filter((x) => !x.ext);
    const bat = isObj(live.battery) ? live.battery : null;
    const updatesNow = isObj(cur.updates) ? cur.updates : {};
    const avNow = isObj(cur.av) ? cur.av : (scanNow && scanNow.avOff === true ? { state: 'off' } : null);
    const activatedNow = typeof cur.activated === 'boolean' ? cur.activated : (scanNow && typeof scanNow.activated === 'boolean' ? scanNow.activated : null);
    const freeC = isObj(cur.freeC) ? cur.freeC : null;
    const devicesNow = isObj(cur.devices) ? cur.devices : (isObj(live.devices) ? live.devices : null);
    const f = {
      free: isNum(ram.slots) && isNum(ram.used) ? ram.slots - ram.used : null, ramGB: isNum(ram.gb) ? ram.gb : null, dgpu, igpu,
      batHealth: bat && isNum(bat.health) ? bat.health : null, batCycles: bat && isNum(bat.cycles) ? bat.cycles : null,
      win11: scanNow && scanNow.win11 ? scanNow.win11 : '', build, freeGB: freeC ? freeC.gb : null, freePct: freeC ? freeC.pct : null,
      critical: scanNow ? scanNow.critical || 0 : 0, scanFinal: !!scanAfter,
    };

    // ---- advisories ----
    const advice = [];
    const seen = new Set();
    const addAdvice = (key, techText) => {
      const a = ADVICE[key];
      if (!a || seen.has(key)) return;
      seen.add(key);
      advice.push({ key, tag: a.tag, cls: a.cls, sev: a.sev, title: a.title(f), body: a.body(f), tech: techText || (a.tech ? a.tech(f) : a.title(f) + '.') });
    };
    const techNotes = [];
    if (driveIdChanged && !done('newdrive')) techNotes.push('The system drive changed, but the “Fit a new drive” step was not ticked. The report treats it as a new drive.');
    if (batIdChanged && !done('newbattery')) techNotes.push('The battery changed, but the “Fit a new battery” step was not ticked. The report treats it as a new battery.');
    for (const ins of arr(live.insights).filter(isObj)) {
      const id = String(ins.id || '');
      const found = text(ins.found, 400), todo = text(ins.doText, 300);
      let t = [found, todo].filter(Boolean).join(' ');
      if ((id === 'single-channel' || id === 'ram-low') && !dgpu && igpu) t += ' Built-in ' + igpu + ' graphics, so the gain is real here.';
      if ((id === 'drive-failing' || id === 'drive-wearing') && driveReplaced) { techNotes.push(t + ' (The drive was replaced, so this is left off the customer’s copy; check it was read from the new drive.)'); continue; }
      if (TECH_ONLY[id]) { techNotes.push(TECH_ONLY[id]); continue; }
      if (ADVICE[id]) addAdvice(id, t);
    }
    // Drive Health's shared verdict (SMART plus any surface read test) for
    // the PC's own drives today, even when Information's quick look missed it
    // (0.85.5: one drive verdict everywhere).
    {
      const worst = liveDrives.filter((x) => isNum(x.health)).reduce((w, x) => (!w || x.health < w.health ? x : w), null);
      const why = worst ? (text(worst.model, 80) || 'Drive') + ' at ' + worst.health + '% health in Drive Health.' : '';
      if (worst && worst.health < 55) {
        for (let i = advice.length - 1; i >= 0; i--) if (advice[i].key === 'drive-wearing') advice.splice(i, 1);
        addAdvice('drive-failing', why);
      } else if (worst && worst.health < 85 && !seen.has('drive-failing')) addAdvice('drive-wearing', why);
    }
    if (bat && bat.band === 'replace' && !batReplaced) addAdvice('battery-worn');
    if (isWin10) addAdvice('win10');
    if (avNow && avNow.state === 'off') addAdvice('av-off');
    if (activatedNow === false) addAdvice('not-activated');
    if (freeC && ((isNum(freeC.pct) && freeC.pct < 10) || (isNum(freeC.gb) && freeC.gb < 20))) addAdvice('storage-full');
    if (scanNow && scanNow.critical > 0) addAdvice('scan-critical');
    if (updatesNow.reboot === true) techNotes.push(TECH_ONLY.reboot);
    // Low-spec PC's upgrade advice, said once. Its memory advice takes the place
    // of "is tight for Windows 11" (the same finding, without promising this
    // model can take more), and gives way to "memory is holding this PC back".
    // Its "the drive is nearly full" takes the place of "Storage nearly full".
    // It leads the advice of its own weight: on a low-spec PC it is the point.
    {
      const drop = (key) => { const i = advice.findIndex((x) => x.key === key); return i < 0 ? null : advice.splice(i, 1)[0]; };
      const lead = [];
      for (const a of low.advisories) {
        if (a.id === 'memory' && seen.has('ram-bottleneck')) continue;
        // The technician's copy keeps what Information found, where it found it.
        const was = a.id === 'memory' ? drop('ram-low') : a.id === 'bigger' ? drop('storage-full') : null;
        const lv = LOW_LEVELS[a.level];
        lead.push({ key: 'lowspec-' + a.id, tag: a.level, cls: lv.cls, sev: lv.sev, title: a.title, body: a.text, tech: was ? was.tech : a.title + (/[.!?]$/.test(a.title) ? ' ' : '. ') + a.text });
      }
      advice.unshift(...lead);
    }
    advice.sort((a, b) => b.sev - a.sev);
    const anyBad = advice.some((a) => a.sev === 3);

    // ---- what we did ----
    const did = [];
    // Updates installed only count as our work while a job is on record (since its start).
    const U = rec && isNum(cmp.updates && cmp.updates.installedSince) ? cmp.updates.installedSince : 0;
    const D = isNum(drv.n) ? drv.n : 0;
    const rebootBefore = !!(before && before.updates && before.updates.reboot);
    const restarted = (rebootBefore || U > 0) && cmp.updates && cmp.updates.reboot === false;
    if (U > 0 || D > 0) did.push(SENTENCES.updates(U, D, restarted));
    else if (done('updates') && cmp.updates && cmp.updates.pending === 0) did.push(SENTENCES.upToDate());
    if (deb.n > 0) did.push(inJob('debloatask') && !inJob('debloat') ? SENTENCES.debloatask(deb.n) : SENTENCES.debloat(deb.n));
    const privN = arr(priv.items).length;
    if (privN > 0) did.push(SENTENCES.privacy(privN));
    const offN = arr(sup.off).length;
    // Low-spec PC's own lines go here. Programs it stopped starting with
    // Windows and those stopped on the Startup tab are said once, added up.
    {
      const lines = low.did.slice();
      const i = lines.findIndex((s) => LOW_STARTUP.test(s));
      if (i >= 0 && offN > 0 && low.startup > 0) {
        const all = offN + low.startup;
        lines[i] = lines[i].replace(LOW_STARTUP, 'Stopped ' + all + ' program' + (all === 1 ? '' : 's') + ' starting with Windows');
      } else if (offN > 0) did.push(SENTENCES.startup(offN));
      did.push(...lines);
    }
    if (done('newdrive')) did.push(SENTENCES.newdrive(bD && isNum(bD.health) ? driveWord(bD.health) || 'old' : 'old', bD ? (bD.media === 'hdd' ? 'hdd' : bD.media ? 'ssd' : '') : ''));
    if (done('newbattery')) did.push(SENTENCES.newbattery());
    // A part swap (the new-drive and new-battery steps are not in that job).
    if (partKind && !done('newdrive') && !done('newbattery')) {
      if (partKind === 'storage') did.push(SENTENCES.newdrive(bD && isNum(bD.health) ? driveWord(bD.health) || 'old' : 'old', bD ? (bD.media === 'hdd' ? 'hdd' : bD.media ? 'ssd' : '') : ''));
      else if (partKind === 'battery') did.push(SENTENCES.newbattery());
      else did.push(SENTENCES.newpart(partKind));
    }
    const agentDone = !!flags.agent || done('agent');
    const emsiHad = !!(before && isObj(before.av) && before.av.state === 'on' && /emsisoft/i.test(String(before.av.name || ''))) && !flags.emsisoft;
    if (done('emsisoft')) did.push(emsiHad ? SENTENCES.emsisoftHad(agentDone) : SENTENCES.emsisoft(agentDone));
    else if (agentDone) did.push(SENTENCES.agent());
    if (cleanupMb >= 100) did.push(SENTENCES.cleanup(cleanupMb));
    const repairOk = [...new Set(repairs.filter((r) => r.ok).map((r) => r.a))];
    for (const a of repairOk) {
      if (a === 'cleartemp' && cleanupMb >= 100) continue;
      // SFC, DISM and Check Disk: say "repaired" only when they found and fixed
      // something (repairs.ps1's outcome); "found nothing" is a check, not a repair.
      const last = repairs.filter((r) => r.ok && r.a === a).pop();
      const found = last && REPAIR_FOUND[a] ? REPAIR_FOUND[a][last.o] : '';
      if (found) did.push(found);
      else if (REPAIR_SENTENCES[a]) did.push(REPAIR_SENTENCES[a]);
    }
    const held = isObj(d.backupHeld) && isoDay(d.backupHeld.deleteAfter) ? d.backupHeld : null;
    if (held) did.push(SENTENCES.backup(isoDay(held.deleteAfter)));
    const checked = HANDS_CHECKED.filter(([id]) => done(id)).map(([, w]) => w);
    const cleaned = HANDS_DONE.filter(([id]) => done(id)).map(([, w]) => w);
    if (checked.length) did.push('Checked ' + listJoin(checked) + (cleaned.length ? ', and ' + listJoin(cleaned) : '') + '.');
    else if (cleaned.length) did.push(cap(listJoin(cleaned)) + '.');
    const note = typeof d.notes === 'string' ? d.notes.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, 2000) : '';

    // ---- before and after ----
    const rows = [];      // customer: both readings, and changed or worked on
    const allRows = [];   // technician: every reading
    const src = (k, which) => {
      if (which === 'before') { const fr = before && before.from && before.from[k]; const s = fr && fr.src ? fr.src : (before && before.src) || ''; const at = fr && fr.at ? fr.at : before && before.at; return s ? ({ launch: 'app launch', start: 'job start', finish: 'finish' }[s] || s) + (at ? ' ' + hm(at) : '') : ''; }
      const a = rec && isObj(rec.after) && rec.after[k] !== undefined ? rec.after : null;
      return a ? 'finish' + (a.at ? ' ' + hm(a.at) : '') : (nowSnap[k] !== undefined ? 'now' : '');
    };
    const addRow = (k, label, b, n, show) => {
      allRows.push({ key: k, label, before: b, now: n, srcB: src(k, 'before'), srcN: src(k, 'now') });
      if (show && b !== '' && n !== '') rows.push({ key: k, label, before: b, now: n });
    };
    const B = before || {};
    {
      const pb = privacyPct(B.privacy), pn = privacyPct(cmp.privacy);
      // Only comparable when both were rated on the same number of settings.
      const sameBasis = pb != null && pn != null && B.privacy.total === cmp.privacy.total;
      addRow('privacy', 'Privacy rating', pb == null ? '' : pb + '% · ' + privacyBand(pb), pn == null ? '' : pn + '% · ' + privacyBand(pn), sameBasis && (pb !== pn || privN > 0));
    }
    {
      const b = B.bloat && isNum(B.bloat.flagged) ? B.bloat.flagged : null, n = cmp.bloat && isNum(cmp.bloat.flagged) ? cmp.bloat.flagged : null;
      const fm = (v) => (v == null ? '' : v === 0 ? 'None' : String(v));
      addRow('bloat', 'Unwanted programs', fm(b), fm(n), b != null && n != null && (b !== n || deb.n > 0));
    }
    {
      const b = B.startup && isNum(B.startup.on) ? B.startup.on : null, n = cmp.startup && isNum(cmp.startup.on) ? cmp.startup.on : null;
      addRow('startup', 'Programs starting with Windows', b == null ? '' : String(b), n == null ? '' : String(n), b != null && n != null && (b !== n || offN > 0));
    }
    {
      const b = B.updates && isNum(B.updates.pending) ? B.updates.pending : null, n = cmp.updates && isNum(cmp.updates.pending) ? cmp.updates.pending : null;
      const fm = (v) => (v == null ? '' : v === 0 ? 'Up to date' : v + ' waiting');
      addRow('updates', 'Windows updates', fm(b), fm(n), b != null && n != null && (b !== n || U > 0));
    }
    {
      let b = '', n = '', show = false;
      if (bD) b = healthStr(bD.health);
      if (aD) n = healthStr(aD.health);
      if (bD && aD) {
        // Only a replaced drive is a before-and-after for the customer. The same
        // drive's health does not change because of the work: a different
        // figure comes from a fuller test (Drive Health's surface read) or SMART
        // drift, so it stays on the technician copy and in Health now.
        if (driveReplaced) { n = 'New drive' + (isNum(aD.health) ? ', ' + aD.health + '% health' : ''); show = true; }
      }
      if (bD && !isNum(bD.health)) b = 'health unknown';
      addRow('drives', 'Storage', b, n, show);
    }
    {
      let b = '', n = '';
      if (bB) b = isNum(bB.health) ? bB.health + '% health' : 'health unknown';
      if (aB) n = batReplaced ? 'New battery' + (isNum(aB.health) ? ', ' + aB.health + '% health' : '') : (isNum(aB.health) ? aB.health + '% health' : 'health unknown');
      addRow('battery', 'Battery', b, n, !!(bB && aB && batReplaced));
    }
    {
      const b = B.freeC && isNum(B.freeC.gb) ? B.freeC.gb : null, n = cmp.freeC && isNum(cmp.freeC.gb) ? cmp.freeC.gb : null;
      addRow('freeC', 'Free space on C:', b == null ? '' : gb(b), n == null ? '' : gb(n), b != null && n != null && Math.abs(n - b) >= 1);
    }
    {
      const b = B.devices && isNum(B.devices.problems) ? B.devices.problems : null, n = cmp.devices && isNum(cmp.devices.problems) ? cmp.devices.problems : null;
      const fm = (v) => (v == null ? '' : v === 0 ? 'None' : String(v));
      addRow('devices', 'Device problems', fm(b), fm(n), b != null && n != null && b !== n);
    }
    {
      const b = B.ram && isNum(B.ram.gb) ? B.ram.gb : null, n = cmp.ram && isNum(cmp.ram.gb) ? cmp.ram.gb : null;
      addRow('ram', 'Memory', b == null ? '' : gb(b), n == null ? '' : gb(n), b != null && n != null && Math.round(b) !== Math.round(n));
    }
    {
      const fm = (a) => (!isObj(a) ? '' : a.state === 'on' ? 'Protected' : a.state === 'off' ? 'Not protected' : '');
      const b = fm(B.av), n = fm(cmp.av);
      addRow('av', 'Antivirus', b, n, !!(b && n && b !== n));
    }
    {
      const b = scanBefore ? scanBefore.score + '/100' : '', n = scanAfter ? scanAfter.score + '/100' : '';
      const late = !!(scanBefore && scanBefore.late);
      allRows.push({ key: 'scan', label: 'Health score (our scan)', before: b, now: n, srcB: scanBefore && scanBefore.at ? 'scan ' + whenStr(scanBefore.at) + (late ? ', after work had started' : '') : '', srcN: scanAfter && scanAfter.at ? 'scan ' + whenStr(scanAfter.at) : '' });
      // The customer's column says "When it came in": a first scan run after
      // work had started is not that, so it is left off their copy.
      if (b && n && !late) rows.push({ key: 'scan', label: 'Health score (our scan)', before: b, now: n });
    }
    {
      const fc = (c) => (isObj(c) ? (isNum(c.recent) && c.recent ? c.recent : c.events || 0) + ' in 30 days' : '');
      allRows.push({ key: 'crash', label: 'Crashes', before: fc(B.crash), now: fc(cmp.crash), srcB: src('crash', 'before'), srcN: src('crash', 'now') });
    }
    // Low-spec PC's idle readings, with the small print that says how they were
    // taken. Its count of programs starting with Windows is the one shown: one
    // row, in the place the app's own count would have had.
    for (const r of low.rows) {
      const row = { key: r.id === 'startup' ? 'startup' : 'lowspec-' + r.id, label: r.label, before: r.before, now: r.after };
      if (r.id === 'startup') {
        const i = rows.findIndex((x) => x.key === 'startup');
        if (i >= 0) rows[i] = row;
        else { const at = rows.findIndex((x) => x.key !== 'privacy' && x.key !== 'bloat'); rows.splice(at < 0 ? rows.length : at, 0, row); }
      } else rows.push(row);
      allRows.push({ key: 'lowspec-' + r.id, label: r.label + (r.id === 'startup' ? ' (idle readings)' : ''), before: r.before, now: r.after, srcB: 'idle reading', srcN: 'idle reading' });
    }
    const rowsNote = low.rows.length ? low.note : '';

    // ---- quality checks, and what was measured against them ----
    const contradiction = (id) => {
      if (id === 'storage') {
        if (liveDrives.some((x) => isNum(x.health) && x.health < 55)) return 'a drive is At risk';
        if (liveDrives.some((x) => !isNum(x.health))) return 'a drive’s health could not be read';
      }
      if (id === 'battery' && bat && bat.band === 'replace' && !batReplaced) return 'the battery is worn';
      if (id === 'drivers' && devicesNow && devicesNow.problems > 0) return plural(devicesNow.problems, 'device problem');
      if (id === 'defender' && avNow && avNow.state === 'off') return 'no antivirus running';
      if (id === 'updates') {
        if (isNum(updatesNow.pending) && updatesNow.pending > 0) return plural(updatesNow.pending, 'update') + ' waiting';
        if (updatesNow.reboot === true) return 'a restart is needed';
      }
      return '';
    };
    const qcIn = isObj(d.qc) ? d.qc : null;
    const qc = { ticks: [], issues: [], tech: [], note: qcIn ? text(qcIn.note, 600) : '' };
    for (const it of qcIn ? arr(qcIn.items).filter(isObj) : []) {
      const id = String(it.id || ''), label = text(it.label, 80), n = text(it.note, 200);
      const contra = it.state === 'ok' ? contradiction(id) : '';
      qc.tech.push({ id, label, state: it.state === 'ok' ? 'ok' : it.state === 'issue' ? 'issue' : 'na', note: n, contra });
      if (it.state === 'ok' && !contra) qc.ticks.push(QC_CUSTOMER[id] || label);
      if (it.state === 'issue') qc.issues.push({ label: QC_CUSTOMER[id] || label, note: n });
    }
    const qcIssue = qc.issues.length > 0;

    // ---- verdict ----
    let base;
    const jid = job ? job.id : '';
    if (!job) base = 'Here is a summary of your computer’s health.';
    else if (jid === 'newpc') base = 'Your computer has been set up, ' + (done('updates') || U > 0 ? 'updated and ' : '') + 'checked, and it is ready to use.';
    else if (jid === 'repair') base = done('fix') || partKind ? 'We have finished the repair and checked your computer.' : 'We have checked your computer.';
    else if (jid === 'tuneup') {
      const parts = [];
      if (deb.n > 0 || offN > 0 || low.did.length > 0 || cleanupMb >= 100 || done('debloat') || done('debloatask') || done('startup') || done('cleanup')) parts.push('cleaned up');
      if (done('updates') || U > 0) parts.push('updated');
      // After the low-spec changes the sentence says what they were for.
      parts.push(low.did.length > 0 ? 'set up to make the most of the parts it has' : 'checked');
      base = 'Your computer has been ' + listJoin(parts) + '.';
    } else if (jid === 'data') base = flags.backup || held ? 'We have backed up your files.' : 'We have checked your computer.';
    else if (jid === 'virus') {
      // "Checked it is clear" only when the second scan ran and found no problems.
      const clear = done('rescan') && scanAfter && (scanAfter.critical || 0) + (scanAfter.warning || 0) === 0;
      base = 'We have cleaned up your computer and ' + (clear ? 'checked it is clear.' : done('rescan') ? 'checked it again.' : 'checked it.');
    } else if (jid === 'reinstall') base = done('install') ? 'We have reinstalled Windows' + (done('restore') ? ', put your files back' : '') + ' and checked your computer.' : 'We have checked your computer.';
    else base = 'We have checked your computer.';
    const critical = scanNow && scanNow.critical > 0;
    const warn = anyBad || qcIssue || !!critical;
    const custAdvice = advice.slice(0, 6);
    let verdict = base;
    // Point at the section that says what: a quality-check issue is listed
    // under Quality checks, not Advisories.
    if (anyBad || critical) verdict += ' There is something that needs attention; see Advisories.';
    else if (qcIssue) verdict += ' There is something that needs attention; see Quality checks.';
    else if (custAdvice.length === 1) verdict += ' We found one thing worth doing in future; see Advisories.';
    // The low-spec upgrades are things to do, not only to know: say so when that is all there is.
    else if (custAdvice.length > 1 && custAdvice.length < LOW_WORDS.length && custAdvice.every((a) => a.tag === 'Worth doing') && custAdvice.some((a) => /^lowspec-/.test(a.key))) verdict += ' We found ' + LOW_WORDS[custAdvice.length] + ' things worth doing in future; see Advisories.';
    else if (custAdvice.length > 1) verdict += ' We found ' + custAdvice.length + ' things worth knowing about; see Advisories.';

    // ---- partial ----
    const pIn = isObj(d.partial) ? d.partial : {};
    const rp = rec && isObj(rec.partial) ? rec.partial : {};
    const partial = {
      before: [...new Set(arr(rp.before).map(String))],
      after: [...new Set(arr(rp.after).concat(arr(pIn.failed)).map(String))],
      skipped: [...new Set(arr(rp.skipped).concat(arr(pIn.skipped)).map(String))],
    };
    partial.any = !!(partial.before.length || partial.after.length || partial.skipped.length);
    // Only readings from the start were missed: say that, not "today".
    partial.text = partial.after.length || partial.skipped.length
      ? 'Some readings could not be taken today, so they are left out of this report.'
      : 'Some readings from when it came in could not be taken, so they are left out of this report.';

    // ---- health now ----
    const health = [];
    const comp = isObj(live.computer) ? live.computer : {};
    const bios = isObj(live.bios) ? live.bios : {};
    {
      const name = text([comp.manufacturer, comp.model].filter(Boolean).join(' '), 100);
      const cpu = tidyCpu(live.cpu);
      const parts = [name, cpu, isNum(ram.gb) ? Math.round(ram.gb) + ' GB memory' : ''].filter(Boolean);
      if (parts.length) health.push({ k: 'Computer', v: parts.join(' · ') });
    }
    { const w = text([os.name, os.displayVersion].filter(Boolean).join(' '), 80); if (w) health.push({ k: 'Windows', v: w }); }
    allDrives.slice(0, 6).forEach((x, i) => {
      const v = [(text([x.model, sizeStr(x.sizeGB)].filter(Boolean).join(' '), 80) || 'Drive') + (x.ext ? ' (USB drive)' : ''), isNum(x.health) ? x.health + '% health' : '', isNum(x.temp) && x.temp > 0 ? x.temp + ' °C' : ''].filter(Boolean).join(' · ');
      health.push({ k: i === 0 ? 'Storage' : '', v, pill: drivePill(x.health) });
    });
    if (bat) {
      const v = isNum(bat.health) ? bat.health + '% of original capacity' : 'Could not be measured on this laptop';
      health.push({ k: 'Battery', v: v + (bat.text ? '. ' + text(bat.text, 300) : ''), pill: bat.word ? { cls: ['good', 'warn', 'bad'].includes(bat.cls) ? bat.cls : 'warn', text: text(bat.word, 30) } : null });
    }
    if (isObj(live.crash)) {
      const n = isNum(live.crash.recent) && live.crash.recent ? live.crash.recent : (isNum(live.crash.events) ? live.crash.events : 0);
      health.push(n ? { k: 'Stability', v: plural(n, 'crash', 'crashes') + ' in the last 30 days', pill: { cls: 'warn', text: 'Monitor' } } : { k: 'Stability', v: 'No crashes in the last 30 days', pill: { cls: 'good', text: 'Good' } });
    }
    // What Device Manager shows now (0.85.5): a problem still showing is
    // outstanding, whatever was tried.
    if (devicesNow && isNum(devicesNow.problems)) {
      const n = devicesNow.problems;
      health.push(n > 0
        ? { k: 'Devices', v: 'Outstanding: ' + plural(n, 'device') + ' still ' + (n === 1 ? 'shows' : 'show') + ' a driver problem in Windows Device Manager', pill: { cls: 'warn', text: 'Check' } }
        : { k: 'Devices', v: 'All hardware is installed correctly with no driver problems', pill: { cls: 'good', text: 'Good' } });
    }
    {
      const parts = [];
      const sb = typeof bios.secureBoot === 'boolean' ? bios.secureBoot : null;
      const tpm = typeof bios.tpm === 'boolean' ? bios.tpm : null;
      if (sb != null) parts.push('Secure Boot ' + (sb ? 'on' : 'off'));
      if (tpm != null) parts.push(tpm ? 'TPM ' + (text(bios.tpmVersion, 10) || 'present') : 'TPM not found');
      let avTxt = '';
      if (done('emsisoft')) avTxt = emsiHad ? 'Emsisoft running' : 'Emsisoft set up';
      else if (avNow && avNow.state === 'on') avTxt = text(avNow.name, 60) || 'Antivirus on';
      else if (avNow && avNow.state === 'off') avTxt = 'No antivirus running';
      if (avTxt) parts.push(avTxt);
      if (parts.length) {
        const good = sb !== false && tpm !== false && !(avNow && avNow.state === 'off');
        health.push({ k: 'Security', v: parts.join(' · '), pill: good ? { cls: 'good', text: 'Good' } : { cls: 'warn', text: 'Check' } });
      }
    }
    if (!rows.some((r) => r.key === 'privacy')) {
      const p = isObj(live.privacy) ? live.privacy : cur.privacy;
      const pct = privacyPct(p);
      // Rated on the settings recommended for this job (TMPrivacy.rate), so say so.
      if (pct != null) health.push({ k: 'Privacy', v: pct + '% · ' + privacyBand(pct) + ' (' + p.priv + ' of the ' + p.total + ' settings we recommend are private)' });
    }
    const intake = isObj(d.intake) ? d.intake : null;
    let intakeNote = '';
    if (intake) {
      const items = arr(intake.items).filter(isObj);
      const cond = items.filter((i) => i.state === 'issue' && INTAKE_ISSUE[i.id]).map((i) => INTAKE_ISSUE[i.id] + (text(i.note, 120) ? ': ' + text(i.note, 120) : ''));
      const v = cond.join('; ').slice(0, 300);
      if (v) health.push({ k: 'Condition when received', v });
      const got = items.filter((i) => i.state === 'ok' && (i.id === 'adapter' || i.id === 'accessories')).map((i) => (i.id === 'adapter' ? 'charger' : 'other accessories'));
      if (got.length) health.push({ k: 'Items received', v: cap(listJoin(got)) });
      intakeNote = text(intake.note, 300);
      // 0.85.5: intake said a backup was required before work, but the job's
      // backup step was skipped, not done, or left out ("Customer's files on
      // it: No"). Technician copy only; it was in the old job summary.
      const bkStep = jid === 'repair' || jid === 'virus' || jid === 'reinstall' ? 'backup' : jid === 'data' ? 'copy' : '';
      if (bkStep && items.some((i) => i.id === 'backup' && i.state === 'ok')) {
        const s = stepOf(bkStep);
        const lead = 'The intake checklist says a backup was required before work, but ';
        if (!s || !inJob(bkStep)) techNotes.push(lead + 'the backup step was left out (Customer’s files on it: No).');
        else if (s.st === 'skip') techNotes.push(lead + 'the backup step was skipped.');
        else if (s.st !== 'done') techNotes.push(lead + 'the backup step is not done.');
      }
    }
    if (text(comp.serial, 40)) health.push({ k: 'Serial number', v: text(comp.serial, 40) });

    // ---- technician: job steps ----
    const firstNames = (list, n) => { const l = arr(list).map((x) => text(x, 80)).filter(Boolean); return l.slice(0, n).join(', ') + (l.length > n ? ', and ' + (l.length - n) + ' more' : ''); };
    const techSteps = [];
    for (const s of steps) {
      let detail = '';
      switch (s.id) {
        case 'updates': {
          const bits = [];
          if (U > 0) bits.push(U + ' installed');
          if (cmp.updates && isNum(cmp.updates.pending)) bits.push(cmp.updates.pending ? cmp.updates.pending + ' still waiting' : 'none waiting');
          if (cmp.updates && cmp.updates.reboot === false && (U > 0 || rebootBefore)) bits.push('restart done');
          if (cmp.updates && cmp.updates.reboot === true) bits.push('restart still needed');
          detail = bits.join(', ');
          break;
        }
        case 'debloat': case 'debloatask':
          if (deb.n > 0) detail = deb.n + ' removed' + (arr(deb.names).length ? ': ' + firstNames(deb.names, 8) : '') + (deb.failed ? ', ' + deb.failed + ' failed' : '');
          break;
        case 'privacy':
          if (privN) detail = privN + ' applied (' + firstNames(arr(priv.items).map((i) => i.name || i.id), 3) + ')' + (priv.failed ? ', ' + priv.failed + ' failed' : '');
          if (priv.restorePoint) detail += (detail ? ' · ' : '') + 'restore point made';
          break;
        case 'startup':
          if (offN) detail = offN + ' switched off: ' + firstNames(sup.off, 6);
          if (arr(sup.on).length) detail += (detail ? ' · ' : '') + 'switched back on: ' + firstNames(sup.on, 4);
          break;
        case 'drivers':
          if (D) detail = plural(D, 'driver update') + ' installed';
          break;
        case 'newdrive':
          if (s.st === 'done') detail = (bD ? 'old ' + healthStr(bD.health) : 'old drive') + ' → new' + (aD && isNum(aD.health) ? ' ' + aD.health + '%' : '') + (driveIdChanged ? ' · drive identity changed' : '') + ' · ticked by hand';
          else if (driveIdChanged) detail = 'The system drive changed, but this step was not ticked';
          break;
        case 'newbattery':
          if (s.st === 'done') detail = (bB ? 'old ' + (isNum(bB.health) ? bB.health + '%' : 'health unknown') : 'old battery') + ' → new' + (aB && isNum(aB.health) ? ' ' + aB.health + '%' : '') + (batIdChanged ? ' · battery identity changed' : '') + ' · ticked by hand';
          else if (batIdChanged) detail = 'The battery changed, but this step was not ticked';
          break;
        case 'partrec':
          // The part's name is known only in the session it was chosen in (never on the stick).
          if (s.st === 'done' && isObj(d.part) && text(d.part.name, 120)) detail = text(d.part.name, 120);
          break;
        case 'emsisoft':
          if (s.st !== 'done' && flags.emsisoft) detail = 'Install links made; not confirmed installed';
          break;
        case 'agent':
          if (s.st !== 'done' && flags.agent) detail = 'Agent installed';
          break;
        case 'cleanup':
          if (cleanupMb > 0) detail = (cleanupMb >= 1000 ? Math.round(cleanupMb / 100) / 10 + ' GB' : Math.round(cleanupMb) + ' MB') + ' freed';
          break;
        case 'backup': case 'copy':
          if (held) detail = (held.stage === 'image' ? 'Drive image' : 'Files') + ' on the NAS, taken ' + isoDay(held.takenAt) + ', delete by ' + isoDay(held.deleteAfter);
          break;
        default:
      }
      if (!detail && s.note) detail = s.note;
      else if (s.note && !detail.includes(s.note)) detail += ' · ' + s.note;
      techSteps.push({ title: s.title || s.id, st: s.st, detail, when: s.at ? whenStr(s.at) : '' });
    }
    for (const r of repairs) {
      const ow = REPAIR_OUTCOME_WORDS[r.o];
      techSteps.push({ title: 'Repair: ' + (REPAIR_NAMES[r.a] || String(r.a)), st: r.ok ? 'done' : 'fail', detail: ow || (r.ok ? 'Completed' : 'Finished' + (Number.isInteger(r.x) ? ' (exit ' + r.x + ')' : '')), when: r.at ? whenStr(r.at) : '' });
    }

    // ---- technician: extra detail ----
    const extra = [];
    {
      const b = text([bios.vendor, bios.version, bios.date, bios.firmware ? String(bios.firmware).toUpperCase() : ''].filter(Boolean).join(' · '), 160);
      if (b) extra.push({ k: 'BIOS', v: b });
    }
    if (isObj(live.net)) {
      const w = arr(live.net.warnings).map((x) => text(x, 100)).filter(Boolean);
      const v = [text(live.net.ipv4, 60), live.net.gateway ? 'gateway ' + text(live.net.gateway, 60) : '', w.length ? plural(w.length, 'problem') + ': ' + w.join('; ') : 'no problems found'].filter(Boolean).join(' · ');
      extra.push({ k: 'Network', v });
    }
    if (gpus.length) extra.push({ k: 'Graphics', v: gpus.join(', ') + (dgpu ? '' : ' (built-in only)') });
    const startedAt = rec && isNum(rec.startedAt) && rec.startedAt > 0 ? rec.startedAt : (isNum(d.startedAt) && d.startedAt > 0 ? d.startedAt : 0);
    const finishedAt = rec && isNum(rec.finishedAt) && rec.finishedAt > 0 ? rec.finishedAt : 0;
    if (startedAt) extra.push({ k: 'Time on job', v: whenStr(startedAt) + ' to ' + (finishedAt ? whenStr(finishedAt) : whenStr(now) + ' (not finished yet)') });
    const technician = text(d.technician, 60);
    if (technician) extra.push({ k: 'Technician', v: technician });
    if (before) {
      const s = before.src === 'launch' ? 'taken at app launch' : before.src === 'start' ? 'taken at job start' : 'taken';
      extra.push({ k: 'Before readings', v: s + (before.at ? ' ' + whenStr(before.at) : '') });
    } else if (rec) extra.push({ k: 'Before readings', v: 'not taken' });
    if (scanBefore || scanAfter) {
      const sf = (x) => x.score + '/100, ' + plural(x.critical || 0, 'critical') + ', ' + plural(x.warning || 0, 'warning');
      const cats = scanNow && isObj(scanNow.cats) ? Object.keys(scanNow.cats).map((k) => k + ' ' + scanNow.cats[k]).join(', ') : '';
      extra.push({ k: 'Issue Scan', v: (scanBefore ? sf(scanBefore) + (scanBefore.late ? ' (run after work had started)' : '') : 'not run at the start') + (scanAfter ? ' → ' + sf(scanAfter) : '') + (cats ? ' · ' + cats : '') });
    } else if (isObj(live.scan)) extra.push({ k: 'Issue Scan', v: live.scan.score + '/100, ' + plural(live.scan.critical || 0, 'critical') + ', ' + plural(live.scan.warning || 0, 'warning') + ' (last scan, not part of a job)' });
    if (rec) extra.push({ k: 'Restore point', v: priv.restorePoint || repairs.some((r) => r.a === 'restorepoint' && r.ok) ? 'made' : 'not made by the app' });
    {
      let v;
      if (!rec) v = d.ticketNumber ? 'none for this ticket on this stick' : 'none: no ticket loaded';
      else if (rec.memoryOnly) v = 'not kept: no ticket was loaded, so it lasts until the app closes';
      else v = 'kept with ticket #' + text(d.ticketNumber || rec.ticketNumber, 12) + ' until ' + dayStr((rec.finishedAt || rec.updatedAt || now) + KEEP_DAYS * DAY);
      extra.push({ k: 'Job record', v });
    }
    if (held) extra.push({ k: 'Backup held', v: (held.stage === 'image' ? 'drive image' : 'files') + ', taken ' + isoDay(held.takenAt) + ', delete by ' + isoDay(held.deleteAfter) });
    // On screen only: the checklist's intake notes box invites "passwords
    // left", so this note never goes in the private Syncro note.
    if (intakeNote) extra.push({ k: 'Intake note', v: intakeNote, screenOnly: true });
    if (temps) extra.push({ k: 'Temperatures', v: temps.tech });
    if (qc.note) extra.push({ k: 'QC note', v: qc.note });
    // Low-spec PC: the engine's one line of counts and figures, as it wrote it.
    if (low.syncroNote) extra.push({ k: 'Low-spec PC', v: low.syncroNote });
    if (partial.any) {
      const parts = [];
      if (partial.before.length) parts.push('before: ' + partial.before.join(', '));
      if (partial.after.length) parts.push('after: ' + partial.after.join(', '));
      if (partial.skipped.length) parts.push('skipped: ' + partial.skipped.join(', '));
      extra.push({ k: 'Not read', v: parts.join(' · ') });
    }

    const brandIn = isObj(d.branding) ? d.branding : {};
    const contact = isObj(brandIn.contact) ? brandIn.contact : {};
    const brand = {
      name: text(brandIn.name, 80) || 'Technical Merritt Computer Services',
      logo: typeof brandIn.logo === 'string' && LOGO_DATA_RE.test(brandIn.logo) ? brandIn.logo : '',
      phone: text(contact.phone, 40), email: text(contact.email, 80), website: text(contact.website, 80),
    };

    return {
      now, brand, job, title: titleFor(job), subtitle: job ? job.name : 'PC health summary',
      customer: text(d.customer, 80), ticketNumber: /^\d{1,12}$/.test(String(d.ticketNumber || '')) ? String(d.ticketNumber) : '',
      technician, dates: dateRange(startedAt, finishedAt || now),
      verdict, warn, partial, did, note, rows, rowsNote, allRows, advice, custAdvice, techNotes, health, qc, techSteps, extra,
      driveReplaced, batReplaced, temps: temps && temps.cust ? temps.cust : null,
    };
  }

  // ---------- rendering ----------
  const pill = (p) => (p ? ' <span class="rep-pill rep-pill--' + esc(p.cls) + '">' + esc(p.text) + '</span>' : '');
  function head(m) {
    const brand = m.brand.logo
      ? '<img src="' + esc(m.brand.logo) + '" alt="' + esc(m.brand.name) + '">'
      : '<span class="rep-brand">' + esc(m.brand.name) + '</span>';
    const meta = [];
    if (m.customer) meta.push(['Customer', m.customer]);
    if (m.ticketNumber) meta.push(['Ticket', '#' + m.ticketNumber]);
    meta.push(['Work carried out', m.dates]);
    if (m.technician) meta.push(['Technician', m.technician]);
    return '<div class="rep-head">' + brand + '<div class="rep-title"><h2>' + esc(m.title || 'Service Report') + '</h2><span>' + esc(m.subtitle) + '</span></div></div>'
      + '<div class="rep-meta">' + meta.map(([k, v]) => '<div><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>'
      + '<p class="rep-verdict' + (m.warn ? ' rep-verdict--warn' : '') + '">' + esc(m.verdict) + '</p>'
      + (m.partial.any ? '<p class="rep-partial">' + esc(m.partial.text) + '</p>' : '');
  }
  function sec(title, inner) { return '<div class="rep-sec"><h3>' + esc(title) + '</h3>' + inner + '</div>'; }
  function kv(list) { return '<div class="rep-kv">' + list.map((r) => '<div class="rep-k">' + esc(r.k) + '</div><div>' + esc(r.v) + pill(r.pill) + '</div>').join('') + '</div>'; }
  function foot(m) {
    const left = [m.brand.name, m.brand.phone, m.brand.email, m.brand.website].filter(Boolean).join(' · ');
    return '<div class="rep-foot"><span>' + esc(left) + '</span><span>Prepared with TM Toolset · ' + esc(dayStr(m.now)) + '</span></div>';
  }
  function healthAndQc(m, tech) {
    let h = '';
    if (m.health.length) h += sec('Health now', kv(m.health));
    if (!tech && m.temps) h += sec('Temperatures', '<p>' + esc(m.temps.text) + '</p><p class="rep-note">' + esc(m.temps.note) + '</p>');
    if (!tech) {
      if (m.qc.ticks.length || m.qc.issues.length) {
        h += sec('Quality checks', (m.qc.ticks.length ? '<div class="rep-qc">' + m.qc.ticks.map((t) => '<span>' + esc(t) + '</span>').join('') + '</div>' : '')
          + m.qc.issues.map((i) => '<p><span class="rep-pill rep-pill--warn">Needs attention</span> ' + esc(i.label) + (i.note ? ': ' + esc(i.note) : '') + '</p>').join(''));
      }
    } else if (m.qc.tech.length) {
      h += sec('Quality checks (full)', '<div class="rep-dtw"><table class="rep-dt"><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody>'
        + m.qc.tech.map((q) => {
          const p = q.state === 'ok' ? (q.contra ? { cls: 'warn', text: 'Ticked' } : { cls: 'good', text: 'OK' }) : q.state === 'issue' ? { cls: 'bad', text: 'Issue' } : { cls: '', text: 'N/A' };
          const detail = q.contra ? 'Ticked, but the check found: ' + q.contra : q.note;
          return '<tr class="rep-techrow"><td>' + esc(q.label) + '</td><td>' + pill(p).trim() + (detail ? ' ' + esc(detail) : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>');
    }
    return h;
  }
  function customerHtml(m) {
    let h = '<div class="rep-doc">' + head(m);
    if (m.did.length || m.note) {
      h += sec('What we did', (m.did.length ? '<ul class="rep-did">' + m.did.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>' : '')
        + (m.note ? '<p>Note from your technician: ' + esc(m.note) + '</p>' : ''));
    }
    if (m.rows.length) {
      h += sec('Before and after', '<div class="rep-dtw"><table class="rep-dt"><thead><tr><th>Check</th><th>When it came in</th><th><span class="rep-sr">Change</span></th><th>Now</th></tr></thead><tbody>'
        + m.rows.map((r) => '<tr><td>' + esc(r.label) + '</td><td>' + esc(r.before) + '</td><td class="rep-ar" aria-hidden="true">→</td><td>' + esc(r.now) + '</td></tr>').join('') + '</tbody></table></div>'
        + (m.rowsNote ? '<p class="rep-note">' + esc(m.rowsNote) + '</p>' : ''));
    }
    if (m.custAdvice.length) {
      const anyBad = m.custAdvice.some((a) => a.sev === 3);
      h += sec(anyBad ? 'Advisories' : 'Advisories: not urgent, worth knowing', '<div class="rep-adv">'
        + m.custAdvice.map((a) => '<div><span class="rep-pill rep-pill--' + esc(a.cls) + '">' + esc(a.tag) + '</span><div><b>' + esc(a.title) + '</b><small>' + esc(a.body) + '</small></div></div>').join('') + '</div>');
    }
    h += healthAndQc(m, false);
    return h + foot(m) + '</div>';
  }
  function technicianHtml(m) {
    let h = '<div class="rep-doc">' + head(m);
    if (m.techSteps.length) {
      h += sec('Job steps', '<div class="rep-dtw"><table class="rep-dt"><thead><tr><th>Step</th><th>Result</th><th>When</th></tr></thead><tbody>'
        + m.techSteps.map((s) => {
          const p = s.st === 'done' ? { cls: 'good', text: 'Done' } : s.st === 'skip' ? { cls: '', text: 'Skipped' } : s.st === 'fail' ? { cls: 'warn', text: 'Problem' } : { cls: 'warn', text: 'Not done' };
          return '<tr class="rep-techrow"><td>' + esc(s.title) + '</td><td>' + pill(p).trim() + (s.detail ? ' ' + esc(s.detail) : '') + '</td><td>' + esc(s.when) + '</td></tr>';
        }).join('') + '</tbody></table></div>');
    }
    if (m.did.length || m.note) {
      h += sec('On the customer’s copy', (m.did.length ? '<ul class="rep-did">' + m.did.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>' : '') + (m.note ? '<p>Note from your technician: ' + esc(m.note) + '</p>' : ''));
    }
    const shown = m.allRows.filter((r) => r.before || r.now);
    if (shown.length) {
      h += sec('Before and after (all readings)', '<div class="rep-dtw"><table class="rep-dt"><thead><tr><th>Check</th><th>Before</th><th>Now</th></tr></thead><tbody>'
        + shown.map((r) => '<tr class="rep-techrow"><td>' + esc(r.label) + '</td><td>' + esc(r.before || 'not read') + (r.srcB ? ' <small>(' + esc(r.srcB) + ')</small>' : '') + '</td><td>' + esc(r.now || 'not read') + (r.srcN ? ' <small>(' + esc(r.srcN) + ')</small>' : '') + '</td></tr>').join('') + '</tbody></table></div>');
    }
    if (m.advice.length || m.techNotes.length) {
      h += sec('Advisories (full detail)', m.advice.map((a) => '<p><span class="rep-pill rep-pill--' + esc(a.cls) + '">' + esc(a.tag) + '</span> ' + esc(a.tech) + '</p>').join('')
        + m.techNotes.map((t) => '<p><span class="rep-pill">Your copy only</span> ' + esc(t) + '</p>').join(''));
    }
    h += healthAndQc(m, true);
    if (m.extra.length) h += sec('Extra detail', kv(m.extra));
    return h + foot(m) + '</div>';
  }
  function buildReport(data, opts) {
    const m = model(data);
    return (opts && opts.audience === 'technician') ? technicianHtml(m) : customerHtml(m);
  }
  function standalone(bodyHtml, title) {
    return PAGE_HEAD
      + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(title || 'Service Report') + '</title><style>body{background:#eef1f5;margin:0;padding:24px;}@media print{body{background:#fff;padding:0;}}' + REPORT_CSS
      + '</style></head><body>' + String(bodyHtml || '') + '</body></html>';
  }
  // Plain HTML for Syncro, which strips classes, styles and images. No customer name.
  function ul(list) { return '<ul>' + list.map((s) => '<li>' + s + '</li>').join('') + '</ul>'; }
  function syncroCustomerHtml(m) {
    let h = '<p><strong>' + esc(m.brand.name) + ' — ' + esc(m.title || 'Service Report') + '</strong><br>' + esc(m.subtitle) + ' · ' + esc(m.dates) + '</p><p>' + esc(m.verdict) + '</p>';
    if (m.partial.any) h += '<p>' + esc(m.partial.text) + '</p>';
    if (m.did.length) h += '<p><strong>What we did</strong></p>' + ul(m.did.map(esc));
    if (m.note) h += '<p>Note from your technician: ' + esc(m.note) + '</p>';
    if (m.rows.length) h += '<p><strong>Before and after</strong></p>' + ul(m.rows.map((r) => esc(r.label) + ': ' + esc(r.before) + ' → ' + esc(r.now))) + (m.rowsNote ? '<p>' + esc(m.rowsNote) + '</p>' : '');
    if (m.custAdvice.length) h += '<p><strong>Advisories</strong></p>' + ul(m.custAdvice.map((a) => '<strong>' + esc(a.tag) + ': ' + esc(a.title) + '.</strong> ' + esc(a.body)));
    if (m.temps) h += '<p><strong>Temperatures</strong></p><p>' + esc(m.temps.text) + ' ' + esc(m.temps.note) + '</p>';
    if (m.qc.ticks.length) h += '<p><strong>Quality checks:</strong> ' + esc(m.qc.ticks.join(', ')) + '.</p>';
    const c = [m.brand.phone, m.brand.email, m.brand.website].filter(Boolean).join(' · ');
    if (c) h += '<p>' + esc(m.brand.name) + ' · ' + esc(c) + '</p>';
    return h;
  }
  function syncroTechHtml(m, opts) {
    let h = '<p><strong>TM Toolset — ' + esc(m.subtitle) + ' (technician copy)</strong><br>' + esc(m.dates) + (m.technician ? ' · ' + esc(m.technician) : '') + '</p><p>' + esc(m.verdict) + '</p>';
    if (m.techSteps.length) h += '<p><strong>Job steps</strong></p>' + ul(m.techSteps.map((s) => esc(s.title) + ': ' + esc(s.st === 'done' ? 'Done' : s.st === 'skip' ? 'Skipped' : s.st === 'fail' ? 'Problem' : 'Not done') + (s.detail ? ' — ' + esc(s.detail) : '') + (s.when ? ' (' + esc(s.when) + ')' : '')));
    const shown = m.allRows.filter((r) => r.before || r.now);
    if (shown.length) h += '<p><strong>Before and after</strong></p>' + ul(shown.map((r) => esc(r.label) + ': ' + esc(r.before || 'not read') + ' → ' + esc(r.now || 'not read')));
    if (m.advice.length || m.techNotes.length) h += '<p><strong>Advisories (full detail)</strong></p>' + ul(m.advice.map((a) => '<strong>' + esc(a.tag) + ':</strong> ' + esc(a.tech)).concat(m.techNotes.map(esc)));
    const qcBad = m.qc.tech.filter((q) => q.contra || q.state === 'issue');
    if (qcBad.length) h += '<p><strong>Quality checks to look at</strong></p>' + ul(qcBad.map((q) => esc(q.label) + ': ' + esc(q.contra ? 'Ticked, but the check found: ' + q.contra : 'Issue' + (q.note ? ' — ' + q.note : ''))));
    const extra = m.extra.filter((r) => !r.screenOnly);
    if (extra.length) h += '<p><strong>Extra detail</strong></p>' + ul(extra.map((r) => esc(r.k) + ': ' + esc(r.v)));
    h += (opts && opts.privateOnly) ? '<p>Only this private note was posted; the customer’s summary was not.</p>' : '<p>The customer’s summary is posted as a separate public comment.</p>';
    return h;
  }

  const api = {
    model, buildReport, customerHtml, technicianHtml, standalone, syncroCustomerHtml, syncroTechHtml, lowSpecFacts,
    titleFor, REPORT_CSS, REPORT_CSP, PAGE_HEAD, LOGO_DATA_RE, ADVICE, SENTENCES, QC_CUSTOMER, privacyBand, esc, dateRange, isoDay,
  };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TMReportBuild = Object.freeze(api);
})();
