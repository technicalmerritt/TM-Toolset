'use strict';
// Windows 11 readiness, requirement by requirement, from what the Issue Scanner
// already collects (collect.ps1: system, volumes, physicalDisks). Pure: no I/O.
//
// Rule for every row: say "pass" or "fail" only when the collected fact settles it.
// Anything else is "unsure" with what to check. The processor rules follow Microsoft's
// published lists (Windows 11 supported Intel / AMD processors, read December 2026),
// which also say that newer generations than the ones listed count as supported.

const INTEL_LIST = 'https://learn.microsoft.com/windows-hardware/design/minimum/supported/windows-11-supported-intel-processors';
const AMD_LIST = 'https://learn.microsoft.com/windows-hardware/design/minimum/supported/windows-11-supported-amd-processors';
const QCOM_LIST = 'https://learn.microsoft.com/windows-hardware/design/minimum/supported/windows-11-supported-qualcomm-processors';
const REQS_URL = 'https://www.microsoft.com/windows/windows-11-specifications';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v) => (typeof v === 'string' ? v : '');

// Tidy a Win32_Processor name for display: drop (R), (TM), "CPU", the clock speed.
function cpuLabel(name) {
  return str(name)
    .replace(/\((R|TM|tm)\)/g, '')
    .replace(/\bCPU\b/g, '')
    .replace(/@.*$/, '')
    .replace(/\b\d+(st|nd|rd|th) Gen\b/i, '')
    .replace(/\bwith Radeon.*$/i, '')
    .replace(/\b(\d+|Dual|Quad|Six|Eight|Twelve|Sixteen)-Core Processor\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

const PASS = (why) => ({ state: 'pass', why });
const FAIL = (why) => ({ state: 'fail', why });
const UNSURE = (why, url) => ({ state: 'unsure', why, url });

// AMD Ryzen 2000-series chips that are on the list. The mobile (U/H) and "G" chips of
// that series are an older design and are not.
const RYZEN_2000_OK = new Set(['2300X', '2500X', '2600', '2600E', '2600X', '2700', '2700E', '2700X']);
const ATHLON_OK = /\b(3000G|300GE|300U|320GE|7120[eU]|7220[eU]|3150(C|G|GE|U)|3050(C|e|GE|U)|3125GE|4150GE|3045B)\b/;

function classifyIntel(n) {
  if (/\bCore\b.*\bUltra\b/i.test(n)) return PASS('Intel Core Ultra, newer than every chip on Microsoft\'s list');
  // "Core 3 100U", "Core 5 120U", "Core 7 150U" (Series 1 and later).
  if (/\bCore\s+[357]\s+\d{3}[A-Z]{0,2}\b/i.test(n)) return PASS('Intel Core (Series 1 or later), on Microsoft\'s list');
  // First generation: "Core i7 CPU 920", "Core i5 CPU M 520".
  if (/\bi[3579]\s+(?:CPU\s+)?(?:[MQLUX]\s+)?\d{3}\b/i.test(n) && !/\bi[3579]-/i.test(n)) return FAIL('1st-generation Intel Core. Windows 11 needs 8th generation or later');
  const core = /\bi([3579])-(N)?(\d{3,5})([A-Z]{0,2})/i.exec(n);
  if (core) {
    const digits = core[3];
    const suffix = (core[4] || '').toUpperCase();
    if (core[2]) return PASS('Intel Core i3 N-series, newer than Microsoft\'s list');
    let gen;
    if (digits.length === 3) gen = 1;
    else if (digits.length === 5) gen = Number(digits.slice(0, 2));
    else gen = digits[0] === '1' ? 10 : Number(digits[0]); // 4 digits starting with 1 = 10th generation or later laptop chip
    if (gen >= 8) return PASS(`${gen >= 10 && digits.length === 4 ? '10th generation or later' : gen + 'th generation'} Intel Core, on Microsoft's list`);
    if (gen === 7 && (suffix === 'X' || suffix === 'XE')) return PASS('Intel Core X-series 7000, on Microsoft\'s list');
    if (gen === 7 && digits === '7820' && suffix === 'HQ') return UNSURE('Core i7-7820HQ is supported only in a few named models. Check Microsoft\'s list', INTEL_LIST);
    const ord = gen === 1 ? '1st' : gen === 2 ? '2nd' : gen === 3 ? '3rd' : gen + 'th';
    return FAIL(`${ord}-generation Intel Core. Windows 11 needs 8th generation or later`);
  }
  const m = /\bm[357]-(\d)/i.exec(n);
  if (m) return Number(m[1]) >= 8 ? PASS('8th-generation Intel Core m, on Microsoft\'s list') : FAIL('Intel Core m older than 8th generation');
  if (/\bCore\b.*\bM-\d/i.test(n)) return FAIL('Intel Core M older than 8th generation');
  if (/\bCore\b.*\b2\b|\bCore2\b/i.test(n)) return FAIL('Intel Core 2. Far older than Windows 11 supports');
  if (/\bCeleron\b/i.test(n)) {
    if (/\b(N4\d{3}|N5\d{3}|J4\d{3}|J64\d{2}|N62\d{2}|G49\d{2}T?|G59\d{2}|G69\d{2}|[4567]\d{3}U|6305E?|6600HE|73\d{2}|3867U)\b/i.test(n)) return PASS('This Celeron is on Microsoft\'s list');
    if (/\b(N2\d{3}|N3\d{3}|J1\d{3}|J3\d{3})\b/i.test(n)) return FAIL('This Celeron is an older design that is not on Microsoft\'s list');
    return UNSURE('Some Celeron chips are supported and some are not. Check Microsoft\'s list', INTEL_LIST);
  }
  if (/\bPentium\b/i.test(n)) {
    if (/\b(G5\d{3}T?|G6\d{3}T?|G7\d{3}T?|N5\d{3}|J5\d{3}|N6\d{3}|J64\d{2}|N64\d{2}|5\d{3}U|6\d{3}[UY]|6805|7505|850[05]|4417U|4425Y)\b/i.test(n)) return PASS('This Pentium is on Microsoft\'s list');
    if (/\b(N3\d{3}|N4200|J2\d{3}|J3\d{3}|J4205)\b/i.test(n) || /\bPentium\b.*\b(4|D|M|Dual)\b/i.test(n)) return FAIL('This Pentium is an older design that is not on Microsoft\'s list');
    return UNSURE('Some Pentium chips are supported and some are not. Check Microsoft\'s list', INTEL_LIST);
  }
  if (/\bAtom\b/i.test(n)) {
    if (/\bx[57]-Z\d/i.test(n) || /\bZ\d{4}[A-Z]?\b/.test(n)) return FAIL('This Atom chip is not on Microsoft\'s list');
    return UNSURE('Only a few Atom chips are supported. Check Microsoft\'s list', INTEL_LIST);
  }
  // "Intel(R) N100", "Intel(R) N95", "Intel(R) Processor N200", "Intel(R) U300".
  if (/\bIntel\b.*\b(N\d{2,3}|U300E?|300T?)\b/i.test(n) && !/\b(Core|Xeon|Celeron|Pentium|Atom)\b/i.test(n)) return PASS('Intel Processor N-series or 300-series, newer than or on Microsoft\'s list');
  if (/\bXeon\b/i.test(n)) return UNSURE('Some Xeon chips are supported. Check Microsoft\'s list', INTEL_LIST);
  return UNSURE('This Intel chip was not recognised. Check Microsoft\'s list', INTEL_LIST);
}

function classifyAmd(n) {
  if (/\bRyzen\b/i.test(n)) {
    if (/\bThreadripper\b/i.test(n)) {
      const t = /\b(\d{4})(WX|X)?\b/.exec(n);
      if (t && Number(t[1]) >= 3000) return PASS('Ryzen Threadripper 3000 or later');
      return UNSURE('Older Threadripper chips are not all supported. Check Microsoft\'s list', AMD_LIST);
    }
    if (/\bRyzen\s+AI\b/i.test(n) || /\bRyzen\s+Z\d/i.test(n)) return PASS('Newer than or on Microsoft\'s list');
    const r = /\bRyzen\s+(?:Embedded\s+)?[3579]?\s*(?:PRO\s+)?(\d{3,4})([A-Z]{0,3}\d?[A-Z]?)\b/i.exec(n);
    if (r) {
      const model = Number(r[1]);
      const full = (r[1] + (r[2] || '')).toUpperCase();
      if (r[1].length === 3) return PASS('Ryzen 200-series or later, newer than Microsoft\'s list');
      if (model >= 3000) return PASS(`Ryzen ${Math.floor(model / 1000)}000 series, on Microsoft's list`);
      if (model >= 2000) {
        return RYZEN_2000_OK.has(full)
          ? PASS('This Ryzen 2000 desktop chip is on Microsoft\'s list')
          : FAIL(`Ryzen ${full} is an older design. Of the 2000 series, only the desktop chips without graphics are supported`);
      }
      return FAIL('1st-generation Ryzen. Windows 11 needs the 2000 desktop series or later');
    }
    return UNSURE('This Ryzen chip was not recognised. Check Microsoft\'s list', AMD_LIST);
  }
  if (/\bAthlon\b/i.test(n)) {
    if (ATHLON_OK.test(n)) return PASS('This Athlon is on Microsoft\'s list');
    if (/\bAthlon\b.*\b(II|64|X2|X4|Neo)\b/i.test(n)) return FAIL('This Athlon is far older than Windows 11 supports');
    return UNSURE('Only newer Athlon chips are supported. Check Microsoft\'s list', AMD_LIST);
  }
  if (/\bAMD\s+30(15|20)e\b/i.test(n)) return PASS('On Microsoft\'s list');
  if (/\bEPYC\b/i.test(n)) return UNSURE('Some EPYC chips are supported. Check Microsoft\'s list', AMD_LIST);
  if (/\b(A4|A6|A8|A9|A10|A12|E1|E2)-\d|\bFX\b|\bPhenom\b|\bSempron\b|\bTurion\b|\bOpteron\b/i.test(n)) return FAIL('This AMD chip is older than Windows 11 supports (it needs Ryzen 2000 desktop series or later)');
  return UNSURE('This AMD chip was not recognised. Check Microsoft\'s list', AMD_LIST);
}

function classifyCpu(name) {
  const n = str(name).replace(/\((R|TM|tm)\)/g, ' ').replace(/@.*$/, '').replace(/\s+/g, ' ').trim();
  if (!n) return UNSURE('The processor name could not be read', REQS_URL);
  if (/\bAMD\b|\bRyzen\b|\bAthlon\b|\bEPYC\b/i.test(n)) return classifyAmd(n);
  if (/\bIntel\b|\bCore\b|\bCeleron\b|\bPentium\b|\bXeon\b/i.test(n)) return classifyIntel(n);
  if (/\bSnapdragon\b|\bQualcomm\b|\bMicrosoft SQ\d/i.test(n)) return UNSURE('Arm chip. Check Microsoft\'s Qualcomm list', QCOM_LIST);
  return UNSURE('This processor was not recognised. Check Microsoft\'s lists', REQS_URL);
}

// PowerShell sends a list of one as a bare object, so a single volume or disk
// must still be read as a list.
const listOf = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []);

// The Windows volume: the one the collector marked (isSystem) when it marks any,
// else the system drive letter, else C:. Never "the first one in the list".
function systemVolume(volumes, systemDrive) {
  const list = listOf(volumes).filter((v) => v && typeof v === 'object');
  if (list.some((v) => typeof v.isSystem === 'boolean')) return list.find((v) => v.isSystem === true) || null;
  const want = (str(systemDrive) || 'C:').slice(0, 2).toUpperCase();
  return list.find((v) => str(v.drive).toUpperCase() === want) || null;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// '2027-10-12' -> '12 October 2027' ('' when it is not a date).
function longDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(ymd));
  return m && MONTH_NAMES[Number(m[2]) - 1] ? `${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : '';
}

function row(key, label, state, found, fix, extra) {
  return Object.assign({ key, label, state, found: found || '', fix: fix || '' }, extra || {});
}

// data = the scanner's collected object ({ system, volumes, physicalDisks }).
// opts.esuUntil: the last day of Windows 10 Extended Security Updates
// ('YYYY-MM-DD') when this PC's Windows can still be enrolled in them, else
// nothing. The date is held in rules.js; it is only worded here.
function assess(data, opts) {
  const esuUntil = longDate(opts && opts.esuUntil);
  const d = data && typeof data === 'object' ? data : {};
  const sys = d.system && typeof d.system === 'object' ? d.system : {};
  const rows = [];

  // 64-bit
  const arch = str(sys.osArch);
  const sysType = str(sys.systemType);
  if (/64/.test(arch) || /ARM64/i.test(sysType)) rows.push(row('bits', '64-bit Windows', 'pass', arch || '64-bit'));
  else if (/32/.test(arch) && /x64|ARM64/i.test(sysType)) rows.push(row('bits', '64-bit Windows', 'fail', '32-bit Windows on a 64-bit PC', 'Windows 11 is 64-bit only. This PC needs a clean install, not an upgrade. Back up first.', { hard: true }));
  else if (/32/.test(arch)) rows.push(row('bits', '64-bit Windows', 'fail', '32-bit Windows', 'Windows 11 is 64-bit only.', { hard: true }));
  else rows.push(row('bits', '64-bit Windows', 'unsure', 'Could not be read', 'Check Settings, System, About.'));

  // Processor
  const cpu = classifyCpu(sys.cpu);
  const cores = num(sys.cpuCores);
  const cpuName = cpuLabel(sys.cpu) || 'Unknown processor';
  if (cpu.state === 'pass' && cores !== null && cores < 2) rows.push(row('cpu', 'Processor', 'fail', `${cpuName}, 1 core`, 'Windows 11 needs at least 2 cores.', { hard: true }));
  else if (cpu.state === 'pass') rows.push(row('cpu', 'Processor', 'pass', `${cpuName}. ${cpu.why}`));
  else if (cpu.state === 'fail') rows.push(row('cpu', 'Processor', 'fail', cpuName, `${cpu.why}. The processor cannot be changed by a setting.`, { hard: true }));
  else rows.push(row('cpu', 'Processor', 'unsure', cpuName, `${cpu.why}.`, { url: cpu.url }));

  // Memory. Windows reports usable memory, so a 4 GB PC shows about 3.4 to 3.9 GB.
  const ram = num(sys.ramGB);
  if (ram === null || ram <= 0) rows.push(row('ram', 'Memory', 'unsure', 'Could not be read', 'Windows 11 needs 4 GB.'));
  else if (ram >= 3.3) rows.push(row('ram', 'Memory', 'pass', `${Math.round(ram)} GB (needs 4 GB)`));
  else rows.push(row('ram', 'Memory', 'fail', `${Math.round(ram * 10) / 10} GB`, 'Windows 11 needs 4 GB. Add memory if this model allows it.', { hard: true }));

  // Storage: the physical system disk if known, else the system volume.
  // The disk the Windows volume is on when the collector says which, else the
  // disk it marked as the system disk. An external disk is never picked just
  // because it is first in the list.
  const disks = listOf(d.physicalDisks).filter((x) => x && typeof x === 'object');
  const vol = systemVolume(d.volumes, sys.systemDrive);
  const diskNo = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const volDisk = vol ? diskNo(vol.diskNumber) : null;
  const sysDisk = (volDisk !== null && disks.find((x) => diskNo(x.number) === volDisk)) || disks.find((x) => x.isSystem === true);
  const diskGB = sysDisk ? num(sysDisk.sizeGB) : null;
  const volGB = vol ? num(vol.sizeGB) : null;
  if (diskGB !== null && diskGB > 0) {
    if (diskGB >= 56) rows.push(row('disk', 'System drive', 'pass', `${Math.round(diskGB)} GB (needs 64 GB)`));
    else rows.push(row('disk', 'System drive', 'fail', `${Math.round(diskGB)} GB`, 'Windows 11 needs a 64 GB drive. Fit a larger drive.', { hard: true }));
  } else if (volGB !== null && volGB > 0) {
    if (volGB >= 50) rows.push(row('disk', 'System drive', 'pass', `${Math.round(volGB)} GB (needs 64 GB)`));
    else if (volGB < 40) rows.push(row('disk', 'System drive', 'fail', `${Math.round(volGB)} GB`, 'Windows 11 needs a 64 GB drive. Fit a larger drive.', { hard: true }));
    else rows.push(row('disk', 'System drive', 'unsure', `${Math.round(volGB)} GB Windows partition`, 'Close to the 64 GB limit. Check the size of the whole drive in Drive Health.'));
  } else rows.push(row('disk', 'System drive', 'unsure', 'Could not be read', 'Windows 11 needs a 64 GB drive.'));

  // TPM 2.0
  const tpmVer = str(sys.tpmVersion).trim();
  if (/^2\.0\b/.test(tpmVer)) rows.push(row('tpm', 'TPM 2.0', 'pass', 'TPM 2.0, switched on'));
  else if (tpmVer) rows.push(row('tpm', 'TPM 2.0', 'fail', `TPM ${tpmVer.split(',')[0].trim().slice(0, 8)}`, 'Windows 11 needs TPM 2.0. Some business PCs can be moved from 1.2 to 2.0 with the maker\'s firmware tool; otherwise this PC is not eligible.', { hard: true }));
  else if (sys.tpmPresent === false) rows.push(row('tpm', 'TPM 2.0', 'fail', 'Not switched on, or not fitted', 'Look in the BIOS for Intel PTT, AMD fTPM or Security Device Support and switch it on.', { firmware: true }));
  else if (sys.tpmPresent === true) rows.push(row('tpm', 'TPM 2.0', 'unsure', 'A TPM is on, but its version could not be read', 'Run tpm.msc and read "Specification Version".'));
  else rows.push(row('tpm', 'TPM 2.0', 'unsure', 'Could not be read', sys.isAdmin === false ? 'Run TM Toolset as administrator and scan again.' : 'Run tpm.msc to check.'));

  // UEFI with Secure Boot. The requirement is "capable": off still passes.
  if (sys.secureBoot === true) rows.push(row('secureboot', 'UEFI and Secure Boot', 'pass', 'Secure Boot is on'));
  else if (sys.secureBoot === false) rows.push(row('secureboot', 'UEFI and Secure Boot', 'pass', 'Supported, but switched off', 'Windows 11 will install. Switch Secure Boot on in the BIOS afterwards for full protection.'));
  else rows.push(row('secureboot', 'UEFI and Secure Boot', 'unsure', 'Could not be read', sys.isAdmin === false
    ? 'Run TM Toolset as administrator and scan again.'
    : 'This usually means the PC starts in legacy BIOS mode. The disk would need converting to GPT (mbr2gpt) and the BIOS switching to UEFI. Check msinfo32, "BIOS Mode".'));

  const build = num(sys.buildNumber);
  const already = build !== null && build >= 22000;
  const noVersion = !(build > 0); // not read: the PC may already be on Windows 11
  const hard = rows.filter((r) => r.state === 'fail' && r.hard);
  const firmware = rows.filter((r) => r.state === 'fail' && r.firmware);
  const unsure = rows.filter((r) => r.state === 'unsure');
  const names = (list) => list.map((r) => r.label).join(', ');

  let verdict; let title; let summary;
  if (hard.length) {
    verdict = 'no';
    title = already ? 'On Windows 11, but below the requirements' : 'Not eligible for Windows 11';
    summary = `Does not meet: ${names(hard)}.` + (already
      ? ' Windows 11 is installed anyway, so it may stop receiving updates.'
      // Extended Security Updates: Windows 10 22H2 only, only for a PC that is
      // enrolled, and only until the date rules.js holds.
      : esuUntil
        ? ` Options: replace the PC, or keep Windows 10 on Extended Security Updates, which only cover a PC that is enrolled and end on ${esuUntil}.`
        : ' The lasting option is to replace the PC.');
  } else if (unsure.length) {
    verdict = 'unsure';
    title = 'Could not tell yet';
    // "Everything else passes" only when something was read and passed.
    const passed = rows.some((r) => r.state === 'pass');
    summary = `Check: ${names(unsure)}.` + (firmware.length
      ? (passed ? ` Everything else passes except ${names(firmware)}, which is a BIOS setting.` : ` ${names(firmware)} is a BIOS setting to switch on.`)
      : passed ? ' Everything else passes.' : ' Nothing could be read, so scan again.');
  } else if (firmware.length) {
    verdict = 'firmware';
    title = already ? 'On Windows 11, with one BIOS setting to fix' : 'Ready after one BIOS setting';
    summary = `Switch on ${names(firmware)} in the BIOS, then this PC meets every requirement.`;
  } else {
    verdict = 'ready';
    title = already ? 'On Windows 11 and meets every requirement' : noVersion ? 'Meets every Windows 11 requirement' : 'Ready for Windows 11';
    summary = already ? 'Nothing to do.' : noVersion ? 'This PC meets every requirement. The Windows version could not be read, so check whether it is already on Windows 11.' : 'This PC meets every requirement. Back up first, then upgrade through Windows Update or the Installation Assistant.';
  }
  return { verdict, title, summary, already, rows, listUrl: REQS_URL };
}

const WORD = { pass: 'Pass', fail: 'Fail', unsure: 'Not sure' };

// Plain-text note for the ticket. Hardware facts only.
function noteText(result) {
  const r = result && Array.isArray(result.rows) ? result : assess({});
  const lines = [`Windows 11 readiness: ${r.title}`, r.summary, ''];
  for (const x of r.rows) {
    lines.push(`- ${x.label}: ${WORD[x.state] || x.state}${x.found ? ' (' + x.found + ')' : ''}${x.state !== 'pass' && x.fix ? '. ' + x.fix : ''}`);
  }
  return lines.join('\n');
}

module.exports = { assess, classifyCpu, cpuLabel, noteText, INTEL_LIST, AMD_LIST, REQS_URL };
