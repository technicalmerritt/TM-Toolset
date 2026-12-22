'use strict';

// Pure evaluation layer: takes the raw data object produced by collect.ps1 and
// returns scored, categorised findings. No I/O here so it is easily testable.

const win11 = require('./win11');

const SEVERITY_WEIGHT = { critical: 22, warning: 9, info: 0, ok: 0 };
// SSD wear by Windows' own counter, in Drive Health's bands (renderer/drive-verdict.js,
// which also reads the drive itself and so can show more wear): health is
// 100 minus wear, below 85% is "Caution" and below 55% is "Failing". So more
// than 15% worn is Caution and more than 45% worn is Failing.
const WEAR_CAUTION = 16;
const WEAR_FAILING = 46;

function num(v, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// PowerShell ConvertTo-Json serialises a single-item list as a bare object,
// not a one-element array. Coerce anything we intend to iterate into an array.
function arr(v) {
  return Array.isArray(v) ? v : v == null ? [] : [v];
}

// `now` (milliseconds) is only passed by tests; the app always uses the real clock.
function evaluate(d, now) {
  d = d || {};
  now = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const findings = [];
  const add = (severity, category, title, summary, opts = {}) => {
    const f = {
      severity,
      category,
      title,
      summary,
      detail: opts.detail || '',
      recommendation: opts.recommendation || '',
      explain: opts.explain || '',
      actions: Array.isArray(opts.actions) ? opts.actions : [],
      links: Array.isArray(opts.links) ? opts.links : [],
    };
    findings.push(f);
    return f;
  };

  const sys = d.system || {};

  // ---------- System / OS lifecycle ----------
  // Works out once whether this Windows release still gets security updates; the
  // "updates look stalled" rule further down reuses the answer.
  const build = num(sys.buildNumber);
  const caption = sys.caption || 'Windows';
  const osLine = `${caption}${sys.displayVersion ? ' ' + sys.displayVersion : ''} (build ${build})`;
  const LIFECYCLE_LINK = { label: 'Windows support dates (Microsoft)', url: 'https://learn.microsoft.com/lifecycle/products/' };
  const WIN11_LINK = { label: 'Windows 11 & requirements', url: 'https://www.microsoft.com/windows/windows-11' };
  let outOfSupport = false;
  let lifecycleFinding = null;
  if (build <= 0 || /server/i.test(caption)) {
    // Build not read, or Windows Server: it has its own support dates, and the
    // Home/Pro rules below would give a wrong answer for it.
  } else if (/LTS[CB]/i.test(caption)) {
    add('info', 'System', 'Long-term servicing edition of Windows', `${osLine}. LTSC and LTSB editions keep their own, longer support dates, so the usual Windows 10 and Windows 11 end dates do not apply.`, {
      recommendation: 'Check Microsoft’s support dates for this exact edition before advising an upgrade.',
      links: [LIFECYCLE_LINK],
    });
  } else if (build < 10240) {
    const old = build >= 9600 ? 'Windows 8.1' : build >= 9200 ? 'Windows 8' : build >= 7600 ? 'Windows 7' : 'This version of Windows';
    outOfSupport = true;
    lifecycleFinding = add('warning', 'System', `${old} — past end of support`, `${caption} (build ${build}). Microsoft stopped security updates for it years ago, and current browsers and antivirus programs no longer support it either.`, {
      recommendation: 'It cannot be upgraded in place to Windows 11. Plan a replacement PC, or a clean install of a supported Windows if the hardware is good enough.',
      explain: 'Without security updates, newly discovered vulnerabilities on this PC stay unpatched. Tell the customer, so that what to do next is their informed decision.',
      links: [WIN11_LINK],
    });
  } else if (build < 22000) {
    const ready = win11Readiness(d);
    outOfSupport = true;
    // Extended Security Updates only cover 22H2 (build 19045). The home programme ends
    // on 12 October 2027; organisations can buy cover until 10 October 2028 (Microsoft's
    // pages, read December 2026). The scan cannot see whether this PC is enrolled.
    const is22H2 = build === 19045;
    const org = /enterprise|education/i.test(caption) && !/pro\s+education/i.test(caption);
    const esu = !is22H2
      ? 'This version of Windows 10 is too old for Extended Security Updates, so it gets no security updates.'
      : org
        ? 'It still gets security updates only if an organisation has bought Extended Security Updates for it (until 10 October 2028 at the latest), and this scan cannot tell whether it has.'
        : 'It still gets security updates until 12 October 2027 only if it is enrolled in Extended Security Updates, and this scan cannot tell whether it is. Settings, Update & Security, Windows Update shows it.';
    lifecycleFinding = add(
      'warning',
      'System',
      'Windows 10 — past end of support',
      `${caption} (build ${build}). Microsoft ended free support for Windows 10 on 14 October 2025. ${esu}`,
      {
        recommendation: ready.advice,
        explain:
          'Without security updates, newly discovered vulnerabilities on this PC stay unpatched. The lasting choices are to upgrade to Windows 11 if the hardware qualifies (free), or to replace the PC. Extended Security Updates only buy time, and only on Windows 10 version 22H2. Tell the customer, so that it is their informed decision.',
        detail: ready.detail,
        actions: [{ label: 'Check for updates', token: 'windows-update' }],
        links: [WIN11_LINK],
      }
    );
  } else {
    const rel = win11Release(build);
    if (!rel) {
      // Not a release this version of the app knows about (usually a newer one).
      add('ok', 'System', 'Windows 11', `${osLine}.`);
    } else {
      // Enterprise and Education editions are patched for a year longer than Home and Pro
      // ("Pro Education" follows the Pro dates).
      const end = /enterprise|education/i.test(caption) && !/pro\s+education/i.test(caption) ? rel.endLong : rel.end;
      if (now > Date.parse(end + 'T23:59:59Z')) {
        outOfSupport = true;
        lifecycleFinding = add('warning', 'System', `Windows 11 ${rel.name} — past end of support`, `${osLine}. Microsoft stopped security updates for this release of Windows 11 on ${ukDate(end)}.`, {
          recommendation: 'Install the current Windows 11 feature update from Windows Update (it is free). If Windows Update does not offer it, check that the PC still meets the Windows 11 requirements.',
          explain:
            'Each yearly release of Windows 11 only gets security updates for about two years (three for Enterprise and Education). After that the PC gets no more fixes until it moves to a newer release, which is a normal, free update.',
          actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
          links: [LIFECYCLE_LINK],
        });
      } else {
        add('ok', 'System', 'Windows 11', `${osLine} — a supported release (security updates until ${ukDate(end)}).`);
      }
    }
  }

  if (sys.isAdmin === false) {
    add('info', 'System', 'Scan ran without administrator rights', 'Some checks (BitLocker, TPM, Secure Boot, parts of the event log) may be incomplete.', {
      recommendation: 'Re-run the scanner as administrator for a full picture.',
    });
  }

  if (sys.tpmPresent === false) {
    add('info', 'Hardware', 'No TPM detected', 'No Trusted Platform Module was found. TPM 2.0 is required for Windows 11 and for BitLocker without a password.', {
      recommendation: 'Check whether a firmware TPM (Intel PTT / AMD fTPM) can be enabled in BIOS.',
    });
  }

  // ---------- Pending reboot ----------
  if (d.pendingReboot === true) {
    add('warning', 'Maintenance', 'Reboot pending', 'Windows is waiting on a restart to finish applying updates or file changes. This can cause odd behaviour and failed installs until it is done.', {
      recommendation: 'Restart the PC.',
    });
  }

  // ---------- Storage: free space ----------
  // The collector does not say which volume Windows runs from, so C: is treated
  // as the system drive. Only the system drive can be "critical": Windows itself
  // is not affected when a data drive fills up.
  for (const v of arr(d.volumes)) {
    if (!v) continue;
    const pct = num(v.freePct);
    const freeGB = num(v.freeGB);
    const sizeGB = num(v.sizeGB);
    const label = `${v.drive}${v.label ? ' (' + v.label + ')' : ''}`;
    const isSystem = String(v.drive || '').toUpperCase() === 'C:';
    if (sizeGB <= 0) {
      // Windows gives no size for a volume it cannot open, e.g. a locked BitLocker drive.
      add('info', 'Storage', `Could not read ${label}`, 'Windows reported no size for this drive, so its free space could not be checked. It is usually locked by BitLocker, or unreadable.', {
        recommendation: 'Unlock the drive (or check it in Disk Management), then scan again.',
      });
      continue;
    }
    // Recovery and maker-tools partitions, and other small volumes, are full by design.
    if (!isSystem && (sizeGB < 32 || /(^|[^a-z])(recovery|hp_tools|winre|restore|esp|oem)([^a-z]|$)/i.test(String(v.label || '')))) continue;
    if (isSystem && (pct < 7 || freeGB < 10)) {
      add('critical', 'Storage', `Very low disk space on ${label}`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%). Windows can become unstable below ~10% free.`, {
        recommendation: 'Free space now: Disk Cleanup, uninstall unused apps, empty the Recycle Bin, and move large files off this drive.',
        explain:
          'Windows needs headroom for updates, temp files and virtual memory. When the system drive fills up, updates fail, apps crash and everything slows down. Biggest quick wins are usually the Downloads folder, old Windows Update files (Disk Cleanup → "Clean up system files"), and large media files that can move to another drive or external storage.',
        actions: [
          { label: 'Disk Cleanup', token: 'disk-cleanup' },
          { label: 'Storage settings', token: 'storage-settings' },
          { label: 'Uninstall programs', token: 'programs' },
        ],
      });
    } else if (isSystem && pct < 15) {
      add('warning', 'Storage', `Low disk space on ${label}`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%).`, {
        recommendation: 'Clear space soon to keep performance and updates healthy.',
      });
    } else if (!isSystem && pct < 7) {
      add('warning', 'Storage', `${label} is nearly full`, `${freeGB} GB free of ${v.sizeGB} GB (${pct}%).`, {
        recommendation: 'Move or delete files on this drive if more room is needed. A full data drive does not make Windows unstable, but saving or backing up to it will start to fail.',
        actions: [{ label: 'Storage settings', token: 'storage-settings' }],
      });
    }
  }

  // ---------- Storage: TRIM on SSDs ----------
  // lastRun is the "Last run" date from Defragment and Optimize Drives (collect.ps1).
  // Windows' weekly maintenance normally TRIMs every SSD, so a month without a run
  // means maintenance isn't getting the chance (PC never idle, task off, TRIM off).
  const opt = d.optimise;
  if (opt && typeof opt === 'object') {
    const ssds = arr(opt.volumes).filter((v) => v && v.media === 'SSD' && v.drive);
    const optActions = [{ label: 'Open Optimize Drives', token: 'optimize-drives' }];
    const trimExplain =
      'TRIM tells an SSD which blocks Windows no longer uses, so the drive can clear them in the background. Without it, writes slowly get slower and the drive wears a little faster. Windows normally does this by itself once a week during automatic maintenance; TM Toolset → Drive Health can run it now.';
    if (ssds.length && opt.trimOn === false) {
      add('warning', 'Storage', 'TRIM is turned off', 'Windows is set not to send TRIM to drives (DisableDeleteNotify = 1), so SSDs are never told which space is free.', {
        recommendation: 'Turn TRIM back on: TM Toolset → Drive Health → "Turn TRIM back on", or as administrator run: fsutil behavior set DisableDeleteNotify 0',
        explain: trimExplain,
      });
    }
    if (ssds.length && opt.taskEnabled === false) {
      add('warning', 'Maintenance', 'Weekly drive optimisation is turned off', 'The Windows "ScheduledDefrag" task is disabled, so SSDs are not trimmed automatically.', {
        recommendation: 'Turn the task back on: TM Toolset → Drive Health, or Optimize Drives → Change settings → "Run on a schedule".',
        explain: trimExplain,
        actions: optActions,
      });
    }
    for (const v of ssds) {
      // With TRIM off, the optimiser's date says nothing about TRIM: the warning above covers it.
      if (opt.trimOn === false) break;
      const t = v.lastRun ? Date.parse(v.lastRun) : NaN;
      const days = Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : null;
      if (days == null) {
        add('info', 'Storage', `No record of TRIM on ${v.drive}`, `Defragment and Optimize Drives has no "Last run" date for this SSD, so Windows may never have optimised it.`, {
          recommendation: 'Run Optimise now (TRIM) in TM Toolset → Drive Health, then check the weekly task is on.',
          explain: trimExplain,
          actions: optActions,
        });
      } else if (days > 30) {
        add('warning', 'Storage', `${v.drive} not trimmed for ${days} days`, `Windows last optimised this SSD ${days} days ago. Weekly maintenance should do it every 7 days.`, {
          recommendation: 'Run Optimise now (TRIM) in TM Toolset → Drive Health. If it keeps happening, check the weekly task is on and the PC is left on and idle sometimes so maintenance can run.',
          explain: trimExplain,
          actions: optActions,
        });
      } else {
        add('ok', 'Storage', `${v.drive} TRIM up to date`, `Windows last optimised this SSD ${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'}.`);
      }
    }
  }

  // ---------- Storage: SMART / physical health ----------
  for (const p of arr(d.physicalDisks)) {
    const health = (p.healthStatus || '').toLowerCase();
    if (health === 'unhealthy') {
      add('critical', 'Storage', `Drive health: ${p.friendlyName}`, `Windows reports this ${p.mediaType || 'disk'} as "${p.healthStatus}" (${p.operational || 'unknown'}).`, {
        recommendation: 'Back up this drive immediately and plan a replacement — this is an early-failure warning.',
        detail: diskDetail(p),
      });
    } else {
      // NOTE: only an explicit "Unhealthy"/"Warning" is a fault. Windows reports
      // "Unknown" (or a blank) when it simply can't read the drive's status —
      // routine for USB-bridged, virtual and some RAID disks — so that must NOT
      // raise a critical alert; fall through to the wear/temperature checks.
      if (health === 'warning') {
        add('warning', 'Storage', `Drive health warning: ${p.friendlyName}`, `Windows reports this ${p.mediaType || 'disk'} as "${p.healthStatus}" (${p.operational || 'unknown'}).`, {
          recommendation: 'Back up important data and monitor this drive closely; check the SMART details.',
          detail: diskDetail(p),
        });
      }
      const wear = isHdd(p) ? -1 : num(p.wearPct, -1); // a hard disk has no wear
      if (wear >= WEAR_FAILING) {
        add('warning', 'Storage', `SSD heavily worn: ${p.friendlyName}`, `Windows' own counter says ${wear}% of its rated life is used. Drive Health reads the drive itself, so check it there too.`, {
          recommendation: 'Plan a replacement; back up important data.',
          detail: diskDetail(p),
        });
      } else if (wear >= WEAR_CAUTION) {
        add('info', 'Storage', `SSD wear: ${p.friendlyName}`, `Windows' own counter says ${wear}% of its rated life is used. Keep an eye on it; Drive Health reads the drive itself, so check it there too.`, { detail: diskDetail(p) });
      }
      const temp = num(p.temperatureC, 0);
      if (temp >= 70) {
        add('warning', 'Storage', `Drive running hot: ${p.friendlyName}`, `Reported temperature is ${temp} °C.`, {
          recommendation: 'Check airflow/heatsink; sustained high temps shorten drive life.',
        });
      }
    }
  }

  // ---------- Storage: mechanical system drive (SSD upgrade opportunity) ----------
  for (const p of arr(d.physicalDisks)) {
    if (!p.isSystem) continue;
    // Only flag when Windows clearly reports a mechanical drive. "Unspecified"
    // is left alone — both old SSDs and some SATA disks report it, and a wrong
    // "upgrade your drive" call on a machine that already has an SSD is worse
    // than a miss.
    if (/^hdd$/i.test(String(p.mediaType || ''))) {
      add('warning', 'Storage', 'System drive is a mechanical hard disk', `Windows boots from a spinning hard drive (${p.friendlyName}${p.sizeGB ? ', ' + p.sizeGB + ' GB' : ''}). This is usually the single biggest cause of a slow, laggy PC.`, {
        recommendation: 'Recommend an SSD upgrade (clone the drive over) — the most cost-effective speed boost there is.',
        explain:
          'A mechanical hard drive has moving parts and is dozens of times slower than a solid-state drive for the small, scattered reads Windows does constantly. On an HDD, boot, logins, app launches and updates all crawl no matter how fast the CPU or how much RAM is fitted. Cloning the system onto an SSD typically turns a 2–3 minute boot into 15–20 seconds and makes the whole machine feel new — the best-value upgrade you can offer.',
        detail: diskDetail(p),
      });
    }
  }

  // ---------- SMART failure attributes ----------
  for (const s of arr(d.smart)) {
    const realloc = num(s.reallocatedSectors, 0);
    const pending = num(s.pendingSectors, 0);
    const uncorr = num(s.offlineUncorrectable, 0) + num(s.reportedUncorrectable, 0);
    const poh = num(s.powerOnHours, 0);
    if (pending > 0 || uncorr > 0) {
      add('critical', 'Storage', 'Bad sectors detected (SMART)', `${pending} pending and ${uncorr} uncorrectable sector(s) reported by the drive. These are failing or already-lost sectors.`, {
        recommendation: 'Back up now and replace the drive — pending/uncorrectable sectors mean data is already at risk.',
        explain: 'Pending sectors are ones the drive could not read and is waiting to remap; uncorrectable sectors are already lost. Any non-zero count is a real early-failure sign — do not wait for it to grow.',
        detail: smartDetail(s),
      });
    } else if (realloc >= 10) {
      add('warning', 'Storage', 'Reallocated sectors (SMART)', `${realloc} sectors have been remapped after read/write errors.`, {
        recommendation: 'Keep backups current and monitor — a rising count means replace the drive.',
        detail: smartDetail(s),
      });
    } else if (realloc > 0) {
      add('info', 'Storage', 'A few reallocated sectors (SMART)', `${realloc} reallocated sector(s) — not urgent, but worth watching.`, { detail: smartDetail(s) });
    }
    if (poh >= 43800) {
      add('info', 'Storage', 'High drive age', `About ${Math.round(poh / 8760)} years of power-on time (${poh} hours).`, { detail: smartDetail(s) });
    }
  }

  // ---------- Security ----------
  const sec = d.security || {};
  const avs = arr(sec.avProducts).filter((a) => a && a.name);
  // Multiple *active* real-time AV engines conflict. productState middle nibble 0x1000 = enabled.
  const activeAvs = avs.filter((a) => (num(a.state) & 0x1000) !== 0);
  const isDefender = (a) => /windows defender|microsoft defender/i.test(String(a.name));
  const staleAvs = avs.filter((a) => !isDefender(a) && (num(a.state) & 0x1000) === 0);
  if (activeAvs.length > 1) {
    add('warning', 'Security', 'Multiple active antivirus products', `${activeAvs.map((a) => a.name).join(' + ')} appear to be running real-time protection at once. Two live AV engines fight each other and cause slowdowns and quarantine loops.`, {
      recommendation: 'Keep one real-time AV; fully uninstall the others (leftover trials like Norton/McAfee are common).',
      explain:
        'Two live antivirus engines scanning the same files at the same moment collide — causing slowdowns, files locked in quarantine loops, and sometimes each one disabling the other, leaving the PC less protected than with just one. Decide which to keep, then remove the other with the vendor\'s official removal tool — ordinary Add/Remove Programs often leaves drivers and services behind.',
      actions: [{ label: 'Uninstall programs', token: 'programs' }],
      detail: avs.map((a) => `${a.name} — state 0x${num(a.state).toString(16)} (${(num(a.state) & 0x1000) ? 'active' : 'off'})`).join('\n'),
    });
  } else if (staleAvs.length) {
    // Microsoft Defender is always registered, and reads as "off" whenever another
    // product is in charge. That is normal, so only third-party products count here.
    add('info', 'Security', 'Leftover antivirus registration', `${staleAvs.map((a) => a.name).join(', ')} ${staleAvs.length === 1 ? 'is' : 'are'} registered with Windows Security but not running. Stale registrations (uninstalled or expired trials) can still cause confusing exclusion/behaviour issues.`, {
      recommendation: 'Remove any antivirus the customer no longer uses with the vendor’s official removal tool.',
      detail: avs.map((a) => `${a.name} — state 0x${num(a.state).toString(16)} (${(num(a.state) & 0x1000) ? 'active' : 'off'})`).join('\n'),
    });
  }

  if (sec.defenderRTP === false && activeAvs.length === 0) {
    add('critical', 'Security', 'No real-time antivirus protection', 'Microsoft Defender real-time protection is off and no other active AV was detected.', {
      recommendation: 'Turn Defender real-time protection back on, or confirm a working third-party AV is installed.',
      explain: 'Nothing is actively watching this machine for malware right now. Sometimes malware itself disables protection, so if it will not turn back on, treat the PC as suspect and run an offline scan.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  } else if (sec.defenderRTP === true) {
    add('ok', 'Security', 'Real-time protection active', 'Microsoft Defender real-time protection is enabled.');
  }

  // Only when Defender is the antivirus in use: with another product in charge its
  // definitions stop updating (or read as a huge number), and that is not a fault.
  const sigAge = num(sec.defenderSigAgeDays, -1);
  const defenderInUse = sec.defenderAV !== false && sec.defenderRTP !== false && !activeAvs.some((a) => !isDefender(a));
  if (sigAge >= 7 && sigAge <= 3650 && defenderInUse) {
    add('warning', 'Security', 'Antivirus definitions out of date', `Defender signatures are ${sigAge} days old.`, { recommendation: 'Update definitions (Windows Security → Virus & threat protection → Check for updates).' });
  }

  const fwDisabled = arr(sec.firewallDisabled);
  if (fwDisabled.length) {
    add('warning', 'Security', 'Windows Firewall partly disabled', `Disabled profile(s): ${fwDisabled.join(', ')}.`, {
      recommendation: 'Re-enable the firewall for all network profiles unless a managed firewall is in use.',
      actions: [{ label: 'Firewall settings', token: 'firewall' }],
    });
  }

  if (sec.uac === 0) {
    add('warning', 'Security', 'User Account Control disabled', 'UAC is turned off, which removes an important barrier against silent privilege escalation by malware.', { recommendation: 'Re-enable UAC (default level or higher).' });
  }

  if (sec.activation != null && num(sec.activation, 1) !== 1) {
    add('warning', 'System', 'Windows not activated', 'Windows reports it is not fully licensed/activated.', { recommendation: 'Check the licence / digital entitlement for this machine.' });
  }

  const bl = d.bitlocker;
  if (bl && /off|unknown/i.test(bl.protection || '')) {
    add('info', 'Security', 'System drive not encrypted', `BitLocker protection on ${sys.caption ? 'the system drive' : 'C:'} is "${bl.protection}".`, { recommendation: 'Consider enabling BitLocker on portable machines holding customer data.' });
  }

  // ---------- Network tamper indicators ----------
  const net = d.network || {};
  // Hosts file: only genuinely suspicious entries deserve a Security warning. The
  // old rule flagged ANY non-localhost line, so benign ad-block lists and dev
  // entries ("it always says something's not normal") tripped a false alarm.
  // Now: parse each entry, drop localhost self-maps, and split into
  //  (a) suspicious — a sensitive domain (Windows Update / activation / an AV /
  //      a bank) being tampered with, OR a redirect to a real (non-dead) IP:
  //      the actual malware / cracked-software signature; and
  //  (b) benign blocking — a domain pointed at a dead/loopback address, which is
  //      normal for ad-blockers and development and only warrants a calm note.
  const SENSITIVE = /(^|\.)(microsoft\.com|microsoftonline\.com|windowsupdate\.com|update\.microsoft\.com|msftncsi\.com|msftconnecttest\.com|office\.com|office365\.com|live\.com|windows\.com|apple\.com|mzstatic\.com|icloud\.com|google\.com|mozilla\.org|adobe\.com|activation|licensing)(\.|$)|\b(mcafee|norton|symantec|avast|avg|malwarebytes|emsisoft|bitdefender|kaspersky|eset|sophos|avira|trendmicro|windefend|defender|avcdn)\b|\b(paypal|hsbc|barclays|natwest|lloyds|santander|halifax|monzo|starling|revolut|nationwide|tsb|chase)\b/i;
  const isDeadTarget = (ip) => /^(0\.0\.0\.0|127\.0\.0\.1|::1|::|0:0:0:0:0:0:0:0|255\.255\.255\.255)$/i.test(ip);
  const hostEntries = arr(net.hostsEntries)
    .map((l) => String(l == null ? '' : l).trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => { const p = l.split(/\s+/); return { line: l, ip: p[0] || '', host: (p[1] || '').toLowerCase() }; })
    .filter((e) => e.ip && e.host && !(e.host === 'localhost' && /^(127\.0\.0\.1|::1)$/i.test(e.ip)));
  const suspicious = hostEntries.filter((e) => SENSITIVE.test(e.host) || !isDeadTarget(e.ip));
  const blocking = hostEntries.filter((e) => !(SENSITIVE.test(e.host) || !isDeadTarget(e.ip)));
  if (suspicious.length) {
    add('warning', 'Security', 'Suspicious hosts-file entries', `${suspicious.length} hosts-file entr${suspicious.length === 1 ? 'y' : 'ies'} either redirect a site to a specific server or tamper with a sensitive domain (Windows Update, an antivirus, or a bank). Malware and cracked software do exactly this.`, {
      recommendation: 'Review these entries and remove anything you do not recognise.',
      explain:
        'The hosts file maps website names to IP addresses before normal DNS is consulted. Blocking ad/tracker domains here is normal (ad-blockers, development). What is NOT normal — and what this flags — is a well-known domain (microsoft.com, Windows Update, an antivirus vendor, your bank) being redirected to a specific server, or its updates being blocked. That is a classic malware / pirated-software trick to send you to fake sites or stop security updates.',
      actions: [{ label: 'Open hosts file', token: 'hosts-file' }],
      detail: suspicious.map((e) => e.line).slice(0, 20).join('\n'),
    });
  } else if (blocking.length) {
    add('info', 'Security', 'Custom hosts-file entries (look normal)', `${blocking.length} custom hosts entr${blocking.length === 1 ? 'y' : 'ies'} found, all blocking domains by pointing them at a dead address — normal for ad-blockers or development. Nothing to worry about unless you did not set them up.`, {
      recommendation: 'No action needed unless these are unexpected.',
      detail: blocking.map((e) => e.line).slice(0, 20).join('\n'),
    });
  }
  if (net.proxyServer || net.autoConfig) {
    add('info', 'Security', 'A system proxy is configured', `Proxy: ${net.proxyServer || net.autoConfig}. Legitimate on managed networks, but a classic malware persistence trick otherwise.`, { recommendation: 'Confirm this proxy is expected.' });
  }

  // ---------- Stability: crashes & errors ----------
  const ev = d.events || {};
  const kp = num(ev.kernelPower41);
  if (kp >= 3) {
    add('warning', 'Stability', 'Repeated unexpected shutdowns', `${kp} unexpected power-loss/hard-reset events (Kernel-Power 41) in the last 14 days.`, { recommendation: 'Check PSU, battery, overheating and loose power connections.' });
  } else if (kp >= 1) {
    add('info', 'Stability', 'Unexpected shutdown detected', `${kp} Kernel-Power 41 event(s) in the last 14 days.`);
  }

  // Critical only for blue screens logged in the last 14 days. Dump files on
  // their own can be years old, so they are just a note.
  const bugs = arr(ev.bugchecks);
  const dumps = num(d.minidumps);
  if (bugs.length) {
    const n = bugs.length;
    add('critical', 'Stability', 'Blue-screen crashes (BSOD)', `${n} blue-screen crash${n === 1 ? '' : 'es'} recorded in the last 14 days. ${n === 1 ? 'A blue screen points' : 'Repeated blue screens point'} to a driver, memory or storage fault.`, {
      recommendation: 'Check the crash pattern, note the bugcheck code, and test RAM; suspect recently changed drivers/hardware.',
      explain:
        'Reliability Monitor shows the timeline — line up the first crash with a recent driver update, Windows update or new hardware. Event Viewer gives the bugcheck (STOP) code, which usually names the culprit. If crashes are random, run Windows Memory Diagnostic to rule out bad RAM. The dump files are in C:\\Windows\\Minidump.',
      actions: [
        { label: 'Reliability Monitor', token: 'reliability' },
        { label: 'Event Viewer', token: 'event-viewer' },
      ],
      detail: bugs.map((b) => `${b.time} — ${b.msg}`).join('\n'),
    });
  } else if (dumps > 0) {
    add('info', 'Stability', `${dumps} old crash dump file${dumps === 1 ? '' : 's'} on disk`, 'No blue screens were logged in the last 14 days, but Windows still holds dump files from earlier crashes. They can be months or years old.', {
      recommendation: 'Open Crash Analysis in TM Toolset to see when each crash happened and what caused it.',
      actions: [{ label: 'Reliability Monitor', token: 'reliability' }],
    });
  }

  const diskErrRaw = ev.diskErrors;
  const diskErrTotal = diskErrRaw && typeof diskErrRaw === 'object' ? num(diskErrRaw.total) : num(diskErrRaw);
  if (diskErrTotal >= 1) {
    const byDisk = arr(diskErrRaw && diskErrRaw.byDisk);
    const named = byDisk
      .filter((x) => x.harddisk !== 'unknown')
      .map((x) => `Disk ${x.harddisk} — ${x.model}${x.serial ? ' (S/N ' + x.serial + ')' : ''}`);
    const where = named.length ? named.join('; ') : 'an attached drive (disk number not recorded in the events)';
    add('critical', 'Storage', 'Disk I/O errors in the event log', `${diskErrTotal} disk-controller error event(s) in the last 14 days on: ${where}. Often a failing drive or a bad cable/port.`, {
      recommendation: 'Check the identified drive(s) below — the Drive Health tab (SMART and a Surface read test) will show whether it is a failing drive or just a bad cable/port.',
      explain: '"Disk" controller errors mean Windows retried or failed an I/O to a specific physical disk. The disk number below (Disk 0, 1, 2…) matches Disk Management / the physical drive, so you can tell which drive it was.',
      detail: byDisk.map((x) => `Disk ${x.harddisk}: ${x.count}× — ${x.model}${x.serial ? ' (S/N ' + x.serial + ')' : ''}`).join('\n'),
    });
  }

  const appErrs = arr(ev.appErrors);
  const noisy = appErrs.filter((a) => num(a.count) >= 5);
  if (noisy.length) {
    add('info', 'Stability', 'Frequently crashing applications', noisy.map((a) => `${a.app} (${a.count}×)`).join(', '), { recommendation: 'Repair/reinstall or update the worst offenders.' });
  }

  // ---------- Hardware: problem devices & battery ----------
  const probs = arr(d.problemDevices);
  if (probs.length) {
    add('warning', 'Hardware', `${probs.length} device(s) with driver problems`, 'Devices are reporting errors in Device Manager (missing or faulty drivers).', {
      recommendation: 'Install the correct driver for each flagged device.',
      explain: 'Open Device Manager and look for the devices below (yellow triangle). Right-click → Update driver, or download the proper driver from the PC/part maker\'s support page. A "Code 28" means no driver is installed at all.',
      actions: [{ label: 'Open Device Manager', token: 'device-manager' }],
      detail: probs.map((p) => `${p.name} — error ${p.errorCode}${p.class ? ' [' + p.class + ']' : ''}`).join('\n'),
    });
  }

  const bat = d.battery;
  if (bat && bat.wearPct != null) {
    const w = num(bat.wearPct);
    if (w >= 40) {
      add('warning', 'Hardware', 'Battery heavily worn', `Battery holds about ${100 - w}% of its original design capacity (${w}% wear).`, { recommendation: 'Offer a battery replacement.' });
    } else if (w >= 25) {
      add('info', 'Hardware', 'Battery wear', `Battery is at roughly ${100 - w}% of design capacity (${w}% wear).`);
    }
  }

  // ---------- Performance / maintenance ----------
  // Every account's entries are listed, but one person only meets the
  // machine-wide ones plus their own, so the count is for the busiest account.
  const startupAll = arr(d.startup);
  const perAcct = {};
  for (const s of startupAll) if (s && s.account != null) perAcct[s.account] = (perAcct[s.account] || 0) + 1;
  const startupN = startupAll.filter((s) => s && s.account == null).length + Math.max(0, ...Object.values(perAcct));
  if (startupN >= 12) {
    add('warning', 'Performance', `${startupN} startup programs`, 'A high number of auto-start programs slows boot and steals memory.', {
      recommendation: 'Disable non-essential startup items, then restart to feel the difference.',
      explain:
        'Usually safe to disable: software updaters and "helpers" (Adobe, Java, iTunes, Spotify, Steam, printer/vendor updaters), chat and cloud apps you do not need the moment you log in, and pre-installed bloatware. Keep enabled: antivirus/security, touchpad / audio / graphics utilities, and any backup or sync tool you rely on. Disabling only stops it launching at startup — you can still open it manually any time.',
      actions: [
        { label: 'Open Startup settings', token: 'startup-apps' },
        { label: 'Open Task Manager', token: 'task-manager' },
      ],
      detail: startupAll.slice(0, 25).map((s) => `${s.name}  —  ${s.command}`).join('\n'),
    });
  } else if (startupN >= 7) {
    add('info', 'Performance', `${startupN} startup programs`, 'Worth a quick trim if boot feels slow.', { detail: startupAll.map((s) => `${s.name}  —  ${s.command}`).join('\n') });
  }

  const mem = d.memory || {};
  if (num(mem.usedPct) >= 90) {
    add('warning', 'Performance', 'Memory almost full', `RAM is ${mem.usedPct}% used (${mem.freeMB} MB free of ${mem.totalMB} MB).`, { recommendation: 'Close heavy apps, or consider a RAM upgrade for this workload.' });
  }

  // ---------- Performance: low total RAM for the OS ----------
  const ramGB = num(sys.ramGB);
  if (ramGB > 0 && ramGB <= 4) {
    add('warning', 'Performance', `Only ${ramGB} GB of RAM`, `${ramGB} GB is below what modern Windows needs to run comfortably — the PC will lean heavily on the (far slower) page file and feel sluggish with a browser and a couple of apps open.`, {
      recommendation: 'Recommend a RAM upgrade — 8 GB minimum, 16 GB for comfortable everyday use.',
      explain:
        'Windows 10/11 plus a modern browser can use several gigabytes on their own. With 4 GB or less, the machine constantly shuffles memory to and from disk (paging), which hammers the drive and makes everything stutter. A RAM upgrade is usually inexpensive and one of the most noticeable improvements you can make, especially alongside an SSD.',
    });
  } else if (ramGB > 4 && ramGB <= 8) {
    add('info', 'Performance', `${ramGB} GB of RAM`, `${ramGB} GB is workable but tight for heavy multitasking or lots of browser tabs.`, {
      recommendation: 'Consider 16 GB if the customer runs many apps/tabs at once.',
    });
  }

  // ---------- Performance: active power plan ----------
  const pp = d.powerPlan || {};
  const PWR_SAVER_GUID = 'a1841308-3541-4fab-bc81-f71556f20b4a';
  const isSaver = (pp.guid && pp.guid.toLowerCase() === PWR_SAVER_GUID) || /power\s*saver/i.test(pp.name || '');
  if (isSaver) {
    if (pp.isLaptop) {
      add('info', 'Performance', 'Power plan set to Power Saver', `The active Windows power plan is "${pp.name || 'Power saver'}". On a laptop this is normal on battery, but it caps CPU speed and can make the machine feel sluggish if it is left on while plugged in.`, {
        recommendation: 'If the customer reports slowness, switch to Balanced (or High performance) while on mains power.',
        actions: [{ label: 'Power & sleep settings', token: 'power-settings' }],
      });
    } else {
      add('warning', 'Performance', 'Desktop running on Power Saver', `The active Windows power plan is "${pp.name || 'Power saver'}". On a desktop there is no reason to cap performance like this — it throttles the CPU and is a common hidden cause of a "slow" PC.`, {
        recommendation: 'Switch to the Balanced power plan (or High performance) and re-test.',
        explain:
          'The Power Saver plan deliberately holds the CPU at a low clock speed and aggressively parks cores to save energy — which makes sense on a laptop running on battery, but on a desktop it just makes everything slower for no benefit. Switching to Balanced usually restores full speed instantly, with no downside on a mains-powered machine.',
        actions: [{ label: 'Power & sleep settings', token: 'power-settings' }],
      });
    }
  }

  const junk = d.junk || {};
  const junkMB = num(junk.userTempMB) + num(junk.winTempMB) + num(junk.wuCacheMB) + num(junk.prefetchMB) + num(junk.minidumpMB);
  if (junkMB >= 1024) {
    add('info', 'Maintenance', `~${(junkMB / 1024).toFixed(1)} GB of reclaimable junk`, 'Temp files, Windows Update cache, prefetch and crash dumps are using noticeable space.', {
      recommendation: 'Clear temp + update cache (Disk Cleanup / Storage Sense).',
      actions: [{ label: 'Disk Cleanup', token: 'disk-cleanup' }],
      detail: `User temp: ${junk.userTempMB} MB\nWindows temp: ${junk.winTempMB} MB\nUpdate cache: ${junk.wuCacheMB} MB\nPrefetch: ${junk.prefetchMB} MB\nCrash dumps: ${junk.minidumpMB} MB`,
    });
  }

  const lastHotfix = d.lastHotfix ? new Date(d.lastHotfix) : null;
  if (lastHotfix && !Number.isNaN(lastHotfix.getTime())) {
    const days = Math.round((now - lastHotfix.getTime()) / 86400000);
    if (outOfSupport && lifecycleFinding) {
      // Nothing is stalled: Microsoft has stopped publishing updates for this release.
      // Say how old the last one is on the end-of-support finding instead.
      if (days >= 0) lifecycleFinding.detail = [lifecycleFinding.detail, `Last update installed ${days} day${days === 1 ? '' : 's'} ago.`].filter(Boolean).join('\n');
    } else if (days >= 60) {
      add('warning', 'Maintenance', 'Windows updates look stalled', `The last update was installed ${days} days ago.`, {
        recommendation: 'Run Windows Update; if it keeps failing, reset the update components.',
        actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
      });
    }
  }

  // Delayed-start and trigger-start services are listed as "Auto" by Windows but
  // are normally stopped, so the usual ones are left out (as are per-user services).
  const QUIET_SERVICES = /^(gupdate|gupdatem|edgeupdate|edgeupdatem|googleupdater.*|sppsvc|mapsbroker|remoteregistry|wbiosrvc|trustedinstaller|tiledatamodelsvc|cdpsvc|bits|dosvc|dbupdate|dbupdatem|clr_optimization_.*)$/i;
  const stopped = arr(d.stoppedAutoServices).filter((s) => s && !QUIET_SERVICES.test(String(s.name || '')) && !/_[0-9a-f]{4,}$/i.test(String(s.name || '')));
  if (stopped.length >= 1) {
    const names = stopped.slice(0, 15).map((s) => `${s.display || s.name}`);
    add('info', 'Maintenance', `${stopped.length} automatic service(s) not running`, 'Services set to start automatically are currently stopped. Usually harmless, occasionally a symptom.', {
      actions: [{ label: 'Open Services', token: 'services' }],
      detail: names.join('\n'),
    });
  }

  // ---------- Drive failure prediction & dirty bit ----------
  const fp = arr(d.failurePredict);
  if (fp.length) {
    add('critical', 'Storage', 'Drive predicts imminent failure (SMART)', 'The disk controller has set its SMART failure-prediction flag. This is the strongest early warning of drive death there is.', {
      recommendation: 'Back up immediately and replace the drive before it fails.',
      detail: fp.map((x) => x.instance).join('\n'),
    });
  }
  const dirty = arr(d.dirtyVolumes);
  if (dirty.length) {
    add('warning', 'Storage', `Volume marked "dirty": ${dirty.join(', ')}`, 'Windows has flagged the volume as needing a disk check, usually after an unclean shutdown or file-system errors.', {
      recommendation: 'Run CHKDSK (chkdsk /f) on the affected drive at the next restart.',
    });
  }

  // ---------- WHEA hardware errors ----------
  const whea = num(d.wheaErrors);
  if (whea >= 1) {
    // Corrected errors (often harmless PCIe ones) are counted too, so only a lot of them is critical.
    add(whea >= 20 ? 'critical' : 'warning', 'Hardware', 'Hardware errors logged (WHEA)', `${whea} Windows Hardware Error Architecture event(s) in the last 60 days — these come from the CPU, memory or PCIe bus, not software.`, {
      recommendation: 'Test RAM (MemTest), check temperatures, and update firmware/BIOS. Recurring WHEA errors usually mean failing hardware.',
    });
  }

  // ---------- Windows Update failures ----------
  const wuErr = num(d.wuErrors);
  if (wuErr >= 3) {
    add('warning', 'Maintenance', 'Windows Update is failing', `${wuErr} Windows Update errors logged in the last 60 days.`, {
      recommendation: 'Run the Windows Update troubleshooter, or reset the update components (SoftwareDistribution + catroot2).',
      actions: [{ label: 'Open Windows Update', token: 'windows-update' }],
    });
  }

  // ---------- Malware indicators: policies / default values / associations ----------
  const pol = arr(d.policyHijacks);
  if (pol.length) {
    add('warning', 'Security', 'Restrictive policies set on this account', `These restrictions are commonly set by malware to lock you out of cleanup tools: ${pol.join(', ')}.`, {
      recommendation: 'If this is not a managed/enterprise policy, treat it as a malware indicator and clear these policy values.',
      explain: 'Things like a disabled Task Manager or Registry Editor are classic malware self-defence — it stops you from seeing or removing it. On a company-managed PC these may be set deliberately by IT; on a home machine, assume infection.',
      detail: pol.join('\n'),
    });
  }
  // The collector flags the plain cases itself. Newer collectors also send the raw
  // values (defaultsRaw), compared here with the Windows defaults so that a second
  // program appended after the genuine one is caught too.
  const defs = arr(d.defaults).map((x) => String(x));
  const assoc = arr(d.assocHijack).map((x) => String(x));
  const raw = d.defaultsRaw && typeof d.defaultsRaw === 'object' ? d.defaultsRaw : null;
  if (raw) {
    if (userinitAltered(raw.userinit, raw.systemRoot) && !defs.some((l) => /^Userinit\s*=/i.test(l))) defs.push(`Userinit = ${String(raw.userinit).trim()}`);
    const bootLines = bootExecuteLines(raw.bootExecute);
    if (bootLines.some((l) => !/^autocheck\s+autochk(\s|$)/i.test(l)) && !defs.some((l) => /^BootExecute\s*=/i.test(l))) defs.push(`BootExecute = ${bootLines.join(' | ')}`);
    const exeCmd = String(raw.exefile == null ? '' : raw.exefile).trim();
    if (exeCmd && exeCmd !== '"%1" %*' && !assoc.some((l) => /^exefile open command/i.test(l))) assoc.push(`exefile open command = ${exeCmd}`);
  }
  const startupDefs = defs.filter((l) => !/^BootExecute\s*=/i.test(l));
  const bootDefs = defs.filter((l) => /^BootExecute\s*=/i.test(l));
  if (startupDefs.length) {
    add('critical', 'Security', 'Core Windows startup values have been altered', 'Winlogon / boot values were changed from their defaults — a classic persistence trick for malware that loads itself at logon or boot.', {
      recommendation: 'Investigate for infection and restore these values to Windows defaults.',
      detail: startupDefs.join('\n'),
    });
  }
  if (bootDefs.length) {
    // A warning, not critical: a few genuine disk and defrag tools add an entry here.
    add('warning', 'Security', 'Extra program set to run before Windows starts', 'The BootExecute value holds something other than the normal Windows disk check. A few disk and defrag tools add an entry here; so does some malware.', {
      recommendation: 'If the entry is not a disk tool the customer installed, treat it as a sign of malware and restore the value to "autocheck autochk *".',
      detail: bootDefs.join('\n'),
    });
  }
  if (assoc.length) {
    add('critical', 'Security', 'Executable file association hijacked', 'The handler that runs .exe files has been redirected — malware does this so it launches whenever any program is opened.', {
      recommendation: 'Restore the .exe association to the Windows default (exefile) and run a full malware scan.',
      explain: 'Normally double-clicking any program runs it directly. When this association is hijacked, Windows runs the malware first every single time you open anything — which is why these infections are so persistent. This needs a proper malware clean-up, not just a settings tweak.',
      detail: assoc.join('\n'),
    });
  }

  // ---------- Printing ----------
  const pj = arr(d.printJobs);
  if (pj.length) {
    const total = pj.reduce((n, p) => n + num(p.stuck), 0);
    add('info', 'Hardware', `${total} stuck print job(s)`, `Jobs are stuck in the queue on: ${pj.map((p) => p.printer).join(', ')}.`, { recommendation: 'Clear the print queue (restart the Print Spooler service if it persists).' });
  }

  // ---------- Network ----------
  const nd = d.net || {};
  const internet = (nd.internet || '').toLowerCase();
  const apipa = arr(nd.apipa).filter(Boolean);
  // nd.ipv4 comes from the adapter that is up and has a default gateway. Windows
  // keeps a 169.254 address on unplugged and virtual adapters, so one of those only
  // matters when the adapter in use has no proper address either.
  const liveIps = arr(nd.ipv4).map((x) => String(x || '').trim()).filter(Boolean);
  const hasRealIp = liveIps.some((ip) => !/^169\.254\./.test(ip));
  if (apipa.length && !hasRealIp) {
    add('warning', 'Network', 'No IP from DHCP (APIPA address)', `The adapter has a self-assigned 169.254.x.x address — it is not getting an IP from the router.`, {
      recommendation: 'Check the cable/Wi-Fi, run ipconfig /renew, and confirm the router/DHCP is working.',
      explain: 'A 169.254 "APIPA" address is Windows giving up on DHCP. It is the classic "connected but no internet" cause.',
    });
  }
  // Windows' own status comes from the first network profile, which can be a virtual
  // adapter. If the PC has just resolved a public name, it is online.
  if (internet && internet !== 'internet' && nd.dnsResolves !== true) {
    add('warning', 'Network', 'No internet connectivity', `Windows reports this connection as "${nd.internet}".`, { recommendation: 'If it is local-only, the gateway or DNS is the likely culprit.' });
  }
  if (nd.dnsResolves === false) {
    add('warning', 'Network', 'DNS resolution is failing', 'The PC could not resolve a well-known domain — DNS is misconfigured, or malware/filtering is blocking it.', {
      recommendation: 'Flush DNS (ipconfig /flushdns), check the DNS servers, and consider a Winsock/TCP-IP reset if it persists.',
      detail: arr(nd.dns).length ? 'Configured DNS: ' + arr(nd.dns).join(', ') : '',
    });
  }
  const gp = nd.gatewayPing;
  if (gp && gp.ok === false) {
    add('warning', 'Network', 'Cannot reach the gateway', 'Pinging the default gateway failed — likely a local link or router problem.', { recommendation: 'Check the cable/Wi-Fi and the router.' });
  } else if (gp && gp.ok && num(gp.avgMs) >= 10) {
    add('info', 'Network', 'High latency to the router', `~${gp.avgMs} ms to the gateway — high for a local link; possible Wi-Fi interference or a failing connection.`);
  }
  if (nd.smb1 === true) {
    add('warning', 'Security', 'SMBv1 is enabled', 'The obsolete SMBv1 protocol is on — a well-known security risk (the WannaCry vector).', { recommendation: 'Disable SMB1 unless a genuine legacy device needs it.' });
  }

  // ---------- Defender exclusions + tamper protection ----------
  const dex = d.defenderExclusions || {};
  const exPaths = arr(dex.paths).filter(Boolean);
  const exProcs = arr(dex.processes).filter(Boolean);
  const allEx = exPaths.concat(exProcs, arr(dex.extensions).filter(Boolean));
  const suspEx = exPaths.concat(exProcs).filter((p) => /\\Temp\\|\\AppData\\|\\ProgramData\\|\\Users\\Public|Downloads/i.test(p));
  if (suspEx.length) {
    add('warning', 'Security', 'Antivirus exclusions in suspicious locations', `${suspEx.length} Defender exclusion(s) point at Temp/AppData-type paths — malware commonly adds these to whitelist itself.`, {
      recommendation: 'Review each exclusion and remove any you did not set.',
      explain: 'Legit software occasionally adds an exclusion, but Temp/AppData/Downloads exclusions are a classic way malware tells antivirus to ignore it.',
      detail: suspEx.join('\n'),
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  } else if (allEx.length) {
    add('info', 'Security', `${allEx.length} antivirus exclusion(s) configured`, 'Worth a glance to confirm they are all intentional.', { detail: allEx.join('\n') });
  }
  if (dex.tamperOff === true) {
    add('warning', 'Security', 'Defender Tamper Protection is off', 'Tamper Protection stops malware (or users) from disabling Defender — it is off here.', {
      recommendation: 'Turn Tamper Protection back on in Windows Security.',
      actions: [{ label: 'Open Windows Security', token: 'windows-security' }],
    });
  }

  // ---------- Suspicious persistence ----------
  // A warning only for Temp and Public folders. AppData and ProgramData are where
  // per-user apps (Teams, Discord, Spotify, OneDrive) and many updaters live, so
  // those are listed once as a note. Files in the Startup folders are not
  // path-tested (that folder is itself under AppData or ProgramData, so every one
  // of them would match); they are named in the same note.
  // Anything that runs from Temp or Public warns, wherever the task is filed: a
  // task tucked under \Microsoft\Windows\ is a known hiding place. Only Defender's
  // own tasks are left out, and only when the program itself (not an argument) is
  // in Defender's folder.
  const RISKY_PATH = /\\Temp\\|%TEMP%|\\Users\\Public/i;
  const DEFENDER_EXE = /^\s*"?(?:[a-z]:\\ProgramData|%ProgramData%|%ALLUSERSPROFILE%)\\Microsoft\\Windows Defender\\/i;
  const tasks = arr(d.suspiciousTasks).filter(Boolean);
  const riskyTasks = tasks.filter((t) => RISKY_PATH.test(String(t.run || '')));
  const userTasks = tasks.filter((t) => !RISKY_PATH.test(String(t.run || '')) && !DEFENDER_EXE.test(String(t.run || '')));
  if (riskyTasks.length) {
    add('warning', 'Security', `${riskyTasks.length} scheduled task(s) running from a temporary or public folder`, 'Scheduled tasks that launch from a Temp or Public folder are a common malware persistence trick.', {
      recommendation: 'Review these in Task Scheduler and delete anything you do not recognise.',
      actions: [{ label: 'Open Task Scheduler', token: 'task-scheduler' }],
      detail: riskyTasks.slice(0, 15).map((t) => `${t.path || ''}${t.name}  →  ${t.run}`).join('\n'),
    });
  }
  const pathStartup = arr(d.startup).filter((s) => s && s.source !== 'StartupFolder');
  const riskyStartup = pathStartup.filter((s) => RISKY_PATH.test(String(s.command || '')));
  const userStartup = pathStartup.filter((s) => !RISKY_PATH.test(String(s.command || '')) && /\\AppData\\|\\ProgramData\\|%APPDATA%|%LOCALAPPDATA%|%PROGRAMDATA%/i.test(String(s.command || '')));
  if (riskyStartup.length) {
    add('warning', 'Security', `${riskyStartup.length} startup item(s) running from a temporary or public folder`, 'Auto-start entries that point at a Temp or Public folder are a common malware persistence location.', {
      recommendation: 'Review these startup entries and remove anything unexpected.',
      actions: [{ label: 'Open Startup settings', token: 'startup-apps' }],
      detail: riskyStartup.slice(0, 15).map((s) => `${s.name}  →  ${s.command}`).join('\n'),
    });
  }
  const folderStartup = arr(d.startup).filter((s) => s && s.source === 'StartupFolder' && !/^desktop\.ini$/i.test(String(s.name || '')));
  const userItems = userTasks.length + userStartup.length + folderStartup.length;
  if (userItems) {
    add('info', 'Security', `${userItems} item${userItems === 1 ? ' starts' : 's start'} from a user folder`, 'These start by themselves from AppData or ProgramData. That is normal for apps such as Teams, Discord, Spotify and OneDrive, and for many updaters. Malware uses the same folders, so look down the list for anything you do not recognise.', {
      recommendation: 'No action needed unless something on the list is unexpected.',
      actions: [
        { label: 'Open Startup settings', token: 'startup-apps' },
        { label: 'Open Task Scheduler', token: 'task-scheduler' },
      ],
      detail: userStartup
        .slice(0, 15)
        .map((s) => `Startup: ${s.name}  →  ${s.command}`)
        .concat(folderStartup.slice(0, 15).map((s) => `Startup folder: ${s.name}`))
        .concat(userTasks.slice(0, 15).map((t) => `Task: ${t.path || ''}${t.name}  →  ${t.run}`))
        .join('\n'),
    });
  }

  // ---------- Browser extensions ----------
  const be = d.browserExt || {};
  const beParts = [];
  if (num(be.chrome)) beParts.push(`Chrome: ${num(be.chrome)}`);
  if (num(be.edge)) beParts.push(`Edge: ${num(be.edge)}`);
  if (num(be.firefox)) beParts.push(`Firefox: ${num(be.firefox)}`);
  const beTotal = num(be.chrome) + num(be.edge) + num(be.firefox);
  if (beTotal > 0) {
    add(beTotal >= 15 ? 'warning' : 'info', 'Security', `${beTotal} browser extension(s) installed`, `${beParts.join(' · ')}. Extensions are the main route for adware and PUPs.`, {
      recommendation: beTotal >= 15 ? 'Review and remove unknown extensions — a high count often means bundled adware.' : 'Worth a quick review for anything the customer did not install.',
    });
  }

  // ---------- Windows image health ----------
  const ih = (d.imageHealth || '').toLowerCase();
  if (ih === 'repairable') {
    add('warning', 'System', 'Windows system files are corrupt (repairable)', 'DISM reports the component store is corrupt but repairable.', {
      recommendation: 'Run DISM /Online /Cleanup-Image /RestoreHealth, then sfc /scannow.',
      explain: 'This typically causes update failures and odd glitches. RestoreHealth pulls fresh files from Windows Update; follow with SFC to repair protected system files.',
    });
  } else if (ih === 'notrepairable') {
    add('critical', 'System', 'Windows system files are corrupt (not repairable online)', 'DISM reports component-store corruption it cannot repair online.', { recommendation: 'An in-place repair/upgrade (or clean reinstall) is likely needed.' });
  }

  // ---------- Time sync ----------
  // On a PC that is not on a domain the Windows Time service starts on demand and is
  // normally stopped, so a stopped service is not reported. What matters is where
  // the time comes from.
  const ts = d.timeSync || {};
  if (ts.source && /local cmos|free-running/i.test(String(ts.source))) {
    add('info', 'Maintenance', 'Clock not syncing to the internet', 'The time source is the local hardware clock, not an internet time server — it can drift and break updates/secure sites.', { recommendation: 'Point w32time at an NTP server and resync (w32tm /resync).' });
  }

  // ---------- Score & counts ----------
  const counts = { critical: 0, warning: 0, info: 0, ok: 0 };
  let penalty = 0;
  for (const f of findings) {
    counts[f.severity] = (counts[f.severity] || 0) + 1;
    penalty += SEVERITY_WEIGHT[f.severity] || 0;
  }
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));

  // Order: worst first.
  const order = { critical: 0, warning: 1, info: 2, ok: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const summary = buildSummary(sys, counts);

  return { findings, counts, score, summary };
}

// The drive's name from its WMI instance path, e.g.
// "SCSI\Disk&Ven_WDC&Prod_WD10EZEX-08WN4A0\4&1a2b&0&000000_0" -> "WDC WD10EZEX-08WN4A0".
function smartDriveName(instance) {
  const s = String(instance || '');
  const tidy = (x) => String(x || '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  let m = /Prod_([^\\]+)/i.exec(s);
  if (m) {
    const ven = /Ven_([^&\\]+)/i.exec(s);
    return tidy((ven ? ven[1] + ' ' : '') + m[1]);
  }
  m = /\\Disk([^\\]+)/i.exec(s);
  return m ? tidy(m[1]) : '';
}

function smartDetail(s) {
  const bits = [];
  const drive = smartDriveName(s.instance);
  if (drive) bits.push(`Drive: ${drive}`);
  if (s.reallocatedSectors != null) bits.push(`Reallocated sectors (5): ${s.reallocatedSectors}`);
  if (s.pendingSectors != null) bits.push(`Pending sectors (197): ${s.pendingSectors}`);
  if (s.offlineUncorrectable != null) bits.push(`Uncorrectable (198): ${s.offlineUncorrectable}`);
  if (s.reportedUncorrectable != null) bits.push(`Reported uncorrectable (187): ${s.reportedUncorrectable}`);
  if (s.reallocationEvents != null) bits.push(`Reallocation events (196): ${s.reallocationEvents}`);
  if (s.powerOnHours != null) bits.push(`Power-on hours: ${s.powerOnHours}`);
  // Many drives pack the lowest and highest temperatures into the same raw value;
  // the current one is the low byte. Anything outside 1-100 is not a temperature.
  const t = num(s.temperatureC, -1) >= 0 ? num(s.temperatureC, -1) % 256 : -1;
  if (t >= 1 && t <= 100) bits.push(`Temperature: ${t} °C`);
  return bits.join('\n');
}

// ---- Windows 11 releases and upgrade requirements ----
// Last day of security updates for each Windows 11 release: Home/Pro, then
// Enterprise/Education (which run a year longer). From Microsoft's lifecycle pages.
const WIN11_RELEASES = [
  { build: 22000, name: '21H2', end: '2023-10-10', endLong: '2024-10-08' },
  { build: 22621, name: '22H2', end: '2024-10-08', endLong: '2025-10-14' },
  { build: 22631, name: '23H2', end: '2025-11-11', endLong: '2026-11-10' },
  { build: 26100, name: '24H2', end: '2026-10-13', endLong: '2027-10-12' },
  { build: 26200, name: '25H2', end: '2027-10-12', endLong: '2028-10-10' },
  { build: 26300, name: '26H2', end: '2028-10-10', endLong: '2029-10-09' },
  { build: 28000, name: '26H1', end: '2028-03-14', endLong: '2029-03-13' }, // new devices only
];

// The release a build number belongs to, or null for one not in the table. Only an exact
// match counts: a build the app does not know must never be given an older release's dates.
function win11Release(build) {
  return WIN11_RELEASES.find((r) => r.build === build) || null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// '2026-10-13' -> '13 October 2026'
function ukDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(iso);
}

// Is the processor one Windows 11 supports? true / false, or null when it cannot be
// settled. The rules live in win11.js (one set, taken from Microsoft’s published lists).
function win11Cpu(name) {
  const c = win11.classifyCpu(name);
  return c.state === 'pass' ? true : c.state === 'fail' ? false : null;
}

// Words the Windows 11 advice for the out-of-support finding from win11.assess().
// data is the whole scan (system, volumes, physicalDisks).
function win11Readiness(data) {
  const r = win11.assess(data);
  const line = (x) => x.label + (x.found ? ': ' + x.found : '') + (x.state !== 'pass' && x.fix ? '. ' + x.fix : '');
  const ok = r.rows.filter((x) => x.state === 'pass').map(line);
  const fails = r.rows.filter((x) => x.state === 'fail').map(line);
  const unknown = r.rows.filter((x) => x.state === 'unsure').map(line);
  let advice;
  if (r.verdict === 'no') {
    advice = 'This PC does not meet the Windows 11 requirements. ' + r.summary + ' The details list each requirement and what was found.';
  } else if (r.verdict === 'unsure') {
    advice = 'No Windows 11 blockers were found, but some requirements could not be checked (see the details). ' + r.summary + ' Run Microsoft’s PC Health Check to confirm before planning the upgrade.';
  } else if (r.verdict === 'firmware') {
    advice = 'This PC can run Windows 11 once a BIOS setting is changed. ' + r.summary + ' Then run Microsoft’s PC Health Check to confirm, back up, and plan the free in-place upgrade.';
  } else {
    advice = 'This PC passes the Windows 11 checks this scan can make (64-bit, processor, memory, storage, TPM 2.0 and Secure Boot), so plan the free in-place upgrade. Back up first, and run Microsoft’s PC Health Check to confirm.';
  }
  const detail = ['Windows 11 requirements:']
    .concat(ok.map((x) => '  OK: ' + x))
    .concat(fails.map((x) => '  Not met: ' + x))
    .concat(unknown.map((x) => '  Not checked: ' + x))
    .join('\n');
  return { verdict: r.verdict, ok, fails, unknown, advice, detail };
}

// Winlogon "Userinit" should hold only Windows' own userinit.exe. True when it
// holds anything else, including a second program added after the genuine one.
function userinitAltered(value, systemRoot) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return false;
  const parts = v.split(',').map((p) => p.trim().replace(/^"|"$/g, '').toLowerCase()).filter(Boolean);
  if (parts.length !== 1) return true;
  const root = String(systemRoot || 'C:\\Windows').toLowerCase().replace(/\\+$/, '');
  const genuine = [root + '\\system32\\userinit.exe', 'c:\\windows\\system32\\userinit.exe', '%systemroot%\\system32\\userinit.exe', '%windir%\\system32\\userinit.exe', 'userinit.exe', 'userinit'];
  return !genuine.includes(parts[0]);
}

// BootExecute is a list of lines; the collector may send an array or one string.
function bootExecuteLines(value) {
  return arr(value)
    .map((x) => String(x == null ? '' : x))
    .join('\n')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

const isHdd = (p) => /hdd/i.test(p.mediaType || '');
function diskDetail(p) {
  const bits = [];
  if (p.mediaType) bits.push(`Type: ${p.mediaType}`);
  if (p.busType) bits.push(`Bus: ${p.busType}`);
  if (p.sizeGB) bits.push(`Size: ${p.sizeGB} GB`);
  if (!isHdd(p) && (p.wearPct > 0 || (p.wearPct === 0 && /nvme/i.test(p.busType || '')))) bits.push(`Wear (Windows' counter): ${p.wearPct}%`);
  if (p.temperatureC != null) bits.push(`Temp: ${p.temperatureC} °C`);
  if (p.powerOnHours != null) bits.push(`Power-on hours: ${p.powerOnHours}`);
  return bits.join('\n');
}

function buildSummary(sys, counts) {
  const parts = [];
  if (sys.model) parts.push(sys.model.trim());
  if (sys.caption) parts.push(sys.caption.trim() + (sys.displayVersion ? ' ' + sys.displayVersion : ''));
  if (sys.cpu) parts.push(sys.cpu.trim());
  if (sys.ramGB) parts.push(`${sys.ramGB} GB RAM`);
  if (sys.uptimeHours != null) parts.push(`up ${sys.uptimeHours}h`);
  let line = parts.join('  ·  ');
  if (counts.critical) line += `  —  ${counts.critical} critical issue${counts.critical === 1 ? '' : 's'} need attention`;
  else if (counts.warning) line += `  —  ${counts.warning} thing${counts.warning === 1 ? '' : 's'} to look at`;
  else line += '  —  no major issues found';
  return line;
}

module.exports = { WEAR_CAUTION, WEAR_FAILING, evaluate, win11Cpu, win11Readiness, win11Release, smartDriveName, userinitAltered };
