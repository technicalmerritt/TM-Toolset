'use strict';

// PC Builder: turn Target product titles (+ the "overview" filter features)
// into the specs the compatibility checks need. Target's titles are consistent,
// e.g. "Gigabyte B650M D3HP AMD AM5 Socket Motherboard, Micro-ATX, 4x DDR5 Slots,
// 2x M.2 Sockets". Anything we can't read is left null and shows as "Check",
// never guessed into a pass.
(function (root) {
  const lc = (s) => String(s || '').toLowerCase();

  function socketsIn(t) {
    const out = new Set();
    const s = String(t || '');
    if (/\bAM5\b/i.test(s)) out.add('AM5');
    if (/\bAM4\b/i.test(s)) out.add('AM4');
    // (?<!\d) rather than \b so "LGA1700" (no space) is found as well as "LGA 1700".
    for (const m of s.matchAll(/(?:LGA\s?|Intel\s+|Socket\s+)?(?<![\d.])(1851|1700|1200)(?![\d.])(?!\s?(?:mhz|mah|w\b|rpm|mm|mb|gb))/gi)) out.add(m[1]);
    if (/115x|1151|1155|1156/i.test(s)) out.add('115x');
    // "LGA1851/1700/1200" style lists
    for (const m of s.matchAll(/LGA\s?((?:\d{3,4}\/)+\d{3,4})/gi)) m[1].split('/').forEach((x) => { if (['1851', '1700', '1200'].includes(x)) out.add(x); });
    return [...out];
  }
  function formFactors(t) {
    const s = String(t || ''); const out = new Set();
    if (/\bE-?ATX\b/i.test(s)) out.add('E-ATX');
    if (/micro[- ]?atx|\bm-?atx\b|\bmatx\b/i.test(s)) out.add('Micro-ATX');
    if (/mini[- ]?itx|\bitx\b/i.test(s)) out.add('Mini-ITX');
    if (/(^|[^-a-z])ATX\b(?!\s?(?:3|12v|power))/i.test(s.replace(/E-?ATX|micro[- ]?atx|m-?atx/gi, ''))) out.add('ATX');
    return [...out];
  }
  function ddrIn(t) { const m = String(t || '').match(/\bDDR([345])\b/i); return m ? 'DDR' + m[1] : null; }
  function firstInt(re, t) { const m = String(t || '').match(re); return m ? parseInt(m[1], 10) : null; }

  // ---- processors ----
  function cpuSocketFromModel(t) {
    const s = String(t || '');
    let m = s.match(/Ryzen\s+[3579]\s+(\d{4})(X3D|XT|X|GT|G|GE|F)?/i);
    if (m) { const n = +m[1]; if (n >= 7000 && n < 10000) return 'AM5'; if (n >= 1000 && n < 6000) return 'AM4'; }
    if (/\bUltra\s+[579]\b[^,]*?\b2\d\d(?:K|KF|F|T)?\b/i.test(s)) return '1851';
    m = s.match(/Core\s+i[3579][\s-]+(1[0-4])\d{3}/i);
    if (m) { const g = +m[1]; if (g >= 12) return '1700'; if (g >= 10) return '1200'; }
    return null;
  }
  function parseCpu(p) {
    const t = p.title || ''; const all = t + ' ' + (p.overview || '');
    const named = socketsIn(t); const model = cpuSocketFromModel(t);
    const socket = model || named[0] || null;
    const ryzen = t.match(/Ryzen\s+[3579]\s+(\d{4})(X3D|XT|X|GT|G|GE|F)?/i);
    let igpu = null;
    if (/no graphics|without graphics/i.test(t)) igpu = false;
    else if (/\b(?:Core|Ultra|Intel)\b/i.test(t) && /\b(?:i[3579][\s-]+)?\d{3,5}K?F\b/i.test(t)) igpu = false;      // Intel F parts
    else if (ryzen) { const n = +ryzen[1], suf = (ryzen[2] || '').toUpperCase(); igpu = /G/.test(suf) || n >= 7000 ? suf !== 'F' : false; if (n === 3200 || n === 3400) igpu = /G/.test(suf); }
    else if (/radeon|uhd|intel graphics|integrated/i.test(t)) igpu = true;
    else if (/Core\s+i[3579]|\bUltra\s+[579]\b/i.test(t)) igpu = true;
    const cooler = /no fan|no cooler|without (a )?(fan|cooler)|tray/i.test(t) ? false : /cooler|wraith|laminar|with fan/i.test(t) ? true : null;
    return {
      socket, socketInferred: !named.length && !!model,
      tdp: firstInt(/\b(\d{2,3})\s?W\b/i, t),
      cores: firstInt(/(\d{1,2})[\s-]*cores?\b/i, all),
      igpu, cooler,
    };
  }

  // ---- motherboards ----
  function parseMb(p) {
    const t = p.title || '';
    const ff = formFactors(t);
    return {
      socket: socketsIn(t)[0] || null,
      ff: ff.includes('Micro-ATX') ? 'Micro-ATX' : ff.includes('Mini-ITX') ? 'Mini-ITX' : ff.includes('E-ATX') ? 'E-ATX' : ff.includes('ATX') ? 'ATX' : null,
      ddr: ddrIn(t),
      ramSlots: firstInt(/(\d)\s?x\s?DDR[45]\s*(?:DIMM\s*)?slots?/i, t),
      m2: firstInt(/(\d)\s?x\s?M\.?2/i, t) || (/\bM\.?2\b/i.test(t) ? 1 : 0),
      wifi: /wi-?fi|\bax\b|wireless/i.test(t),
      wifiGen: (() => { const m = t.match(/wi-?fi\s*([67]E?|5)\b/i); return m ? m[1].toUpperCase() : (/wi-?fi|wireless|\bax\b/i.test(t) ? '' : null); })(),
      lan: (() => { const m = t.match(/\b(\d+(?:\.\d)?)\s?G(?:b|bE|bps)?\s*(?:E\s*)?LAN\b|\b(\d+(?:\.\d)?)GbE\b/i); if (m) return (m[1] || m[2]) + ' Gb'; return /\bGbE\b|gigabit/i.test(t) ? '1 Gb' : null; })(),
      usbC: /USB-?C|Type-?C|USB4/i.test(t),
      usb4: /USB4/i.test(t),
      pcie5: /\bGEN\s?5\b|PCIe\s?5/i.test(t),
      hdmi: /HDMI/i.test(t), dp: /DisplayPort|\bDP\b/i.test(t), vga: /D-?Sub|VGA/i.test(t),
    };
  }

  // ---- memory ----
  function parseMem(p) {
    const t = p.title || '';
    const kit = t.match(/\(?\s*(\d)\s?x\s?(\d{1,3})\s?GB\s*\)?/i);
    const total = firstInt(/\b(\d{1,3})\s?GB\b/i, t);
    const sticks = kit ? +kit[1] : (/\bkit\b/i.test(t) ? 2 : 1);
    return { ddr: ddrIn(t), gb: kit ? (+kit[1]) * (+kit[2]) : total, sticks, sodimm: /so-?dimm/i.test(t), mhz: firstInt(/(\d{4})\s?(?:MHz|MT\/s)/i, t) };
  }

  // ---- storage ----
  function parseSsd(p) {
    const t = p.title || '';
    const tb = t.match(/\b(\d+(?:\.\d+)?)\s?TB/i); const gb = t.match(/\b(\d{3,4})\s?GB\b/i);
    const nvme = /nvme|pcie/i.test(t); const m2 = /m\.?2/i.test(t);
    return {
      tb: tb ? parseFloat(tb[1]) : gb ? parseInt(gb[1], 10) / 1000 : null,
      kind: nvme ? 'nvme' : m2 ? 'm2sata' : /3\.5"|3\.5 inch|rpm|hard drive/i.test(t) ? 'hdd' : /2\.5/i.test(t) ? 'sata' : null,
      m2,
      enterprise: /enterprise|surveillance|nas\b|skyhawk|purple|ironwolf/i.test(t),
    };
  }

  // ---- graphics ---- (chip lookup in the performance table)
  function parseGpu(p, gpuTable) {
    const t = p.title || '';
    const row = (gpuTable || []).find((g) => { try { return new RegExp(g.match, 'i').test(t); } catch { return false; } }) || null;
    return { chip: row ? row.key : null, index: row ? row.index : null, power: row ? row.boardPowerW : (firstInt(/(\d{2,3})\s?W\b/i, t) || null), vram: firstInt(/(\d{1,2})\s?GB/i, t), lowProfile: /low profile/i.test(t), workstation: /\b(pro|quadro|rtx\s?a\d{3,4})\b/i.test(t) && /professional|workstation|rtx\s?a\d/i.test(t) };
  }

  // ---- power supplies ----
  function parsePsu(p) {
    const t = p.title || '';
    let w = firstInt(/\b(\d{3,4})\s?W\b/i, t);
    if (!w) { const m = t.match(/\b(?:[A-Z]{1,4}-?)?(\d{3,4})(?:[A-Z]{1,3})?\b/); if (m && +m[1] >= 300 && +m[1] <= 1600) w = +m[1]; }
    // The tier named next to "80 Plus" wins. Without that wording only the
    // tier words that are never anything else count: "Silver Coating" is a
    // paint finish, and "80 PLUS White" is the basic certificate.
    const tier = (t.match(/80\s*(?:\+|plus)\s*(?:&\s*cybenetics\s*)?(titanium|platinum|gold|silver|bronze|white|standard)\b/i) || [])[1];
    const word = (tier || (/titanium/i.test(t) ? 'titanium' : /platinum/i.test(t) ? 'platinum' : /\bgold\b/i.test(t) ? 'gold' : /bronze/i.test(t) ? 'bronze' : '')).toLowerCase();
    const eff = word ? (word === 'standard' ? 'White' : word[0].toUpperCase() + word.slice(1)) : null;
    const ff = /\bSFX\b/i.test(t) ? 'SFX' : /\bTFX\b/i.test(t) ? 'TFX' : 'ATX';
    const known = /corsair|be quiet|seasonic|asus|gigabyte|msi|thermaltake|antec|deepcool|cooler master|fractal|asrock|nzxt|evga|super flower|fsp/i.test(t);
    const quality = (eff === 'Gold' || eff === 'Platinum' || eff === 'Titanium') ? 2 : ((eff === 'Bronze' || eff === 'Silver') && known) ? 1 : 0;
    // modular: true or false when the listing says so, null when it says nothing.
    // cert: the listing mentions 80 Plus at all, even with no tier named.
    return { watts: w, eff, ff, quality, modular: /non[\s-]*modular/i.test(t) ? false : /modular/i.test(t) ? true : null, cert: !!eff || /80\s*(?:\+|plus)/i.test(t), brand: known };
  }

  // ---- cases ----
  function parseCase(p) {
    const t = p.title || '';
    const ff = formFactors(t);
    let guess = null;
    if (!ff.length) { if (/micro tower|mini tower|m-?atx/i.test(t)) guess = ['Micro-ATX', 'Mini-ITX']; else if (/mid[- ]?tower|full tower/i.test(t)) guess = ['ATX', 'Micro-ATX', 'Mini-ITX']; }
    // ATX cases take smaller boards too.
    const takes = new Set(ff); if (takes.has('E-ATX')) takes.add('ATX'); if (takes.has('ATX')) { takes.add('Micro-ATX'); takes.add('Mini-ITX'); } if (takes.has('Micro-ATX')) takes.add('Mini-ITX');
    // Fans that come with the case: "3 x Pre-Installed PWM Fans", "with 2 x 120mm ... Fans",
    // "3x 120mm ARGB Fans", "6 Pre-Installed RGB Fans (4x 120mm + 2x 140mm)", "1 x 80mm Fan".
    // Only fans that come fitted count: "supports up to 11 x 140mm fans" is room, not fans.
    // Several sizes add up: "2 x 160mm / 1 x 120mm PWM Fans" is 3.
    let fans = null;
    for (const seg of t.split(/,|;|\s-\s/)) {
      if (!/\bfans?\b/i.test(seg) || /support|up to|optional|ready|capacity|mount/i.test(seg)) continue;
      const pre = seg.match(/(\d{1,2})\s*x?\s*pre-?installed/i);
      let n = pre ? +pre[1] : 0;
      if (!n) for (const m of seg.matchAll(/(\d{1,2})\s*x?\s*\d{2,3}\s?mm/gi)) n += +m[1];
      if (!n) { const w = seg.match(/(\d{1,2})\s*x?\s*(?:[A-Za-z!]+\s+){0,4}?fans?\b/i); if (w) n = +w[1]; }
      if (n > 0 && n <= 12) { fans = n; break; }
    }
    const size = /full[- ]?tower/i.test(t) ? 'Full tower' : /mid[- ]?tower/i.test(t) ? 'Mid tower' : /micro[- ]?tower/i.test(t) ? 'Micro tower' : /mini[- ]?tower/i.test(t) ? 'Mini tower' : /\bSFF\b|small form|compact desktop|slim/i.test(t) ? 'Small' : null;
    return {
      takes: takes.size ? [...takes] : null, guessed: guess, includesPsu: /with\s+\d{3}\s?W\s+PSU|psu included/i.test(t), server: /rackmount|\b\dU\b/i.test(t),
      rgb: /\b[AD]?-?RGB\b|infinity mirror/i.test(t), argb: /\b(?:ARGB|D-?RGB)\b/i.test(t),
      fans, usbC: /USB-?C|Type-?C/i.test(t),
      glass: /panoramic|curved (?:tempered )?glass|[23]-sided (?:curved )?(?:tempered )?glass/i.test(t) ? 'Panoramic glass' : /tempered glass|glass (side|panel|window)|glass front/i.test(t) ? 'Glass side' : /mesh/i.test(t) ? 'Mesh' : null,
      dual: /dual[- ]chamber/i.test(t), quiet: /sound[- ]?(?:damp|proof|insulat|absorb)/i.test(t),
      size, radiator: firstInt(/(\d{3})\s?mm\s*radiator/i, t), gpuMax: firstInt(/(\d{3})\s?mm\s*(?:GPU|graphics)/i, t),
      white: /\bwhite\b/i.test(t) && !/black\s*&\s*white/i.test(t),
    };
  }

  // ---- CPU coolers ----
  function parseCool(p) {
    const t = (p.title || '') + ' ' + (p.overview || '');
    const s = socketsIn(t);
    return { sockets: s.length ? s : null, universal: /universal socket|intel\/amd/i.test(t), liquid: /liquid|aio|\b(120|240|280|360|420)\s?mm\s+radiator/i.test(t), cpuCooler: /cpu/i.test(t) || /cooler/i.test(p.title || '') };
  }

  // Only a Windows licence counts: not Office, antivirus or "for Windows" software, and not upgrade keys.
  const NOT_WINDOWS = /office|norton|mcafee|kaspersky|bitdefender|eset|avast|antivirus|security|upgrade|\bfor windows\b|server|\bcal\b|remote desktop/i;
  function parseOs(p) {
    const t = p.title || '';
    const m = t.match(/windows\s*1[01]\s*(home|pro(?:fessional)?)/i);
    const windows = !!m && !NOT_WINDOWS.test(t);
    return { windows, edition: windows ? (/^pro/i.test(m[1]) ? 'Pro' : 'Home') : null, oem: /oem|dvd|coa/i.test(t) };
  }

  // Which listings belong in each slot at all (areas are broad: fans include case fans, etc.)
  function belongs(slot, p) {
    const t = lc(p.title);
    // Builder placeholders ("USE YOUR OWN GRAPHICS CARD - by selecting this...") aren't parts.
    if (/use your own|customer (supplied|to supply)|by selecting this|not required|no (graphics card|cooler) required/.test(t)) return false;
    switch (slot) {
      case 'cpu': return /processor|ryzen|core\s+(i\d|ultra)|\bultra\s+[579]\b/.test(t) && !/^[^,]*\b(cpu cooler|air cooler|liquid cooler|thermal paste|heatsink)\b/.test(t);
      case 'mb': return /motherboard/.test(t);
      case 'mem': return /dimm|memory|ddr[45]/.test(t) && !/so-?dimm|laptop|notebook|server|ecc|rdimm/.test(t);
      case 'ssd': return /ssd|nvme|hard drive|m\.2/.test(t) && !/enclosure|caddy|adapter|external|portable/.test(t);
      case 'gpu': return /graphics card|geforce|radeon|\barc\b|rtx|gtx|quadro/.test(t) && !/riser|bracket|cable|holder|support/.test(t);
      // Comes from Target's PSU area; some titles never say "power supply" (e.g. "be quiet! Pure Power 13 M 650W").
      case 'psu': return (/power supply|\bpsu\b/.test(t) || /\b\d{3,4}\s?w\b/.test(t)) && !/^[^,]*\b(cable|extension|adapter|sleeved|tester)\b/.test(t);
      // Comes from Target's case area: keep anything that isn't an obvious accessory or server chassis.
      case 'case': return !/rackmount|\b[1-4]u\b(?![\d\/])|^[^,]*\b(case fans?|fan hub|cable|dust filter|mod kit|riser|pci bracket)\b/.test(t);
      case 'cool': return /cpu|cooler/.test(t) && /cool/.test(t) && !/case fan|thermal (paste|pad)|fan controller|laptop/.test(t);
      case 'os': return /windows\s*1[01]\s*(home|pro)/.test(t) && !/office|norton|mcafee|kaspersky|bitdefender|eset|avast|antivirus|security|upgrade|\bfor windows\b|server|\bcal\b|remote desktop/.test(t);
      default: return false;
    }
  }

  function parse(slot, p, tables) {
    switch (slot) {
      case 'cpu': return parseCpu(p);
      case 'mb': return parseMb(p);
      case 'mem': return parseMem(p);
      case 'ssd': return parseSsd(p);
      case 'gpu': return parseGpu(p, tables && tables.gpus);
      case 'psu': return parsePsu(p);
      case 'case': return parseCase(p);
      case 'cool': return parseCool(p);
      case 'os': return parseOs(p);
      default: return {};
    }
  }

  const api = { parse, belongs, socketsIn, formFactors, ddrIn, cpuSocketFromModel };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TMPcbParse = api;
})(typeof window !== 'undefined' ? window : globalThis);
