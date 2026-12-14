'use strict';

// PC Builder engine: compatibility, power, FPS estimates, upgradability,
// pricing and the whole-build picker. Pure functions over parsed catalogue
// items so it can be tested outside the app.
(function (root) {
  const Parse = (typeof module === 'object' && module.exports) ? require('./pcbuilder-parse.js') : root.TMPcbParse;
  const SLOTS = ['cpu', 'mb', 'mem', 'ssd', 'gpu', 'psu', 'case', 'cool', 'os'];
  const REQUIRED = { cpu: 1, mb: 1, mem: 1, ssd: 1, psu: 1, case: 1 };

  // Choices that aren't Target products.
  const VIRTUAL = {
    gpu: { code: '__none', virtual: true, title: "None: use the processor's built-in graphics", price: 0, stock: 1, s: { none: true } },
    cool: { code: '__boxed', virtual: true, title: 'Use the cooler in the box', price: 0, stock: 1, s: { boxed: true } },
    os: { code: '__nowin', virtual: true, title: 'No Windows: customer has a licence', price: 0, stock: 1, s: { none: true } },
  };

  function rx(src) { try { return new RegExp(src, 'i'); } catch { return null; } }
  // Target titles are sometimes untidy ("Intel Core ( Ultra 7 Processor 265F", "(BX80768265)"):
  // tidy them before matching the performance tables.
  function tidy(title) { return String(title || '').replace(/\(\s*BX\w+\s*\)/gi, ' ').replace(/\(\s*/g, ' ').replace(/\bProcessor\b/gi, ' ').replace(/\s+/g, ' ').trim(); }
  function tableRow(table, field, title) { const t = tidy(title); for (const r of table || []) { const re = rx(r[field]); if (re && (re.test(t) || re.test(title))) return r; } return null; }

  // ---- catalogue ----
  function enrich(slot, items, data) {
    const out = [];
    for (const p of items || []) {
      if (!p || !p.code || !p.title || !Parse.belongs(slot, p)) continue;
      const s = Parse.parse(slot, p, { gpus: data.GPUS });
      if (slot === 'mem' && s.sodimm) continue;
      if (slot === 'case' && s.server) continue;
      if (slot === 'gpu' && !s.chip && !/geforce|radeon|arc|rtx|gtx|quadro/i.test(p.title)) continue;
      if (slot === 'cool' && s.cpuCooler === false) continue;
      if (slot === 'gpu' && !s.chip) { const r = tableRow(data.GPUS, 'match', p.title); if (r) { s.chip = r.key; s.index = r.index; s.power = r.boardPowerW; if (!s.vram && r.vramGB) s.vram = r.vramGB; } }
      if (slot === 'cpu') { const r = tableRow(data.CPUS, 'match', p.title); s.perf = r ? r.index : null; if (!s.cores && r) s.cores = r.cores; const ig = s.igpu ? tableRow(data.IGPUS, 'cpuMatch', p.title) : null; s.igpuIndex = ig ? ig.index : (s.igpu ? 5 : 0); s.igpuName = ig ? ig.key : null; }
      out.push(Object.assign({}, p, { s, slot }));
    }
    return out;
  }

  // ---- power ----
  function cpuWatts(cpu) {
    if (!cpu || cpu.virtual) return 0;
    if (cpu.s.tdp) return cpu.s.tdp;
    const t = cpu.title || '';
    if (/X3D/i.test(t)) return 120; if (/\d{4,5}K/i.test(t) || /Ultra\s*[79]/i.test(t)) return 125; if (/\d{4}X\b/i.test(t)) return 105;
    return 65;
  }
  // Built-in graphics need a video socket on the board. Target titles list the ports
  // ("1x HDMI Port"); a board listing none gets a check, not a refusal.
  function noVideo(mb) { return !!(mb && !mb.virtual && mb.s && !mb.s.hdmi && !mb.s.dp && !mb.s.vga && !/\bDVI\b|USB4|thunderbolt/i.test(mb.title || '')); }
  function gpuWatts(gpu) { return gpu && !gpu.virtual ? (gpu.s.power || 150) : 0; }
  function powerNeed(sel) { return Math.round((cpuWatts(sel.cpu) + gpuWatts(sel.gpu) + 60) / 10) * 10; }

  // ---- FPS ----
  function estFps(cpu, gpu, gameKey, tgt, data) {
    const g = data.GAMES[gameKey]; if (!g || !cpu) return { fps: 0, limit: '', known: false };
    const dedicated = gpu && !gpu.virtual;
    const idx = dedicated ? gpu.s.index : cpu.s.igpuIndex;
    if (!idx) return { fps: 0, limit: dedicated ? 'graphics card' : 'built-in graphics', known: !!dedicated && gpu.s.index != null };
    const M = data.FPS_MODEL || { gpuExp: 1, resExp: {}, igpu: 1, soft: 0, vram: 0.6 };
    const resF = tgt.res === '2160' ? g.res2160 : tgt.res === '1440' ? g.res1440 : 1;
    // Fitted to published benchmarks: frame rate grows a little slower than the
    // graphics index (exponent under 1), more steeply at 4K, and integrated
    // graphics fall short of their index because they share system memory.
    const ex = (g.gpuExp != null ? g.gpuExp : M.gpuExp) + ((M.resExp && M.resExp[tgt.res]) || 0);
    const gpuFps = g.base1080High * Math.pow(idx / 100, ex) * (g.settings[tgt.set] || 1) * resF * (dedicated ? 1 : (g.igpu != null ? g.igpu : (M.igpu || 1)));
    const cpuFps = g.cpuCap * ((g.cpuCapSet && g.cpuCapSet[tgt.set]) || 1) * (cpu.s.perf || 70) / 100;
    // Neither part is a hard wall: near the crossover both hold the frame rate back.
    let fps = M.soft ? Math.pow(Math.pow(gpuFps, -M.soft) + Math.pow(cpuFps, -M.soft), -1 / M.soft) : Math.min(gpuFps, cpuFps);
    // Too little video memory: flagged whenever settings need more; it costs frames
    // mainly at Ultra and 4K (8 GB cards keep up at 1080p High in the benchmarks).
    const vram = dedicated ? gpu.s.vram : null;
    const vramShort = vram && g.minVramGB && vram < g.minVramGB && tgt.set !== 'low';
    if (vramShort && (tgt.set === 'ultra' || tgt.res === '2160')) fps *= (M.vram || 0.6);
    if (g.fpsCap) fps = Math.min(fps, g.fpsCap);
    return { fps: Math.round(fps), limit: gpuFps <= cpuFps ? (dedicated ? 'graphics card' : 'built-in graphics') : 'processor', known: !!(cpu.s.perf && (dedicated ? gpu.s.index : true)), vramShort: !!vramShort };
  }
  function worst(cpu, gpu, tgt, data) {
    let w = null;
    for (const k of tgt.games) { const e = estFps(cpu, gpu, k, tgt, data); if (!w || e.fps < w.fps) w = Object.assign({ game: k }, e); }
    return w;
  }

  // ---- compatibility ----
  // Returns ['ok' | 'check' | 'no', reason].
  // ---- processor vs board chipset ----
  // Same socket isn't enough: e.g. B550/A520 boards can't run Ryzen 3000G/2000G
  // APUs or Ryzen 1000/2000, and older chipsets need a BIOS update for newer
  // processors. Returns null (no opinion) or ['no'|'check', reason].
  function chipsetOf(mb) { const m = String((mb && mb.title) || '').match(/\b([ABHXZ]\d{3})E?(?=[A-Z]{0,2}(?:\b|[-\s/+])|$)/i); return m ? m[1].toUpperCase() : ''; }
  // Families by silicon (from AMD's AM4/AM5 tables, Intel's BIOS guidance and
  // board makers' CPU lists, checked Dec 2026).
  function cpuFamily(cpu) {
    const t = String((cpu && cpu.title) || '');
    if (/Athlon/i.test(t)) return 'raven';
    let m = t.match(/Ryzen\s*[3579]\s*(?:PRO\s*)?(\d{4})\s*([A-Z0-9]*)/i);
    if (m) {
      const n = +m[1], suf = m[2].toUpperCase(), g = /G/.test(suf);
      if (n >= 9000 && n < 10000) return 'am5-9000';
      if (n >= 8000 && n < 9000) return 'am5-8000';
      if (n >= 7000 && n < 8000) return 'am5-7000';
      if (n >= 5000 && n < 6000) return 'zen3';
      if (n >= 4000 && n < 5000) return 'zen2apu';
      if (n >= 3000 && n < 4000) return g ? 'picasso' : 'zen2';
      if (n >= 2000 && n < 3000) return g ? 'raven' : 'zenplus';
      if (n >= 1000 && n < 2000) return 'zen1';
    }
    if (/\bCore\s*[357]\s*1[2-9]0F?\b/i.test(t) && !/Ultra/i.test(t)) return 'intel-core-120';
    m = t.match(/\bi[3579][-\s]?(1[234])\d{3}/i); if (m) return 'intel-' + m[1];
    if (/Ultra\s*[3579]\b[^0-9]{0,20}2\d{2}[A-Z]*\s*Plus/i.test(t)) return 'intel-ultra2plus';
    if (/Ultra\s*[3579]\b[^0-9]{0,20}2\d{2}[A-Z]*/i.test(t)) return 'intel-ultra2';
    return '';
  }
  function cpuModel(cpu) { const m = String((cpu && cpu.title) || '').match(/Ryzen\s*[3579]\s*(?:PRO\s*)?(\d{4}\s*[A-Z0-9]*)/i); return m ? m[1].replace(/\s+/g, '').toUpperCase() : ''; }
  // Chips released after most boards' factory BIOS: need a BIOS that lists them.
  const LATE_ZEN3 = /^(5600XT|5600T|5500X3D|5600X3D|5700X3D|5500GT|5600GT)$/;
  const LATE_9000 = /^(9500F|9700F|9850X3D|9950X3D)$/;
  const HOT_AM5 = /^(7900X|7950X|9950X|9950X3D)$/; // 170 W: many A620 boards can't run them
  function boardCpu(cpu, mb) {
    if (!cpu || !mb) return null;
    const cs = chipsetOf(mb), fam = cpuFamily(cpu); if (!cs || !fam) return null;
    const model = cpuModel(cpu);
    const name = (cpu.title.match(/(Ryzen\s*[3579]\s*\d{4}\w*|Athlon\s*\w+|Core\s*[357]\s*1\d0F?|i[3579][-\s]?\d{4,5}\w*|Ultra\s*[3579][^,]{0,20}?2\d{2}\w*(?:\s*Plus)?)/i) || [])[1] || 'this processor';
    const no = (why) => ['no', why], chk = (why) => ['check', why];
    const bios = (why) => chk(why + ': flash the BIOS before building, or check the board’s BIOS version on the box');
    // AM4
    if (/^(A520|B550)$/.test(cs)) {
      if (['zen1', 'zenplus', 'raven', 'picasso'].includes(fam)) return no(cs + ' boards don’t support the ' + name + ' (it won’t start)');
      if (fam === 'zen3' && LATE_ZEN3.test(model)) return bios('The ' + name + ' needs a recent BIOS');
      return null;
    }
    if (cs === 'X570') {
      if (fam === 'zen1' || fam === 'raven') return no('X570 boards don’t support the ' + name);
      if (fam === 'zen3' && LATE_ZEN3.test(model)) return bios('The ' + name + ' needs a recent BIOS');
      return null;
    }
    if (/^(B450|X470)$/.test(cs)) {
      if (fam === 'zen2apu' || fam === 'zen3') return bios(cs + ' boards need a BIOS update for the ' + name);
      if (/Athlon\s*(Gold\s*|Silver\s*)?3000G/i.test(cpu.title)) return bios('The Athlon 3000G needs a late BIOS on ' + cs);
      return null;
    }
    if (/^(A320|B350|X370)$/.test(cs)) { if (['zen2', 'zen2apu', 'zen3'].includes(fam)) return chk(cs + ' boards only run the ' + name + ' with a BIOS update, and not every board got one: check the board’s CPU list'); return null; }
    // AM5
    if (/^(A620|B650|X670)$/.test(cs)) {
      if (cs === 'A620' && HOT_AM5.test(model)) return no('Most A620 boards can’t power the ' + name + ' (170 W)');
      if (fam === 'am5-8000' || fam === 'am5-9000') return bios(cs + ' boards need a newer BIOS for the ' + name + (cs === 'A620' ? ', and many A620 boards can’t update it without a working processor' : ''));
      return null;
    }
    if (/^(B840|B850|X870)$/.test(cs)) { if (fam === 'am5-9000' && LATE_9000.test(model)) return bios('The ' + name + ' needs a 2025 or later BIOS'); return null; }
    // Intel
    if (/^(H610|B660|H670|Z690)$/.test(cs) && ['intel-13', 'intel-14', 'intel-core-120'].includes(fam)) return bios(cs + ' boards need a BIOS update for the ' + name);
    if (/^(B760|H770|Z790)$/.test(cs) && ['intel-14', 'intel-core-120'].includes(fam)) return bios(cs + ' boards made before late 2023 need a BIOS update for the ' + name);
    if (/^(H810|B860|Z890)$/.test(cs) && fam === 'intel-ultra2plus') return bios('The ' + name + ' needs a 2026 BIOS');
    return null;
  }

  // Slim cases that only take a small (TFX/SFX) power supply.
  function smallPsuCase(k) { const t = (k && k.title) || ''; return /\b(TFX|SFX)\b/i.test(t) && !/\bATX\s+(PSU|power)/i.test(t); }
  function fit(slot, p, sel) {
    const s = p.s || {}; const cpu = sel.cpu, mb = sel.mb, mem = sel.mem, kase = sel.case;
    switch (slot) {
      case 'cpu':
        if (!s.socket) return ['check', "Listing doesn't name the socket"];
        if (mb && mb.s.socket && mb.s.socket !== s.socket) return ['no', 'The chosen board is ' + mb.s.socket];
        { const bc = boardCpu(p, mb); if (bc) return bc; }
        return ['ok', s.socket + (s.socketInferred ? ' (from the model name)' : '') + (s.cores ? ' · ' + s.cores + ' cores' : '')];
      case 'mb': {
        if (!s.socket) return ['check', "Listing doesn't name the socket"];
        if (cpu && cpu.s.socket && cpu.s.socket !== s.socket) return ['no', 'Needs a ' + cpu.s.socket + ' board for the chosen processor'];
        { const bc = boardCpu(cpu, p); if (bc) return bc; }
        if (kase && kase.s.takes && s.ff && !kase.s.takes.includes(s.ff)) return ['no', s.ff + " board won't fit the chosen case"];
        if (sel.gpu && sel.gpu.virtual && cpu && cpu.s.igpu && noVideo(p)) return ['check', 'No HDMI or DisplayPort listed, and the build uses the built-in graphics'];
        if (mem && mem.s.ddr && s.ddr && mem.s.ddr !== s.ddr) return ['check', 'Takes ' + s.ddr + '; the chosen memory is ' + mem.s.ddr + ' (memory will change)'];
        if (mem && s.ramSlots && mem.s.sticks > s.ramSlots) return ['no', 'Only ' + s.ramSlots + ' memory slots for a ' + mem.s.sticks + '-stick kit'];
        return ['ok', [s.socket, s.ff, s.ddr].filter(Boolean).join(' · ')];
      }
      case 'mem':
        if (!s.ddr) return ['check', "Listing doesn't say DDR4 or DDR5"];
        if (mb && mb.s.ddr && mb.s.ddr !== s.ddr) return ['no', 'The board takes ' + mb.s.ddr];
        if (mb && mb.s.ramSlots && s.sticks > mb.s.ramSlots) return ['no', 'The board has ' + mb.s.ramSlots + ' memory slots'];
        return ['ok', s.ddr + (s.gb ? ' · ' + s.gb + 'GB' : '')];
      case 'ssd':
        if (s.kind === 'nvme' || s.kind === 'm2sata') { if (mb && mb.s.m2 === 0) return ['no', 'The board has no M.2 slot']; return ['ok', (s.tb >= 1 ? s.tb + 'TB' : Math.round((s.tb || 0) * 1000) + 'GB') + ' · M.2']; }
        if (s.kind === 'hdd') return ['check', 'Hard drive: fine as a second drive, slow as the only one'];
        return ['ok', s.tb ? s.tb + 'TB' : ''];
      case 'gpu':
        if (s.none) { if (!cpu) return ['check', 'Choose a processor first']; if (cpu.s.igpu && noVideo(mb)) return ['check', 'The board lists no HDMI or DisplayPort for the built-in graphics. Check the board, or add a graphics card']; return cpu.s.igpu ? ['ok', 'Processor has built-in graphics' + (cpu.s.igpuName ? ' (' + cpu.s.igpuName + ')' : '')] : ['no', 'This processor has no graphics. Add a card']; }
        if (s.chip && cpu && cpu.s.perf && s.index && s.index > Math.max(45, cpu.s.perf * 1.8)) return ['check', 'Much faster than the processor can keep up with: frame rates will be held back'];
        return s.chip ? ['ok', s.chip + ' · about ' + (s.power || '?') + ' W'] : ['check', "Couldn't identify the graphics chip"];
      case 'psu': {
        if (!s.watts) return ['check', "Listing doesn't give the wattage"];
        const need = powerNeed(sel);
        if (s.ff === 'ATX' && kase && smallPsuCase(kase)) return ['no', 'The chosen case only takes a small TFX/SFX power supply'];
        if (s.ff !== 'ATX' && kase && !/tfx|sfx|slim|small/i.test(kase.title)) return ['check', s.ff + ' supply: check it suits the case'];
        return s.watts >= need * 1.4 ? ['ok', s.watts + ' W for about ' + need + ' W of load'] : s.watts >= need ? ['check', 'Enough, but under 40% headroom (about ' + need + ' W load)'] : ['no', 'Too small: about ' + need + ' W of load'];
      }
      case 'case':
        if (sel.psu && sel.psu.s && sel.psu.s.ff === 'ATX' && smallPsuCase(p)) return ['no', 'Only takes a small TFX/SFX power supply; the chosen one is ATX'];
        if (!s.takes && !s.guessed) return ['check', "Listing doesn't say which boards fit. Check before quoting"];
        if (sel.gpu && !sel.gpu.virtual && gpuWatts(sel.gpu) >= 200 && s.takes && !s.takes.includes('ATX')) return ['check', 'Small case for a big graphics card: check the card length fits'];
        if (mb && mb.s.ff) { if (s.takes) return s.takes.includes(mb.s.ff) ? ['ok', 'Takes ' + mb.s.ff + (s.includesPsu ? ' · power supply included' : '')] : ['no', 'Too small for a ' + mb.s.ff + ' board']; return s.guessed.includes(mb.s.ff) ? ['check', 'Probably takes ' + mb.s.ff + ' (from "' + (/mid/i.test(p.title) ? 'Mid Tower' : 'Micro Tower') + '"). Check'] : ['no', 'Probably too small for a ' + mb.s.ff + ' board']; }
        return ['ok', s.takes ? 'Takes ' + s.takes.join(', ') : ''];
      case 'cool':
        if (s.boxed) { if (!cpu) return ['check', 'Choose a processor first']; return cpu.s.cooler === true ? ['ok', 'Processor comes with a cooler'] : cpu.s.cooler === false ? ['no', 'This processor has no cooler in the box'] : ['check', "Listing doesn't say whether a cooler is included"]; }
        if (!cpu || !cpu.s.socket) return ['check', 'Choose a processor first'];
        if (s.sockets) return s.sockets.includes(cpu.s.socket) ? ['ok', 'Supports ' + cpu.s.socket] : ['no', 'No ' + cpu.s.socket + ' bracket listed'];
        return ['check', 'Listing says "' + (s.universal ? 'universal / Intel/AMD' : 'no sockets') + '": check it includes ' + cpu.s.socket];
      case 'os':
        return s.none ? ['ok', 'Customer supplies a licence'] : ['ok', 'Windows 11' + (s.edition ? ' ' + s.edition : '')];
      default: return ['ok', ''];
    }
  }
  function checks(sel) {
    const out = [];
    for (const k of SLOTS) { const p = sel[k]; if (!p) { if (REQUIRED[k]) out.push([k, ['check', 'Not chosen yet']]); continue; } const f = fit(k, p, sel); if (f[0] !== 'ok') out.push([k, f]); }
    return out;
  }

  // ---- upgradability ----
  function upgradeOf(sel, data) {
    const cpu = sel.cpu, mb = sel.mb, mem = sel.mem, psu = sel.psu, notes = [];
    if (!cpu || !mb) return { score: 0, notes };
    const pl = data.PLATFORM[cpu.s.socket] || [0, 'Platform outlook unknown'];
    notes.push([pl[0] >= 2 ? 'ok' : 'check', pl[1]]);
    const slots = mb.s.ramSlots || 2; const used = mem ? (mem.s.sticks || 1) : 0; const free = slots - used;
    notes.push([free > 0 ? 'ok' : 'check', free > 0 ? free + ' memory slot' + (free > 1 ? 's' : '') + ' free to add more' : 'All memory slots used: adding memory means replacing it']);
    const m2 = (mb.s.m2 || 0) - 1;
    notes.push([m2 > 0 ? 'ok' : 'check', m2 > 0 ? 'Spare M.2 slot for a second SSD' : 'No spare M.2 slot']);
    const room = psu && psu.s.watts && psu.s.watts >= (cpuWatts(cpu) + 250 + 60) * 1.25;
    notes.push([room ? 'ok' : 'check', room ? 'Power supply has room for a bigger graphics card' : 'A bigger graphics card would need a bigger power supply']);
    return { score: pl[0] + (free > 0 ? 1 : 0) + (m2 > 0 ? 1 : 0) + (room ? 1 : 0), notes };
  }

  // ---- needs from tier + uses ----
  function needs(tgt, data) {
    const T = data.TIERS[tgt.tier] || data.TIERS.mid;
    const n = { ram: T.ram, cores: 0, ssd: T.ssd, gpu: false, gpuMin: 0 };
    for (const u of tgt.uses || []) { const x = data.USES[u]; if (!x) continue; n.ram = Math.max(n.ram, x.ram || 0); n.cores = Math.max(n.cores, x.cores || 0); n.ssd = Math.max(n.ssd, x.ssd || 0); n.gpu = n.gpu || !!x.gpu; n.gpuMin = Math.max(n.gpuMin, x.gpuMin || 0); }
    return n;
  }

  // ---- pricing ----
  // Every customer-facing line is rounded to the penny and the total is the sum of
  // those lines, so a quote always adds up exactly.
  const pennies = (n) => Math.round((Number(n) || 0) * 100) / 100;
  // Markup per part type: thin on parts customers price-check (processors,
  // graphics), more on cases, coolers and power supplies (UK trade research,
  // December 2026). Older settings with a single markupPct still work.
  const DEFAULT_MARKUPS = { cpu: 6, gpu: 6, mb: 12, mem: 15, ssd: 12, psu: 20, case: 25, cool: 25, os: 10 };
  const PROFIT_DEFAULTS = { cardFeePct: 2, warrantyPct: 1.5, targetBuildFee: 35, targetCarriage: 6, carriageFreeOver: 500 };
  function markupFor(slot, st) {
    const m = st && st.markups; const v = m && Number(m[slot]);
    if (m && isFinite(v)) return v;
    if (st && !m && isFinite(Number(st.markupPct))) return Number(st.markupPct);
    return DEFAULT_MARKUPS[slot] != null ? DEFAULT_MARKUPS[slot] : 15;
  }
  function sellPrice(p, st, slot) { return p && p.price ? pennies(p.price * (1 + markupFor(slot || p.slot, st) / 100) * (st.includeVat === false ? 1 : 1.2)) : 0; }
  function feePrice(st) { return pennies((st.buildFee || 0) * (st.includeVat === false ? 1 : 1.2)); }
  function price(sel, st) {
    let trade = 0, parts = 0;
    for (const k of SLOTS) { const p = sel[k]; if (p && !p.virtual && p.price) { trade += p.price; parts += sellPrice(p, st, k); } }
    parts = pennies(parts); const fee = feePrice(st);
    const total = pennies(parts + fee);
    const net = st.includeVat === false ? total : pennies(total / 1.2);
    return { trade: pennies(trade), parts, fee, net, vat: pennies(total - net), total, margin: pennies(net - trade), incVat: st.includeVat !== false };
  }
  // What the shop actually keeps, ex VAT: the customer price less trade cost,
  // card fees, a warranty allowance, Target carriage on small orders and, when
  // Target builds it, Target's build charge. Shown on the trade view only.
  function profit(sel, st) {
    const pr = price(sel, st); const c = Object.assign({}, PROFIT_DEFAULTS, st || {});
    const num = (v, d) => (isFinite(Number(v)) ? Number(v) : d);
    const target = st && st.whoBuilds === 'target';
    const lines = [['Target trade cost', pr.trade]];
    const carriage = pr.trade > 0 && pr.trade < num(c.carriageFreeOver, 500) ? num(c.targetCarriage, 6) : 0;
    if (carriage) lines.push(['Target delivery (orders under ' + '£' + num(c.carriageFreeOver, 500) + ')', carriage]);
    if (target) lines.push(['Target build charge', num(c.targetBuildFee, 35)]);
    // The customer pays the VAT-inclusive price by card, whichever way prices are shown.
    const card = pennies((pr.incVat ? pr.total : pr.total * 1.2) * num(c.cardFeePct, 2) / 100); if (card) lines.push(['Card fees (' + num(c.cardFeePct, 2) + '%)', card]);
    const warr = pennies(pr.trade * num(c.warrantyPct, 1.5) / 100); if (warr) lines.push(['Warranty (' + num(c.warrantyPct, 1.5) + '% of parts)', warr]);
    const costs = pennies(lines.reduce((a, l) => a + l[1], 0));
    const keep = pennies(pr.net - costs);
    return { net: pr.net, costs, lines, profit: keep, pct: pr.net ? Math.round(keep / pr.net * 1000) / 10 : 0, loss: keep < 0, thin: keep >= 0 && pr.net > 0 && keep / pr.net < 0.08 };
  }

  // Short, plain names: "RTX 5060 8 GB" + "Gigabyte Aero OC" instead of the
  // full Target title. Falls back to the title's first clause.
  const GENERIC = /\b(graphics card|processor|motherboard|desktop memory|memory kit|memory|power supply unit|power supply|psu|cpu cooler|air cooler|case|pc case|gaming case|chassis|solid state drive|internal|nvidia|amd|intel|geforce|radeon|with|socket|ultra durable)\b/gi;
  function brandOf(title) { const w = String(title || '').trim().split(/\s+/); return w[0] && !/^\d/.test(w[0]) ? w[0].replace(/[(),]/g, '') : ''; }
  function shortName(slot, p) {
    if (!p) return { name: '', brand: '' };
    const t = String(p.title || ''); const s = p.s || {}; const first = t.split(',')[0].replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    const brand = brandOf(t);
    const model = first.replace(GENERIC, ' ').replace(/\s+/g, ' ').trim();
    const cut = (x, n) => (x.length > n ? x.slice(0, n - 1).trim() + '…' : x);
    let name = '';
    if (p.virtual) return { name: p.title, brand: '' };
    if (slot === 'cpu') { const m = tidy(t).match(/(Ryzen\s*\d\s*(?:PRO\s*)?\d{4}\w*(?:\s*X3D)?|Core\s*Ultra\s*\d\s*\d{3}\w*(?:\s*Plus)?|Ultra\s*\d\s*\d{3}\w*|Core\s*i\d[-\s]?\d{4,5}\w*|i\d[-\s]\d{4,5}\w*|Core\s*\d\s*\d{3}\w*|Athlon\s*\w+|Pentium\s*\w+|Celeron\s*\w+)/i); name = m ? m[1].replace(/\s+/g, ' ') : cut(model, 34); if (/^i\d/i.test(name)) name = 'Core ' + name; return { name: (/ryzen|athlon/i.test(name) ? 'AMD ' : /core|ultra|pentium|celeron/i.test(name) ? 'Intel ' : '') + name.replace(/^Ultra/i, 'Core Ultra'), brand: s.cores ? s.cores + ' cores' : '' }; }
    if (slot === 'gpu' && s.chip) name = /\dGB/i.test(s.chip) ? s.chip.replace(/(\d+)GB/i, '$1 GB') : s.chip + (s.vram ? ' ' + s.vram + ' GB' : '');
    else if (slot === 'mem' && s.gb) { const k = t.match(/(\d)\s?x\s?(\d{1,3})\s?GB/i); name = s.gb + ' GB ' + (s.ddr || '') + (s.mhz ? '-' + s.mhz : '') + (k ? ' (' + k[1] + '× ' + k[2] + ' GB)' : ''); }
    else if (slot === 'ssd' && s.tb) name = (s.tb >= 1 ? s.tb + ' TB' : Math.round(s.tb * 1000) + ' GB') + (s.kind === 'nvme' ? ' NVMe SSD' : s.kind === 'hdd' ? ' hard drive' : ' SSD');
    else if (slot === 'psu' && s.watts) name = s.watts + ' W' + (s.eff ? ' 80+ ' + s.eff : '') + (s.modular ? ', modular' : '');
    else if (slot === 'mb') { const cs = chipsetOf(p); name = [cs, s.ff, s.ddr].filter(Boolean).join(' ') || cut(model, 34); }
    else if (slot === 'case') name = [s.size || (s.takes && s.takes[0] ? s.takes[0] + ' case' : 'Case'), s.glass && s.glass !== 'Mesh' ? s.glass.toLowerCase() : s.glass === 'Mesh' ? 'mesh front' : ''].filter(Boolean).join(', ');
    else if (slot === 'cool') { const mm = (t.match(/\b(120|240|280|360|420)\s?mm\b|\b(240|280|360|420)\b/gi) || []).map((x) => parseInt(x, 10)).sort((x, y) => y - x); name = s.liquid ? (mm[0] ? mm[0] + ' mm liquid cooler' : 'Liquid cooler') : (/low[- ]profile/i.test(t) ? 'Low-profile air cooler' : 'Tower air cooler'); }
    else if (slot === 'os' && s.windows) name = 'Windows 11 ' + (s.edition || '');
    if (!name) return { name: cut(model, 40), brand };
    // Brand line: maker plus the model words left once the spec words are removed.
    let line = model.replace(new RegExp('\\b(' + [s.chip, s.ddr, s.watts ? s.watts + ' ?W' : '', s.eff, 'DDR[45]', '\\d+\\s?GB', '\\d+(\\.\\d)?\\s?TB', 'NVMe', 'M\\.2', 'Micro[- ]?ATX', 'Mini[- ]?ITX', 'ATX', 'Mid Tower', 'Micro Tower', 'Mini Tower', 'Full Tower', '80\\s?\\+?\\s?(Plus)?', 'Bronze', 'Gold', 'Platinum', 'Titanium', 'PCIe', 'Gen\\s?\\d', '\\d{4}\\s?MHz', 'CL\\d+', 'Kit', 'Black', 'White', 'Windows 11', 'Home', 'Pro', '64-?bit', 'OEM', 'DVD', 'CPU', '\\d{2,3}\\s?mm', 'PWM', 'Fans?', '\\d\\s?Heat\\s?pipes?', 'Heatpipes?', 'Liquid', 'AIO', '1700', '1851', '1200', 'AM4', 'AM5', 'LGA\\d+', '2\\.5\\s?(Inch|\\")', 'SATA', 'Tempered Glass', 'Glass', 'Windows?', 'A?RGB', 'Dual-?Chamber', 'Gaming', 'System', 'Interface', 'U-?DIMM', 'DIMM', 'Desktop', 'No Heatsink', 'Heatsink', 'Low Profile', 'Rev\\.?\\s?\\d(\\.\\d)?', 'GDDR\\d\\w*', 'V\\d', 'Certified', 'Fully', '-?Modular', 'Semi', 'USB\\s?\\d(\\.\\d)?', 'Type-?C', 'USB-?C'].filter(Boolean).join('|') + ')\\b', 'gi'), ' ').replace(/\s+/g, ' ').trim();
    // Drop supplier part numbers (long codes with digits) and stray punctuation.
    line = line.split(' ').filter((w) => !(w.length >= 12 && !w.includes('/') && (w.match(/\d/g) || []).length >= 4 && /[A-Z]/.test(w) && w === w.toUpperCase())).join(' ').replace(/\s[-/+&]+(?=\s|$)/g, '').replace(/\s+/g, ' ').trim();
    if (brand && !line.toLowerCase().startsWith(brand.toLowerCase())) line = brand + ' ' + line;
    return { name, brand: cut(line, 38) };
  }

  // ---- whole-build picker ----
  // Every in-stock processor x graphics option (built-in graphics included) is
  // tried with compatible boards, memory, storage, case, cooler and PSU that
  // meet the tier's floors. Budget/Mid: cheapest that hits every target (with
  // upgradability worth upgWeight GBP of trade per point when on). High-end:
  // fastest, then most upgradable, then cheapest.
  function autoBuild(cat, tgt, data, keep) {
    const T = data.TIERS[tgt.tier] || data.TIERS.mid; const N = needs(tgt, data);
    // Locked parts ("keep this part") stay; everything else is picked around them.
    const K = keep || {}; const locked = (slot, list) => (K[slot] ? [K[slot]] : list);
    const inStock = (arr) => (arr || []).filter((p) => p.stock > 0 && p.price > 0);
    const cheap = (arr) => arr.slice().sort((a, b) => a.price - b.price);
    const minCores = Math.max(N.cores || 0, T.minCores || 0);
    const cpus = K.cpu ? [K.cpu] : inStock(cat.cpu).filter((c) => c.s.socket && (c.s.cores || 0) >= minCores && (c.s.perf || 0) >= (T.minCpu || 0));
    // Halo cards (RTX 5090 class) only when nothing else can reach the target.
    const allGpus = inStock(cat.gpu).filter((g) => g.s.index && !g.s.workstation);
    const gpus = locked('gpu', [VIRTUAL.gpu].concat(allGpus.filter((g) => g.s.index < 230)));
    const halo = K.gpu ? [] : allGpus.filter((g) => g.s.index >= 230);
    const boards = locked('mb', inStock(cat.mb).filter((m) => m.s.socket && m.s.ff && m.s.ddr));
    const mems = inStock(cat.mem).filter((r) => r.s.ddr && r.s.gb >= N.ram);
    const ssds = K.ssd ? [K.ssd] : cheap(inStock(cat.ssd).filter((d) => d.s.tb >= N.ssd && (d.s.kind === 'nvme') && !d.s.enterprise));
    const cases = K.case ? [K.case] : cheap(inStock(cat.case).filter((k) => k.s.takes && !k.s.includesPsu && !smallPsuCase(k)));
    const coolers = cheap(inStock(cat.cool).filter((f) => f.s.sockets && !f.s.liquid));
    // A locked small-form case needs a TFX/SFX supply; a case that comes with its own supply can't take another.
    if (K.case && K.case.s && K.case.s.includesPsu && !K.psu) return { ok: false, msg: 'The locked case comes with its own power supply. Unlock the case, or choose the parts by hand.' };
    const smallCase = !!(K.case && smallPsuCase(K.case));
    const psus = K.psu ? [K.psu] : cheap(inStock(cat.psu).filter((x) => x.s.watts && (smallCase ? x.s.ff && x.s.ff !== 'ATX' : x.s.ff === 'ATX') && (smallCase || x.s.quality >= T.psuQ)));
    if (!cpus.length || !boards.length || !mems.length || !ssds.length || !cases.length || !psus.length) return { ok: false, msg: 'Not enough parts in stock to build from yet. Check the Target catalogue has loaded.' };

    // Per socket+ddr: a few cheap boards plus the most upgradable cheap one.
    const boardSets = {};
    for (const m of cheap(boards)) { const k = m.s.socket + '|' + m.s.ddr; (boardSets[k] = boardSets[k] || []).push(m); }
    // A few cheap boards per chipset (so every processor has a board it runs on), plus the most upgradable.
    for (const k in boardSets) {
      const l = boardSets[k]; const byCs = {}; l.forEach((m) => { const c = chipsetOf(m) || '?'; (byCs[c] = byCs[c] || []).push(m); });
      const pick = Object.values(byCs).reduce((a, g) => a.concat(g.slice(0, 2)), []);
      const best = l.filter((m) => (m.s.ramSlots || 2) >= 4 && (m.s.m2 || 0) >= 2).slice(0, 2);
      boardSets[k] = [...new Set(l.slice(0, 3).concat(pick, best))];
    }
    // Two-stick kits run dual-channel (matters for games and built-in graphics); a single stick only if no kit fits.
    const memFor = (mb) => { if (K.mem) return K.mem.s.ddr === mb.s.ddr && (K.mem.s.sticks || 1) <= (mb.s.ramSlots || 2) ? [K.mem] : []; const l = cheap(mems.filter((r) => r.s.ddr === mb.s.ddr && r.s.sticks <= (mb.s.ramSlots || 2))); const kit = l.filter((r) => r.s.sticks === 2); return kit.length ? kit.slice(0, 1) : l.slice(0, 1); };
    const ssd = ssds[0];
    const os = K.os !== undefined ? K.os : null;

    let best = null;
    const run = (gpuList) => { best = null; for (const cpu of cpus) for (const gpu of gpuList) {
      if (!K.gpu && N.gpu && (gpu.virtual || (gpu.s.index || 0) < N.gpuMin)) continue;
      if (gpu.virtual && !cpu.s.igpu) continue;
      // Balance: a card far faster than the processor can feed is wasted money.
      if (!K.gpu && !K.cpu && !gpu.virtual && cpu.s.perf && gpu.s.index > Math.max(45, cpu.s.perf * 1.6)) continue;
      const w = tgt.games.length ? worst(cpu, gpu, tgt, data) : { fps: Infinity, known: true };
      if (tgt.games.length && !w.fps && !K.gpu) continue;
      const hits = !tgt.games.length || w.fps >= tgt.fps * T.head;
      const boxedOk = cpu.s.cooler === true && !T.cool && cpuWatts(cpu) <= 105;
      const cool = K.cool ? ((K.cool.virtual ? cpu.s.cooler === true : (K.cool.s.sockets ? K.cool.s.sockets.includes(cpu.s.socket) : true)) ? K.cool : null) : boxedOk ? VIRTUAL.cool : coolers.find((f) => f.s.sockets.includes(cpu.s.socket));
      if (!cool) continue;
      const need = Math.round((cpuWatts(cpu) + gpuWatts(gpu) + 60) / 10) * 10;
      const psuA = psus.find((x) => x.s.watts >= need * (K.psu ? 1 : 1.4)); if (!psuA) continue;
      const psuB = psus.find((x) => x.s.watts >= Math.max(need * 1.4, (cpuWatts(cpu) + 250 + 60) * 1.25));
      for (const ddr of ['DDR5', 'DDR4']) {
        const bset = (boardSets[cpu.s.socket + '|' + ddr] || []).filter((mb) => { const bc = boardCpu(cpu, mb); return (!bc || bc[0] !== 'no') && !(gpu.virtual && noVideo(mb)); });
        const clean = bset.filter((mb) => !boardCpu(cpu, mb));
        for (const mb of (clean.length ? clean : bset)) {
          // Big graphics cards and high-end builds get a full-size (ATX) case.
          const wantAtx = T.atxCase || (!gpu.virtual && gpuWatts(gpu) >= 200);
          const kase = cases.find((k) => { const tk = k.s.takes || k.s.guessed || []; return tk.includes(mb.s.ff) && (K.case || !wantAtx || tk.includes('ATX')); }); if (!kase) continue;
          for (const mem of memFor(mb)) for (const psu of [...new Set([psuA, psuB].filter(Boolean))]) {
            const sel = { cpu, mb, mem, ssd, gpu, psu, case: kase, cool };
            const cost = Object.values(sel).reduce((a, x) => a + (x.virtual ? 0 : x.price), 0);
            const up = upgradeOf(sel, data).score;
            const perf = tgt.games.length ? w.fps : (cpu.s.perf || 60) + (gpu.virtual ? 0 : gpu.s.index || 0) * 0.2;
            // A pairing that needs a BIOS flash costs bench time: prefer one that doesn't.
            const value = cost - (tgt.upg ? up * (T.upgWeight || 0) : 0) + (boardCpu(cpu, mb) ? 20 : 0);
            let better = !best || (hits && !best.hits);
            if (!better && hits === best.hits) {
              if (T.max || !hits) better = perf > best.perf || (perf === best.perf && (tgt.upg && up !== best.up ? up > best.up : value < best.value));
              else better = value < best.value;
            }
            if (better) best = { sel, cost, value, perf, hits, w, up };
          }
        }
      }
    } };
    // Halo cards (RTX 5090 class) are only used when no other card reaches the
    // customer's actual target, and only if the halo card itself reaches it.
    // They're never used just to add a tier's extra headroom.
    run(gpus);
    const normal = best;
    const reaches = (b) => !!b && (!tgt.games.length || (b.w && b.w.fps >= tgt.fps));
    if (!reaches(normal) && halo.length) { run(halo); if (!reaches(best)) best = normal || best; }
    if (!best) return { ok: false, msg: Object.keys(K).some((k) => k !== 'os' && K[k]) ? 'No compatible build works with the locked parts. Unlock one or more and try again.' : 'No compatible build in stock meets those needs.' };
    if (os !== null) best.sel.os = os;
    else { const wins = cheap(inStock(cat.os).filter((o) => o.s.windows && o.s.edition === 'Home')); best.sel.os = wins[0] || cheap(inStock(cat.os).filter((o) => o.s.windows))[0] || VIRTUAL.os; }
    return { ok: true, sel: best.sel, hits: best.hits, w: best.w, up: best.up };
  }

  // ---- worth considering: small spends with a big payoff ----
  // Each suggestion swaps one part; delta is the change in customer price.
  function suggest(sel, cat, tgt, data, st) {
    const out = []; if (!sel.cpu || !sel.mb) return out;
    const inStock = (arr) => (arr || []).filter((p) => p.stock > 0 && p.price > 0);
    const cost = (p) => (p && !p.virtual ? sellPrice(p, st) : 0);
    const swapOk = (slot, p) => { const s2 = Object.assign({}, sel, { [slot]: p }); return fit(slot, p, s2)[0] !== 'no' && !checks(s2).some(([, f]) => f[0] === 'no'); };
    const cheapest = (arr) => arr.slice().sort((a, b) => a.price - b.price)[0];
    // Storage: games plus Windows need room.
    const ssd = sel.ssd; const need = 60 + (tgt.games || []).reduce((a, k) => a + ((data.GAMES[k] && data.GAMES[k].installGB) || 0), 0);
    if (ssd && ssd.s && ssd.s.tb) {
      const gb = ssd.s.tb * 1000;
      const bigger = cheapest(inStock(cat.ssd).filter((d) => d.s.kind === 'nvme' && !d.s.enterprise && d.s.tb >= ssd.s.tb * 1.9 && swapOk('ssd', d)));
      const tight = need > gb * 0.6;
      if (bigger) { const delta = cost(bigger) - cost(ssd); if (delta > 0 && (tight || delta <= 30)) out.push({ slot: 'ssd', part: bigger, delta, warn: tight, title: (tight ? 'Storage is tight: ' : '') + 'double it to ' + (bigger.s.tb >= 1 ? bigger.s.tb + ' TB' : Math.round(bigger.s.tb * 1000) + ' GB'), why: tight ? 'Windows and the chosen games need about ' + need + ' GB of the ' + Math.round(gb) + ' GB, before updates and other files.' : 'Twice the space for a small extra cost.' }); }
      else if (tight) out.push({ slot: 'ssd', part: null, delta: 0, warn: true, title: 'Storage is tight', why: 'Windows and the chosen games need about ' + need + ' GB of the ' + Math.round(gb) + ' GB.' });
    }
    // Memory: 16 GB to 32 GB for creative work, or when it's nearly free.
    const mem = sel.mem;
    if (mem && mem.s && mem.s.gb && mem.s.gb < 32) {
      const more = cheapest(inStock(cat.mem).filter((r) => r.s.ddr === mem.s.ddr && r.s.gb >= mem.s.gb * 2 && r.s.sticks === (mem.s.sticks || 2) && swapOk('mem', r)));
      const heavy = (tgt.uses || []).some((u) => ['photo', 'video', 'stream', 'cad'].includes(u)) || (tgt.games || []).some((g) => ['cod', 'cyber', 'bg3'].includes(g));
      if (more) { const delta = cost(more) - cost(mem); if (delta > 0 && (heavy ? delta <= 90 : delta <= 35)) out.push({ slot: 'mem', part: more, delta, title: 'Double the memory to ' + more.s.gb + ' GB', why: heavy ? 'Recommended for what this PC is for, and it keeps it smooth for longer.' : 'Cheap insurance as games and Windows grow.' }); }
    }
    // Graphics: the next card up that gives a real jump for a modest spend.
    if (tgt.games && tgt.games.length && sel.gpu) {
      const cur = worst(sel.cpu, sel.gpu, tgt, data); const base = cur ? cur.fps : 0;
      const opts = inStock(cat.gpu).filter((g) => g.s.index && !g.s.workstation && (g.virtual || g.s.index > ((sel.gpu.s && sel.gpu.s.index) || 0)) && swapOk('gpu', g))
        .map((g) => ({ g, w: worst(sel.cpu, g, tgt, data), delta: cost(g) - cost(sel.gpu) }))
        .filter((x) => x.w && base && x.w.fps >= base * 1.25 && x.delta > 0 && x.delta <= Math.max(60, cost(sel.gpu) * 0.35))
        .sort((a, b) => (b.w.fps - base) / b.delta - (a.w.fps - base) / a.delta);
      if (opts[0]) { const x = opts[0]; out.push({ slot: 'gpu', part: x.g, delta: x.delta, title: 'About ' + Math.round((x.w.fps / base - 1) * 100) + '% more fps in ' + data.GAMES[x.w.game].name, why: 'About ' + x.w.fps + ' fps instead of ' + base + ', with the ' + ((x.g.s && x.g.s.chip) || 'next card up') + '.' }); }
    }
    // Power supply: an unbranded or uncertified unit for a few pounds less.
    const psu = sel.psu;
    if (psu && psu.s && (psu.s.quality || 0) < 1) {
      const better = cheapest(inStock(cat.psu).filter((x) => x.s.ff === psu.s.ff && (x.s.quality || 0) >= 1 && x.s.watts >= psu.s.watts && swapOk('psu', x)));
      if (better) { const delta = cost(better) - cost(psu); if (delta > 0 && delta <= 25) out.push({ slot: 'psu', part: better, delta, title: 'A certified, branded power supply', why: 'Safer and more efficient, and it protects the other parts.' }); }
    }
    // Upgradability: a board with spare memory and M.2 slots.
    const mb = sel.mb;
    if (mb && mb.s && ((mb.s.ramSlots || 2) < 4 || (mb.s.m2 || 0) < 2)) {
      const roomy = cheapest(inStock(cat.mb).filter((m) => m.s.socket === mb.s.socket && m.s.ddr === mb.s.ddr && (m.s.ramSlots || 2) >= 4 && (m.s.m2 || 0) >= 2 && swapOk('mb', m)));
      if (roomy) { const delta = cost(roomy) - cost(mb); if (delta > 0 && delta <= 30) out.push({ slot: 'mb', part: roomy, delta, title: 'A board with room to grow', why: 'Four memory slots and a second M.2 slot, so it can be upgraded later.' }); }
    }
    return out.sort((a, b) => (b.warn ? 1 : 0) - (a.warn ? 1 : 0) || a.delta - b.delta).slice(0, 4);
  }

  // ---- what a swap buys ----
  // compare(slot, cand, sel, tgt, data, st, opts): what changes if `cand` replaces the
  // part in the build. Customer price only (never trade). Every figure comes from
  // the listing or the frame-rate estimate above; where the listing gives no
  // figure the text says so instead of guessing. opts.alts lists the other parts
  // on offer for the slot, so a dear part isn't called worth it when a cheaper
  // one does the same job. Returns null when there is nothing to compare with.
  //   { delta, vs, verdict: { tone: 'ok'|'warn'|'flat', text }, specLabel,
  //     spec: [{ text, tone: 'up'|'down'|'', note }],
  //     fps: [{ game, from, to, tone }], more, lines: [{ lead, text, dim }] }
  const RESN = { '1080': '1080p', '1440': '1440p', '2160': '4K' };
  const SETNAME = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };
  const USE_WORDS = { photo: 'photo editing', video: 'video editing', stream: 'streaming', cad: 'CAD and 3D work' };
  const NUM_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const EFF_RANK = { White: 0.5, Bronze: 1, Silver: 2, Gold: 3, Platinum: 4, Titanium: 5 };
  const WIFI_RANK = { '5': 1, '6': 2, '6E': 3, '7': 4 };
  const SSD_RANK = { hdd: 0, sata: 1, m2sata: 1, nvme: 2 };
  const SSD_WORD = { hdd: 'hard drive', sata: 'SATA SSD', m2sata: 'SATA SSD', nvme: 'NVMe SSD' };
  const BIG_GAME_GB = 100;
  const numWord = (n) => (n >= 0 && n < NUM_WORDS.length ? NUM_WORDS[n] : String(n));
  const capFirst = (x) => (x ? x.charAt(0).toUpperCase() + x.slice(1) : x);
  const joinAnd = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : (a[0] || ''));
  const money0 = (n) => '£' + Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-GB');
  const tbText = (tb) => (tb >= 1 ? tb + ' TB' : Math.round(tb * 1000) + ' GB');
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  function settingsName(tgt) { return (RESN[tgt.res] || '1080p') + ' ' + (SETNAME[tgt.set] || 'Medium'); }
  function chipName(p) { const c = p && p.s && p.s.chip; return c ? c.replace(/(\d+)GB/i, '$1 GB') : ''; }
  function vsName(slot, p) {
    const s = p.s || {};
    if (slot === 'cpu') return shortName('cpu', p).name.replace(/^(AMD|Intel)\s+/, '') || 'processor';
    if (slot === 'gpu') return chipName(p) || 'graphics card';
    if (slot === 'mem') return s.gb ? s.gb + ' GB' : 'memory';
    if (slot === 'ssd') return s.tb ? tbText(s.tb) : 'drive';
    if (slot === 'psu') return s.watts ? s.watts + ' W' : 'power supply';
    if (slot === 'mb') return ((chipsetOf(p) || '') + ' board').trim();
    if (slot === 'cool') return s.liquid ? 'liquid cooler' : 'air cooler';
    if (slot === 'os') return s.edition ? 'Windows 11 ' + s.edition : 'Windows licence';
    return 'case';
  }
  // A frame rate only where both halves have a real figure: a processor with a
  // performance index, and a card with a graphics index or a built-in chip the
  // tables name. A placeholder gets no estimate rather than a made-up one.
  function sureFps(cpu, gpu, k, tgt, data) {
    if (!cpu || !cpu.s || !cpu.s.perf || !data.GAMES[k]) return null;
    const card = gpu && !gpu.virtual;
    if (card ? !(gpu.s && gpu.s.index) : !(cpu.s.igpu && cpu.s.igpuName && cpu.s.igpuIndex)) return null;
    const e = estFps(cpu, gpu, k, tgt, data);
    return Object.assign({}, e, { fps: Math.max(1, e.fps) });
  }
  // Frame rates before and after a swap, slowest game first.
  function fpsPairs(cpuA, gpuA, cpuB, gpuB, tgt, data) {
    const rows = [];
    for (const k of tgt.games || []) {
      const a = sureFps(cpuA, gpuA, k, tgt, data), b = sureFps(cpuB, gpuB, k, tgt, data);
      if (!a || !b) continue;
      rows.push({ key: k, game: data.GAMES[k].name, from: a.fps, to: b.fps, limit: b.limit, tone: b.fps >= a.fps * 1.03 ? 'up' : (b.fps < a.fps && b.fps < tgt.fps ? 'down' : '') });
    }
    rows.sort((x, y) => x.from - y.from || x.to - y.to);
    if (!rows.length) return { rows, gain: null };
    return {
      rows, gain: rows.reduce((t, r) => t + (r.to / r.from - 1), 0) / rows.length,
      worstFrom: Math.min(...rows.map((r) => r.from)), worstTo: Math.min(...rows.map((r) => r.to)),
      missed: rows.filter((r) => r.to < tgt.fps).length, missedBefore: rows.filter((r) => r.from < tgt.fps).length,
    };
  }
  const V = { ok: (text) => ({ tone: 'ok', text }), warn: (text) => ({ tone: 'warn', text }), flat: (text) => ({ tone: 'flat', text }) };
  // Verdict from frame rates: "worth it" means it fixes a shortfall or adds 15% or more.
  function perfVerdict(P, d, fpsT, little, base) {
    const save = d < -0.5, cost = d > 0.5;
    if (P.gain >= 0.03) {
      if (save) return V.ok('Faster and saves ' + money0(d));
      if (!cost) return V.ok('Faster for the same price');
      if (P.worstFrom < fpsT && P.worstTo >= fpsT) return V.ok('Reaches ' + fpsT + ' fps');
      if (P.worstTo < fpsT) return V.flat(P.gain >= 0.15 ? 'Closer, but still under ' + fpsT + ' fps' : 'Small gain, still under ' + fpsT + ' fps');
      if (P.worstFrom >= fpsT * 1.5) return V.flat('Already well past ' + fpsT + ' fps');
      if (P.gain >= 0.15) return base > 0 && d / base > P.gain * 3 ? V.flat('Faster, but a big jump in price') : V.ok('Worth it for this build');
      return V.flat(P.gain >= 0.05 ? 'Small gain' : little);
    }
    if (P.gain <= -0.03) {
      if (cost) return V.warn('Slower and costs more');
      if (!save) return V.warn('Slower for the same price');
      if (P.worstTo >= fpsT) return V.ok('Saves ' + money0(d) + ' and still reaches ' + fpsT + ' fps');
      return V.warn(P.worstFrom >= fpsT ? 'Saves ' + money0(d) + ' but misses ' + fpsT + ' fps' : 'Saves ' + money0(d) + ' but slower still');
    }
    return save ? V.ok('Saves ' + money0(d) + ', same frame rates') : cost ? V.flat(little) : V.flat('Same price, same frame rates');
  }
  // Uses that need something, as words: "video editing and streaming".
  function usesNeeding(tgt, data, test) { return (tgt.uses || []).filter((u) => data.USES[u] && test(data.USES[u])).map((u) => USE_WORDS[u] || data.USES[u].name.toLowerCase()); }
  // Does the chosen power supply still cope after the swap?
  function psuAfter(sel, s2) {
    const psu = sel.psu; if (!psu || !psu.s || !psu.s.watts || !s2.cpu) return null;
    const before = powerNeed(sel), after = powerNeed(s2); if (after <= before) return null;
    const w = psu.s.watts;
    if (w >= after * 1.4) return { text: 'The ' + w + ' W power supply still has room.' };
    if (w >= after) return { text: 'The ' + w + ' W power supply would run it, but with under 40% to spare (about ' + after + ' W of load).', warn: true };
    return { text: 'The ' + w + ' W power supply is too small for it (about ' + after + ' W of load), so that would need changing too.', warn: true, short: true };
  }

  function compare(slot, cand, sel, tgt, data, st, opts) {
    const cur = sel && sel[slot];
    if (!cand || !cur || cur.code === cand.code) return null;
    // A part with no price has nothing to weigh the difference against.
    if ((!cand.virtual && !(cand.price > 0)) || (!cur.virtual && !(cur.price > 0))) return null;
    tgt = tgt || {}; st = st || {};
    const T = { games: tgt.games || [], uses: tgt.uses || [], res: tgt.res || '1080', set: tgt.set || 'medium', fps: tgt.fps || 60, tier: tgt.tier, upg: !!tgt.upg };
    const cost = (p) => (p && !p.virtual ? sellPrice(p, st, slot) : 0);
    const d = pennies(cost(cand) - cost(cur));
    const save = d < -0.5, more$ = d > 0.5; const saves = 'Saves ' + money0(d);
    const a = cur.s || {}, b = cand.s || {};
    const s2 = Object.assign({}, sel, { [slot]: cand });
    const spec = [], lines = []; let fps = [], more = 0, verdict = null;
    const up = (text, note) => spec.push({ text, tone: 'up', note: note || '' });
    const down = (text, note) => spec.push({ text, tone: 'down', note: note || '' });
    const same = (text, note) => spec.push({ text, tone: '', note: note || '' });
    const line = (text, lead) => lines.push({ lead: lead || '', text, dim: false });
    const dim = (text, lead) => lines.push({ lead: lead || '', text, dim: true });
    // A number that went up or down: "+2 cores (8 vs 6)".
    const numDiff = (x, y, unit, noteFmt) => { if (x == null || y == null) return false; if (y > x) up('+' + (y - x) + ' ' + unit, noteFmt ? noteFmt(y, x) : '(' + y + ' vs ' + x + ')'); else if (y < x) down('−' + (x - y) + ' ' + unit, noteFmt ? noteFmt(y, x) : '(' + y + ' vs ' + x + ')'); return y !== x; };
    const showFps = (P) => { fps = P.rows.slice(0, 4).map((r) => ({ game: r.game, from: r.from, to: r.to, tone: r.tone })); more = Math.max(0, P.rows.length - 4); };
    const N = needs(T, data);
    const cpu = sel.cpu;
    // The cheapest other part on offer that passes `test` for clearly less money:
    // at least £25 under this one, and either 20% cheaper outright or costing
    // no more than 60% of the extra this one adds to the build.
    const alts = (opts && opts.alts) || [];
    const cheaperFix = (test) => { let best = null; const mine = cost(cand), base = cost(cur); for (const p of alts) { if (!p || p.virtual || p.code === cand.code || p.code === cur.code || !(p.price > 0)) continue; const c = cost(p); if (mine - c >= 25 && (c <= mine * 0.8 || (mine > base && c - base <= (mine - base) * 0.6)) && (!best || c < cost(best)) && test(p)) best = p; } return best; };
    const altName = (p) => { if (slot === 'cpu' || slot === 'gpu') return vsName(slot, p); if (slot === 'mb') { const t = String(p.title || '').split(/\s+(?:Intel|AMD)\b|,/)[0].trim(); if (t && t.length <= 40) return t; } const n = shortName(slot, p); return (['mb', 'cool', 'case'].includes(slot) && n.brand) || n.name || 'cheaper one'; };
    // Two parts can share a short name (two 2 TB NVMe drives): then it is "a cheaper" one.
    const theAlt = (p, cap) => { const n = altName(p); return n === altName(cand) ? (cap ? 'A cheaper ' : 'a cheaper ') + n : (cap ? 'The ' : 'the ') + n; };
    const alsoDoes = (p, what) => dim(theAlt(p, true) + ' ' + what + ' for ' + money0(cost(cand) - cost(p)) + ' less.');
    let vs = cur.virtual ? (slot === 'gpu' ? 'vs the built-in graphics' : slot === 'cool' ? 'vs the cooler in the box' : 'vs no Windows licence') : 'vs the ' + vsName(slot, cur) + ' in the build';

    if (slot === 'gpu') {
      // Card against card, the index says how they compare. Against built-in
      // graphics only the frame-rate estimate does: the two indexes are not on
      // the same footing, so no speed claim is made from them.
      const noIgpu = !!cpu && !cpu.s.igpu;
      const cardVsCard = !cur.virtual && !cand.virtual;
      const ia = cur.virtual ? 0 : a.index || 0, ib = cand.virtual ? 0 : b.index || 0;
      const pct = ia && ib ? Math.round((ib / ia - 1) * 100) : null;
      if (cand.virtual) { if (noIgpu) down('no graphics at all'); else down('no separate graphics card', '(uses the processor’s built-in graphics)'); if (a.power) same('uses about ' + a.power + ' W less'); }
      else if (cur.virtual) { up('a separate graphics card'); if (b.vram) up(b.vram + ' GB of its own video memory'); if (b.power) same('uses about ' + b.power + ' W'); }
      else {
        if (a.vram && b.vram) { if (b.vram > a.vram) up('+' + (b.vram - a.vram) + ' GB video memory', '(' + b.vram + ' vs ' + a.vram + ')'); else if (b.vram < a.vram) down('−' + (a.vram - b.vram) + ' GB video memory', '(' + b.vram + ' vs ' + a.vram + ')'); else same('same ' + b.vram + ' GB video memory'); }
        if (pct != null) { if (pct >= 3) up(pct + '% faster graphics'); else if (pct <= -3) down(-pct + '% slower graphics'); else same(a.chip && a.chip === b.chip ? 'same graphics chip' : 'about the same graphics speed'); }
        else same('no speed figure for ' + (ib ? 'the current card' : 'this card'));
        if (a.power && b.power && Math.abs(b.power - a.power) >= 10) same('uses ' + Math.abs(b.power - a.power) + ' W ' + (b.power > a.power ? 'more' : 'less'));
      }
      if (cur.virtual && noIgpu) vs = 'vs no graphics card';
      const P = cpu && T.games.length ? fpsPairs(cpu, cur, cpu, cand, T, data) : { rows: [], gain: null };
      const sameChip = cardVsCard && a.chip && a.chip === b.chip;
      const gpuUses = usesNeeding(T, data, (u) => u.gpu);
      const useLead = capFirst(joinAnd(gpuUses)) + ':', many = gpuUses.length > 1;
      const noPicture = noIgpu && !cardVsCard;
      if (noPicture) {
        // A processor with no graphics of its own: a card is not a choice.
        const cname = vsName('cpu', cpu);
        if (cand.virtual) { line('The ' + cname + ' has no built-in graphics, so without a card the PC shows no picture.'); verdict = V.warn(save ? saves + ' but no picture' : 'Needs a graphics card'); }
        else {
          line('The ' + cname + ' has no built-in graphics, so the build needs a graphics card to show a picture.');
          const n = nowFps(s2, T, data);
          if (n) line(n.items.map((x) => x.game + ' ' + x.fps + ' fps').join(', ') + (n.more ? ' and ' + n.more + ' more' : '') + '.', 'With this card ' + n.lead.replace(/^At /, 'at ') + ':');
          const reaches = (p) => T.games.every((k) => { const e = sureFps(cpu, p, k, T, data); return !!e && e.fps >= T.fps; });
          const alt = n && n.items[0].fps >= T.fps ? cheaperFix(reaches) : null;
          if (alt) { alsoDoes(alt, 'also reaches ' + T.fps + ' fps'); verdict = V.flat('Needed, but a cheaper card reaches ' + T.fps + ' fps'); }
          else verdict = n && n.items[0].fps < T.fps ? V.flat('Needed, but under ' + T.fps + ' fps') : V.ok('Needed: no built-in graphics');
        }
      } else if (P.rows.length) {
        showFps(P);
        const total = P.rows.length;
        if (P.gain <= -0.03) {
          if (P.missed > P.missedBefore) line(total === 1 ? P.rows[0].game + ' drops under the ' + T.fps + ' fps target.' : (P.missed === total ? (total === 2 ? 'Both' : 'All ' + numWord(total)) : capFirst(numWord(P.missed)) + ' of the ' + numWord(total)) + ' games picked ' + (P.missed === 1 ? 'drops' : 'drop') + ' under the ' + T.fps + ' fps target.');
          else if (!P.missed) line(total === 1 ? P.rows[0].game + ' stays above the ' + T.fps + ' fps target.' : 'Every game picked stays above the ' + T.fps + ' fps target.');
        } else if (sameChip && Math.abs(P.gain) < 0.03) line('Same chip, so the same frame rates. The price difference is the maker’s cooler, size and styling, which the listings put no figures on.');
        else if (P.gain > -0.03 && P.gain < 0.05) {
          const held = P.rows.filter((r) => r.limit === 'processor');
          if (held.length) line('The processor is the limit in ' + joinAnd(held.slice(0, 3).map((r) => r.game)) + ', so ' + (P.gain < 0 || (pct != null && pct < 0) ? 'the card makes little difference there.' : 'a faster card adds little there.'));
          else line(cur.virtual ? 'This card is only a little faster than the built-in graphics, so frame rates barely change.' : 'The two cards are close in speed, so frame rates barely change.');
        }
        verdict = perfVerdict(P, d, T.fps, sameChip ? 'Same chip, same frame rates' : P.gain < 0 || (pct != null && pct < 0) ? 'No gain in these games' : 'Little gain in these games', cost(cur));
        if (more$ && P.worstFrom < T.fps && P.worstTo >= T.fps) {
          const alt = cheaperFix((p) => { const q = fpsPairs(cpu, cur, cpu, p, T, data); return q.rows.length === total && q.worstTo >= T.fps; });
          if (alt) { alsoDoes(alt, 'also reaches ' + T.fps + ' fps'); verdict = V.flat('Reaches ' + T.fps + ' fps, but so does a cheaper card'); }
        }
      } else if (T.games.length && !cpu) dim('Choose a processor to see frame rates.');
      else if (T.games.length) {
        const noIdx = (p) => (p.virtual ? !(cpu.s.igpu && cpu.s.igpuName && cpu.s.igpuIndex) : !(p.s && p.s.index));
        const who = !cpu.s.perf ? 'the processor in the build' : noIdx(cand) ? (cand.virtual ? 'the built-in graphics' : 'this card') : noIdx(cur) ? (cur.virtual ? 'the built-in graphics' : 'the current card') : 'these parts';
        line('No frame-rate estimate for ' + who + ', so no before and after is shown.');
      }
      // Video memory against what the picked games ask for.
      if (!cand.virtual && b.vram && T.set !== 'low') {
        const hungry = T.games.map((k) => data.GAMES[k]).filter((g) => g && g.minVramGB).sort((x, y) => y.minVramGB - x.minVramGB)[0];
        if (hungry) {
          const need = hungry.minVramGB; const had = cur.virtual ? null : a.vram;
          if (b.vram < need) dim(hungry.name + ' asks for ' + need + ' GB of video memory at these settings. This card has ' + b.vram + ' GB, so textures may need turning down.');
          else if (had && had < need) dim(hungry.name + ' asks for ' + need + ' GB of video memory at these settings. The current card has ' + had + ' GB; this one has ' + b.vram + ' GB.');
          else if (had && had === need && b.vram > had) dim(hungry.name + ' asks for ' + need + ' GB of video memory, which the current card only just has. ' + b.vram + ' GB leaves room for higher texture settings.');
        }
      }
      // Uses that lean on the graphics card (streaming, video editing, CAD):
      // "worth it" only when the current graphics fall short and this card does not.
      if (gpuUses.length && !noPicture) {
        const min = N.gpuMin || 0;
        const curShort = cur.virtual || (ia > 0 && ia < min);
        if (cand.virtual) { line((many ? 'need' : 'needs') + ' a separate graphics card.', useLead); verdict = V.warn(save ? saves + ' but too slow for ' + gpuUses[0] : 'Too slow for ' + gpuUses[0]); }
        else if (!ib) dim('this card has no speed figure, so it cannot be checked against what ' + (many ? 'they need' : 'it needs') + '.', useLead);
        else if (ib < min) { line((many ? 'need' : 'needs') + ' a faster graphics card than this.', useLead); verdict = V.warn(save ? saves + ' but too slow for ' + gpuUses[0] : 'Too slow for ' + gpuUses[0]); }
        else if (curShort) {
          line((many ? 'need' : 'needs') + (cur.virtual ? ' a separate graphics card, and this one is fast enough.' : ' a faster card than the current one, and this one is fast enough.'), useLead);
          if (!verdict || verdict.tone !== 'warn') {
            const alt = more$ ? cheaperFix((p) => (p.s.index || 0) >= min) : null;
            if (alt) { alsoDoes(alt, 'is also fast enough for ' + gpuUses[0]); verdict = V.flat('More than ' + gpuUses[0] + ' needs'); }
            else verdict = V.ok(more$ ? 'Worth it for ' + gpuUses[0] : 'Better for ' + gpuUses[0]);
          }
        } else if (ia) dim('both cards are fast enough for ' + (many ? 'them' : 'it') + '. No timings are published, so none are shown.', useLead);
      }
      // The power supply after the swap. A card with no listed power draw gets no claim.
      const pl = !cand.virtual && !b.power ? null : psuAfter(sel, s2);
      if (!cand.virtual && !b.power && sel.psu && !sel.psu.virtual) dim('No power figure is listed for this card, so check the power supply can run it.');
      else if (pl) (pl.warn ? line : dim)(pl.text);
      if (pl && pl.short && verdict && verdict.tone === 'ok' && more$ && !noPicture) verdict = V.flat('Needs a bigger power supply too');
      if (!verdict) {
        const noEst = T.games.length > 0; // games picked, but nothing to estimate from
        if (!noEst && !gpuUses.length) dim('Nothing picked for this build leans on the graphics card. Pick the games it is for to see frame rates.');
        if (cand.virtual) verdict = noEst ? V.flat(save ? saves + ', no frame-rate estimate' : 'No frame-rate estimate') : save ? V.ok(saves + ', enough for what’s picked') : V.flat('Enough for what’s picked');
        else if (cur.virtual) verdict = V.flat(noEst ? 'No frame-rate estimate' : more$ ? 'Not needed for what’s picked' : 'Adds a graphics card');
        else if (pct == null) verdict = V.flat(save ? saves + ', no speed figure' : 'No speed figure to compare');
        else if (pct >= 3) verdict = save ? V.ok('Faster and ' + saves.toLowerCase()) : !more$ ? V.ok('Faster for the same price') : V.flat(noEst ? 'No frame-rate estimate' : gpuUses.length ? 'Faster on paper, no timings' : 'Not needed for what’s picked');
        else if (pct <= -3) verdict = more$ ? V.warn('Slower and costs more') : !save ? V.warn('Slower for the same price') : noEst ? V.flat(saves + ', no frame-rate estimate') : V.ok(saves + ', still enough for ' + (gpuUses[0] || 'what’s picked'));
        else verdict = save ? V.ok(saves + ', same speed') : V.flat(more$ ? 'Same speed, costs more' : 'Same price, same speed');
      }
    } else if (slot === 'cpu') {
      const coresChanged = numDiff(a.cores, b.cores, 'cores');
      if (!coresChanged && a.cores && b.cores) same('same ' + b.cores + ' cores');
      const pct = a.perf && b.perf ? Math.round((b.perf / a.perf - 1) * 100) : null;
      if (pct != null) { if (pct >= 3) up(pct + '% faster in games', 'on paper'); else if (pct <= -3) down(-pct + '% slower in games', 'on paper'); else same('about the same speed in games'); }
      else same('no speed figure for ' + (b.perf ? 'the current processor' : 'this processor'));
      const onBuiltIn = !sel.gpu || sel.gpu.virtual;
      if (a.igpu != null && b.igpu != null && !!a.igpu !== !!b.igpu) { if (b.igpu) up('built-in graphics', '(a screen still works with no graphics card)'); else down('no built-in graphics', '(needs a graphics card)'); }
      else if (onBuiltIn && a.igpu && b.igpu && a.igpuName && b.igpuName && a.igpuIndex && b.igpuIndex) { const r = b.igpuIndex / a.igpuIndex; const nm = b.igpuName ? '(' + String(b.igpuName).replace(/\s*\(.*$/, '') + ')' : ''; if (r >= 1.1) up(r >= 2 ? 'about ' + (Math.round(r * 10) / 10) + '× the built-in graphics speed' : Math.round((r - 1) * 100) + '% faster built-in graphics', nm); else if (r <= 0.9) down(Math.round((1 - r) * 100) + '% slower built-in graphics', nm); }
      if (a.cooler != null && b.cooler != null && a.cooler !== b.cooler) { if (b.cooler) up('cooler in the box'); else { const boxed = !sel.cool || sel.cool.virtual; down('no cooler in the box', boxed ? '(one needs adding)' : '(the build has its own)'); if (boxed) line('No cooler in the box, so a cooler needs adding to the build as well.'); } }
      // Cores against what the picked uses need.
      const coreUses = usesNeeding(T, data, (u) => u.cores && u.cores === N.cores);
      let coreVerdict = null;
      if (N.cores && coreUses.length && a.cores && b.cores) {
        const lead = capFirst(joinAnd(coreUses)) + ':';
        if (b.cores >= N.cores && a.cores < N.cores) {
          const alt = more$ ? cheaperFix((p) => (p.s.cores || 0) >= N.cores) : null;
          if (alt) dim((b.cores === N.cores ? b.cores + ' cores cover it' : 'the ' + b.cores + ' cores cover the ' + N.cores + ' needed') + ', and so does ' + theAlt(alt) + ' for ' + money0(cost(cand) - cost(alt)) + ' less.', lead);
          else { line((b.cores === N.cores ? b.cores + ' cores is what ' + (coreUses.length > 1 ? 'they need' : 'it needs') : (coreUses.length > 1 ? 'need ' : 'needs ') + N.cores + ' cores and this has ' + b.cores) + '. The current ' + a.cores + ' fall short.', lead); coreVerdict = V.ok((more$ ? 'Worth it for ' : 'Better for ') + coreUses[0]); }
        }
        else if (b.cores < N.cores && a.cores >= N.cores) { line((coreUses.length > 1 ? 'need ' : 'needs ') + N.cores + ' cores. This has ' + b.cores + '.', lead); coreVerdict = V.warn(save ? saves + ' but too few cores for ' + coreUses[0] : 'Too few cores for ' + coreUses[0]); }
        else if (b.cores >= N.cores) dim('both have the ' + N.cores + ' cores ' + (coreUses.length > 1 ? 'they need' : 'it needs') + '.', lead);
        else dim((coreUses.length > 1 ? 'need ' : 'needs ') + N.cores + ' cores. This has ' + b.cores + ', the current one ' + a.cores + '.', lead);
      }
      const gpu = sel.gpu; const noScreen = onBuiltIn && b.igpu === false;
      const P = T.games.length && !noScreen ? fpsPairs(cur, gpu, cand, gpu, T, data) : { rows: [], gain: null };
      const gName = gpu && !gpu.virtual ? (chipName(gpu) || 'graphics card') : 'built-in graphics';
      let gameVerdict = null;
      if (P.rows.length) {
        const w = P.rows[0];
        if (Math.abs(P.gain) < 0.03) {
          const heldByGpu = w.limit !== 'processor';
          const what = w.from === w.to ? 'no change at ' + settingsName(T) + ' (' + w.game + ' stays at ' + w.to + ' fps).' : 'almost no change at ' + settingsName(T) + ' (' + w.game + ' goes from ' + w.from + ' to ' + w.to + ' fps).';
          const g = data.GAMES[w.key]; const capped = !!(g && g.fpsCap && w.to >= g.fpsCap);
          const why = heldByGpu ? ' The ' + gName + ' is the limit, ' + (w.to < w.from ? 'so little is lost.' : w.to > w.from || (pct != null && pct > 0) ? 'so the extra speed goes unused.' : 'so the processor makes no difference.') : capped ? ' ' + w.game + ' itself is capped at ' + g.fpsCap + ' fps.' : '';
          (coreVerdict ? dim : line)(what + why, 'Games:');
        } else showFps(P);
        const heldBy = P.rows[0].limit !== 'processor' && gpu && !gpu.virtual ? ' with this graphics card' : ' in these games';
        gameVerdict = perfVerdict(P, d, T.fps, (P.gain < 0 || (pct != null && pct <= 0) ? 'No gain' : 'Little gain') + heldBy, cost(cur));
      } else if (T.games.length && !noScreen) dim('No frame-rate estimate for ' + (!a.perf ? 'the current processor' : !b.perf ? 'this processor' : gpu && !gpu.virtual ? 'the graphics card in the build' : 'the built-in graphics') + ', so no before and after is shown.');
      if (noScreen) line('No built-in graphics, so the build would need a graphics card to show a picture.');
      const pl = psuAfter(sel, s2); if (pl) (pl.warn ? line : dim)(pl.text);
      if (noScreen) verdict = V.warn(save ? saves + ' but needs a graphics card' : 'Needs a graphics card');
      else if (coreVerdict && coreVerdict.tone === 'warn') verdict = coreVerdict;
      else if (gameVerdict && gameVerdict.tone === 'warn') verdict = gameVerdict;
      else verdict = coreVerdict || gameVerdict;
      const coolerToo = b.cooler === false && a.cooler !== false && (!sel.cool || sel.cool.virtual);
      if (coolerToo && verdict && verdict.tone === 'ok' && more$) verdict = V.flat((verdict.text + ', plus a cooler').length <= 44 ? verdict.text + ', plus a cooler' : 'Needs a cooler as well');
      if (!verdict) {
        if (!T.games.length) dim('No games picked, so no frame rates are shown. Office work and the web feel the same on both.');
        const noEst = T.games.length > 0; // games picked, but nothing to estimate from
        if (pct == null) verdict = V.flat(save ? saves + ', no speed figure' : 'No speed figure to compare');
        else if (pct >= 3) verdict = save ? V.ok('Faster and ' + saves.toLowerCase()) : !more$ ? V.ok('Faster for the same price') : V.flat(noEst ? 'No frame-rate estimate' : 'Not needed for what’s picked');
        else if (pct <= -3) verdict = more$ ? V.warn('Slower and costs more') : !save ? V.warn('Slower for the same price') : noEst ? V.flat(saves + ', no frame-rate estimate') : V.ok(saves + ', still fine for what’s picked');
        else verdict = save ? V.ok(saves + ', same speed') : V.flat(more$ ? 'Same speed, costs more' : 'Same price, same speed');
      }
    } else if (slot === 'mem') {
      numDiff(a.gb, b.gb, 'GB');
      numDiff(a.mhz, b.mhz, 'MHz');
      const sa = a.sticks || 1, sb = b.sticks || 1;
      if (sa !== sb) { if (sb >= 2 && sa === 1) up(numWord(sb) + ' sticks', '(dual-channel)'); else if (sb === 1) down('one stick', '(single-channel)'); else same(numWord(sb) + ' sticks', '(was ' + numWord(sa) + ')'); }
      if (a.ddr && b.ddr && a.ddr !== b.ddr) same(b.ddr, '(was ' + a.ddr + ')');
      const slots = sel.mb && sel.mb.s.ramSlots;
      if (slots && sa !== sb) { const free = slots - sb; if (free > 0) dim('Leaves ' + plural(free, 'memory slot') + ' free on this board to add more later.'); else if (free === 0) dim('Uses every memory slot on this board, so adding more later means replacing it.'); }
      const ramUses = usesNeeding(T, data, (u) => u.ram && u.ram === N.ram);
      const builtIn = !sel.gpu || sel.gpu.virtual;
      const toOne = sa >= 2 && sb === 1, toPair = sa === 1 && sb >= 2;
      const oneStick = 'One stick runs single-channel, which is slower in games' + (builtIn ? ', and most of all with built-in graphics, as here.' : '.') + ' The loss is not measured here.';
      const twoSticks = 'Two sticks work as a pair (dual-channel), which helps games' + (builtIn ? ' and matters most with built-in graphics, as here.' : ' a little.') + ' The gain is not measured here.';
      if (a.gb && b.gb && b.gb > a.gb) {
        if (a.gb < N.ram && b.gb >= N.ram) {
          const alt = more$ ? cheaperFix((p) => (p.s.gb || 0) >= N.ram && p.s.ddr === b.ddr && fit('mem', p, sel)[0] !== 'no') : null;
          if (ramUses.length) line((ramUses.length > 1 ? 'need ' : 'needs ') + N.ram + ' GB' + (b.gb > N.ram ? ' and this has ' + b.gb + ' GB' : '') + '. The current ' + a.gb + ' GB falls short.', capFirst(joinAnd(ramUses)) + ':');
          else line(N.ram + ' GB is what this build is specified with. The current ' + a.gb + ' GB runs short with a few apps open.');
          if (alt) { alsoDoes(alt, 'also covers it'); verdict = V.flat('More than this build needs'); }
          else verdict = V.ok((more$ ? 'Worth it for ' : 'Better for ') + (ramUses[0] || 'this build'));
        } else if (b.gb < N.ram) {
          // More, but still under what the build is specified with.
          if (ramUses.length) line((ramUses.length > 1 ? 'need ' : 'needs ') + N.ram + ' GB. This has ' + b.gb + ' GB, the current one ' + a.gb + ' GB.', capFirst(joinAnd(ramUses)) + ':');
          else line(N.ram + ' GB is what this build is specified with. This has ' + b.gb + ' GB, the current one ' + a.gb + ' GB.');
          verdict = V.flat((save ? 'More memory and ' + saves.toLowerCase() + ', but' : 'Closer, but') + ' still short for ' + (ramUses[0] || 'this build'));
        } else {
          const over = b.gb >= 64 && N.ram < 64 && a.gb >= 16;
          if (over) line('Nothing picked for this build uses anywhere near ' + b.gb + ' GB.');
          else line(T.games.length ? 'More room to keep a browser, chat and other apps open while a game runs.' : 'More room for lots of browser tabs and apps open at once.');
          const fpsSame = T.games.length && !toOne;
          if (fpsSame || !over) dim((fpsSame ? 'No frame-rate change is expected in the games picked.' : '') + (fpsSame && !over ? ' ' : '') + (over ? '' : 'Nothing picked for this build needs more than ' + a.gb + ' GB.'));
          verdict = save ? V.ok('More memory and ' + saves.toLowerCase()) : !more$ ? V.ok('More memory for the same price') : V.flat(over ? 'More than this build needs' : 'Nice to have');
        }
        // Going from a pair of sticks to one costs speed, whatever the size.
        if (toOne) { line(oneStick); if (builtIn) verdict = V.flat('More memory, but slower built-in graphics'); else if (!/^(Worth it|Better) for /.test(verdict.text)) verdict = V.flat('More memory, but one stick'); }
        else if (toPair) dim(twoSticks);
      } else if (a.gb && b.gb && b.gb < a.gb) {
        if (b.gb < N.ram) { line(ramUses.length ? 'need' + (ramUses.length > 1 ? '' : 's') + ' ' + N.ram + ' GB. This has ' + b.gb + ' GB.' : N.ram + ' GB is what this build is specified with. This has ' + b.gb + ' GB.', ramUses.length ? capFirst(joinAnd(ramUses)) + ':' : ''); verdict = V.warn((save ? saves + ' but too' : 'Too') + ' little for ' + (ramUses[0] || 'this build')); }
        else { line(b.gb + ' GB still covers everything picked for this build.'); verdict = save ? V.ok(saves + ', still enough memory') : V.warn(more$ ? 'Less memory and costs more' : 'Less memory for the same price'); }
        if (toOne) { line(oneStick); if (builtIn && verdict.tone !== 'warn') verdict = V.warn(save ? saves + ' but slower built-in graphics' : 'Slower built-in graphics'); }
        else if (toPair) dim(twoSticks);
      } else if (sa !== sb && (sb >= 2) !== (sa >= 2)) {
        if (sb >= 2) { line(twoSticks); verdict = save ? V.ok('A pair of sticks and ' + saves.toLowerCase()) : builtIn ? V.ok('Better with built-in graphics') : V.flat('Small gain'); }
        else { line(oneStick); verdict = builtIn ? V.warn(save ? saves + ' but slower built-in graphics' : 'Slower built-in graphics') : V.flat(save ? saves + ', slightly slower' : 'Slightly slower'); }
      } else if (a.mhz && b.mhz && a.mhz !== b.mhz) {
        dim((b.mhz > a.mhz ? 'Faster' : 'Slower') + ' memory makes a small difference in some games. It is not measured here, so no frame rates are shown.');
        verdict = b.mhz > a.mhz ? (save ? V.ok('Faster and ' + saves.toLowerCase()) : V.flat(more$ ? 'Small difference' : 'Slightly faster, same price')) : (save ? V.ok(saves + ', same size') : V.flat('Slightly slower'));
      }
      if (more$ && b.gb) { const twin = cheaperFix((p) => p.s.gb === b.gb && (p.s.mhz || 0) >= (b.mhz || 0) && (p.s.sticks || 1) === sb && p.s.ddr === b.ddr && fit('mem', p, sel)[0] !== 'no'); if (twin) dim('The same size, at the same speed or faster, is on offer for ' + money0(cost(cand) - cost(twin)) + ' less.'); }
    } else if (slot === 'ssd') {
      if (a.tb && b.tb && a.tb !== b.tb) { const diff = Math.abs(b.tb - a.tb); const txt = diff >= 1 ? (Math.round(diff * 10) / 10) + ' TB' : Math.round(diff * 1000) + ' GB'; (b.tb > a.tb ? up : down)((b.tb > a.tb ? '+' : '−') + txt, '(' + tbText(b.tb) + ' vs ' + tbText(a.tb) + ')'); }
      const ka = SSD_RANK[a.kind], kb = SSD_RANK[b.kind];
      if (ka != null && kb != null) { const was = '(was ' + (a.kind === 'nvme' ? 'an ' : 'a ') + SSD_WORD[a.kind] + ')'; if (kb > ka) up(SSD_WORD[b.kind], was); else if (kb < ka) down(SSD_WORD[b.kind], was); else same('same ' + SSD_WORD[b.kind].replace(' SSD', '') + ' type'); }
      // Read speed, where the listing states one: "Read 7450 MB/s".
      const readMBs = (p) => { const m = String(p.title || '').match(/\bread(?:\s+speeds?)?(?:\s+(?:of\s+)?up\s+to)?[:\s]+([\d,]{3,6})\s?MB\/s/i) || String(p.title || '').match(/([\d,]{3,6})\s?MB\/s\s+read\b/i); const n = m ? +m[1].replace(/,/g, '') : 0; return n >= 50 && n <= 30000 ? n : null; };
      const rdA = readMBs(cur), rdB = readMBs(cand);
      const rdDiff = ka != null && ka === kb && rdA && rdB ? (rdB >= rdA * 1.1 ? 1 : rdB <= rdA * 0.9 ? -1 : 0) : 0;
      if (rdDiff) (rdDiff > 0 ? up : down)('reads at ' + rdB.toLocaleString('en-GB') + ' MB/s', '(was ' + rdA.toLocaleString('en-GB') + ')');
      const picked = T.games.map((k) => data.GAMES[k]).filter(Boolean);
      const gamesGB = picked.reduce((t, g) => t + (g.installGB || 0), 0);
      const room = (tb) => Math.floor((tb * 931 - 60 - gamesGB) / BIG_GAME_GB);
      const roomTxt = (n) => (n <= 0 ? 'no room for another big game' : 'room for about ' + n + ' more big game' + (n === 1 ? '' : 's'));
      if (a.tb && b.tb && a.tb !== b.tb) {
        if (picked.length) line((picked.length === 1 ? picked[0].name + ' takes' : 'The ' + numWord(picked.length) + ' games picked take') + ' about ' + gamesGB + ' GB. On ' + tbText(a.tb) + ' that leaves ' + roomTxt(room(a.tb)) + '. On ' + tbText(b.tb) + ' it leaves ' + roomTxt(room(b.tb)) + '.');
        else line('After Windows, ' + tbText(a.tb) + ' holds about ' + plural(Math.max(0, room(a.tb)), 'big game') + '. ' + tbText(b.tb) + ' holds about ' + Math.max(0, room(b.tb)) + '.');
      }
      const biggest = picked.slice().sort((x, y) => (y.installGB || 0) - (x.installGB || 0))[0];
      const speed = ka == null || kb == null ? '' : kb === ka ? (rdDiff ? (rdDiff > 0 ? 'Faster' : 'Slower') + ' on paper at reading files. No loading times are published, so none are shown.' : rdA && rdB ? 'Same type of drive, at about the same listed speed.' : 'Same type of drive.') : kb === 0 ? 'A hard drive is far slower than an SSD: Windows and games take much longer to load.' : ka === 0 ? 'An SSD loads Windows and games far faster than a hard drive.' : kb > ka ? 'NVMe copies big files several times faster than SATA. Day-to-day loading is a little quicker.' : 'SATA copies big files several times slower than NVMe. Day-to-day loading is a little slower.';
      const sized = a.tb && b.tb && a.tb !== b.tb;
      const note = [biggest && biggest.installGB >= BIG_GAME_GB && sized ? biggest.name + ' alone is ' + biggest.installGB + ' GB.' : '', sized ? 'A big game is counted as ' + BIG_GAME_GB + ' GB.' : '', speed].filter(Boolean).join(' ');
      if (note) dim(note);
      const need = 60 + gamesGB; const tight = (tb) => need > tb * 1000 * 0.6; const half = (tb) => need >= tb * 1000 * 0.5;
      const ssdUses = usesNeeding(T, data, (u) => u.ssd && u.ssd === N.ssd);
      if (ka != null && kb != null && kb === 0 && ka > 0) verdict = V.warn(save ? saves + ' but far slower' : 'Far slower: a hard drive');
      else if (ka != null && kb != null && ka === 0 && kb > 0 && !(a.tb && b.tb && b.tb < N.ssd * 0.9)) verdict = V.ok(more$ ? 'Worth it: far faster than a hard drive' : 'Far faster than a hard drive');
      else if (a.tb && b.tb && b.tb > a.tb) {
        if (kb != null && ka != null && kb < ka) verdict = V.flat(save ? 'More room and ' + saves.toLowerCase() + ', but slower' : 'More room, but slower');
        else if (a.tb < N.ssd * 0.9 && b.tb >= N.ssd * 0.9) { line((ssdUses.length ? capFirst(joinAnd(ssdUses)) + (ssdUses.length > 1 ? ' need ' : ' needs ') : 'This build is specified with ') + tbText(N.ssd) + (ssdUses.length ? '' : ' of storage') + '. The current ' + tbText(a.tb) + ' falls short.'); verdict = V.ok((more$ ? 'Worth it for ' : 'Better for ') + (ssdUses[0] || 'this build')); }
        else if (picked.length && half(a.tb)) { const alt = more$ ? cheaperFix((p) => p.s.tb && !half(p.s.tb) && p.s.tb > a.tb && SSD_RANK[p.s.kind] != null && SSD_RANK[p.s.kind] >= kb && !p.s.enterprise && fit('ssd', p, sel)[0] === 'ok') : null; if (alt) { alsoDoes(alt, 'also gives ' + (picked.length === 1 ? 'this game' : 'these games') + ' room'); verdict = V.flat('Nice to have'); } else verdict = V.ok(more$ ? 'Worth it for ' + (picked.length === 1 ? 'this game' : 'these games') : 'More room for ' + (picked.length === 1 ? 'this game' : 'these games')); }
        else verdict = save ? V.ok('More room and ' + saves.toLowerCase()) : !more$ ? V.ok('More room for the same price') : V.flat('Nice to have');
      } else if (a.tb && b.tb && b.tb < a.tb) {
        if (b.tb < N.ssd * 0.9) verdict = V.warn((save ? saves + ' but too' : 'Too') + ' small for ' + (ssdUses[0] || 'this build'));
        else if (picked.length && tight(b.tb)) verdict = V.warn(save ? saves + ' but storage gets tight' : 'Storage gets tight');
        else verdict = save ? V.ok(saves + ', still enough room') : V.warn(more$ ? 'Less room and costs more' : 'Less room for the same price');
      } else if (ka != null && kb != null && ka !== kb) verdict = kb > ka ? (save ? V.ok('Faster and ' + saves.toLowerCase()) : V.flat(more$ ? 'Small gain' : 'A little faster, same price')) : (save ? V.ok(saves + ', a little slower') : more$ ? V.warn('Slower and costs more') : V.flat('A little slower'));
      else if (rdDiff > 0) verdict = save ? V.ok('Faster on paper and ' + saves.toLowerCase()) : V.flat(more$ ? 'Faster on paper, no loading times' : 'Faster on paper, same price');
      else if (rdDiff < 0) verdict = more$ ? V.warn('Slower on paper and costs more') : V.flat(save ? saves + ', slower on paper' : 'Slower on paper, same price');
    } else if (slot === 'psu') {
      numDiff(a.watts, b.watts, 'W');
      // Efficiency: only what the listings state. A listing that names no tier is
      // "not listed", never "not certified".
      const ea = EFF_RANK[a.eff] || 0, eb = EFF_RANK[b.eff] || 0;
      const effName = (s) => (s.eff ? '80 Plus ' + s.eff : s.cert ? '80 Plus certified' : 'none listed');
      if (ea && eb && eb !== ea) (eb > ea ? up : down)('80 Plus ' + b.eff, '(was ' + a.eff + ')');
      else if (eb && !ea) (a.cert ? same : up)('80 Plus ' + b.eff, '(current one: ' + effName(a) + ')');
      else if (ea && !eb) (b.cert ? same : down)(b.cert ? '80 Plus certified, no tier listed' : 'no efficiency rating listed', '(was ' + a.eff + ')');
      if (a.modular != null && b.modular != null && a.modular !== b.modular) { if (b.modular) up('modular cables'); else down('fixed cables'); }
      if (a.ff && b.ff && a.ff !== b.ff) same(b.ff + ' size', '(was ' + a.ff + ')');
      const need = cpu ? powerNeed(sel) : 0;
      const head = (w) => (!w || !need ? null : w >= need * 1.4 ? 2 : w >= need ? 1 : 0);
      const ha = head(a.watts), hb = head(b.watts);
      if (ha != null && hb != null) {
        const curTxt = ha === 0 ? 'The current ' + a.watts + ' W is too small for it.' : ha === 1 ? 'The current ' + a.watts + ' W runs it with under 40% to spare.' : '';
        if (ha === 2 && hb === 2) line('This build needs about ' + need + ' W, so both run it with plenty to spare.');
        else if (hb === 2) line('This build needs about ' + need + ' W. ' + curTxt + ' ' + b.watts + ' W gives comfortable headroom.');
        else if (hb === 1) line('This build needs about ' + need + ' W. ' + (ha === 0 ? curTxt + ' ' : '') + b.watts + ' W runs it, but with under 40% to spare.');
        else line('This build needs about ' + need + ' W, which is more than ' + b.watts + ' W.');
      }
      // Room for a faster card later only means something when both run the
      // build today and the card in it is not already a big one.
      const gw = gpuWatts(sel.gpu);
      const roomKnown = !!cpu && a.watts && b.watts && gw <= 250 && ha !== 0 && hb !== 0;
      const roomFor = (w) => roomKnown && w >= (cpuWatts(cpu) + 250 + 60) * 1.25;
      const ra = roomFor(a.watts), rb = roomFor(b.watts);
      const notes = [];
      if (ea && eb && eb !== ea) notes.push(eb > ea ? b.eff + ' wastes less power as heat than ' + a.eff + '.' : b.eff + ' wastes more power as heat than ' + a.eff + '.');
      if (a.modular != null && b.modular != null && a.modular !== b.modular) notes.push(b.modular ? 'Modular cables make a tidier build.' : 'Fixed cables leave spare leads to tuck away.');
      if (roomKnown) notes.push(ra && rb ? 'Both have room for a faster graphics card later.' : rb ? 'Room for a faster graphics card later, which the current one lacks.' : ra ? 'Less room for a faster graphics card later.' : 'Neither has room for a much faster graphics card later.');
      if (notes.length) dim(notes.join(' '));
      // The shop's own rule of thumb: Gold or better, or Bronze from a well-known maker.
      const qa = a.quality || 0, qb = b.quality || 0;
      const certA = !!(a.eff || a.cert), certB = !!(b.eff || b.cert);
      const psuAlt = (test) => (more$ ? cheaperFix((p) => (p.s.quality || 0) >= 1 && head(p.s.watts) === 2 && fit('psu', p, sel)[0] !== 'no' && test(p)) : null);
      if (hb === 0) verdict = V.warn(save ? saves + ' but too small' : 'Too small for this build');
      else if (ha === 0 && hb === 1) verdict = V.flat('Runs it, but little headroom');
      else if (ha === 0) { const alt = psuAlt((p) => (p.s.quality || 0) >= qb); if (alt) { alsoDoes(alt, 'gives that headroom too,'); verdict = V.flat('More than this build needs'); } else verdict = V.ok(more$ ? 'Worth it: proper headroom' : 'Proper headroom'); }
      else if (hb != null && ha != null && hb < ha) { if (qb >= 1 && qa < 1) dim('A better-known, certified unit, but it leaves less spare power than the current one.'); verdict = V.warn(save ? saves + ' but little headroom' : 'Less headroom'); }
      else if (qb >= 1 && qa < 1 && a.cert && !a.eff && a.brand) { line('The listing for the current one says it is 80 Plus certified but names no tier, so the two cannot be ranked on efficiency.'); }
      else if (qb >= 1 && qa < 1) {
        const curWhy = !certA ? 'The listing for the current one shows no efficiency certificate.' : !a.brand ? 'The current one is certified, but not from one of the well-known power supply makers.' : a.eff ? 'The current one is certified at the basic ' + a.eff + ' level.' : 'The listing for the current one names no efficiency tier.';
        line((b.brand ? 'An 80 Plus ' + b.eff + ' unit from a well-known power supply maker. ' : 'An 80 Plus ' + b.eff + ' unit. ') + curWhy);
        const good = b.brand ? 'certified and branded' : b.eff + ' certified';
        const alt = psuAlt(() => true);
        if (alt) { alsoDoes(alt, 'is a certified unit too,'); verdict = V.flat('More than this build needs'); } else verdict = V.ok(more$ ? 'Worth it: ' + good : capFirst(good));
      }
      else if (qb < 1 && qa >= 1 && !certB) { line('The listing shows no efficiency certificate. The current one has ' + effName(a) + '.'); verdict = V.flat(save ? saves + ', no rating listed' : 'No efficiency rating listed'); }
      else if (qb < 1 && qa >= 1 && !b.brand) { line('Certified, but not from one of the well-known power supply makers.' + (a.brand ? ' The current one is.' : '')); verdict = V.warn(save ? saves + ' but a lesser-known make' : 'A lesser-known make'); }
      else if (qb < 1 && qa >= 1 && !b.eff) { line('The listing says it is 80 Plus certified but names no tier. The current one has ' + effName(a) + '.'); verdict = V.flat(save ? saves + ', no tier listed' : 'No efficiency tier listed'); }
      else if (qb < 1 && qa >= 1) { line('Certified at the basic ' + b.eff + ' level. The current one has ' + effName(a) + '.'); verdict = V.flat(save ? saves + ', lower efficiency rating' : 'Lower efficiency rating'); }
      else if (hb != null && ha != null && hb > ha) { const alt = psuAlt((p) => (p.s.quality || 0) >= qb); if (alt) { alsoDoes(alt, 'gives that headroom too,'); verdict = V.flat('More than this build needs'); } else verdict = V.ok(more$ ? 'Worth it: proper headroom' : 'Proper headroom'); }
      else if (rb && !ra) { const alt = T.upg ? psuAlt((p) => roomFor(p.s.watts) && (p.s.quality || 0) >= qb) : null; if (alt) { alsoDoes(alt, 'has that room too,'); verdict = V.flat('More than this build needs'); } else verdict = T.upg ? V.ok(more$ ? 'Worth it for upgrades later' : 'More room to upgrade') : V.flat(more$ ? 'Only helps a later upgrade' : 'More room to upgrade'); }
      else if (ra && !rb) verdict = T.upg ? V.warn(save ? saves + ' but less room to upgrade' : 'Less room to upgrade') : V.flat(save ? saves + ', less room to upgrade' : 'Less room to upgrade');
      else if (ea && eb && eb < ea && !more$) verdict = V.flat(save ? saves + ', lower efficiency' : 'Lower efficiency, same price');
      else if (ea && eb && eb > ea && !more$) verdict = V.ok(save ? 'Higher efficiency and ' + saves.toLowerCase() : 'Higher efficiency, same price');
      else if (spec.length) verdict = more$ ? V.flat('Not needed for this build') : save ? V.ok(hb === 2 ? saves + ', still plenty of power' : saves) : V.flat('Same price');
    } else if (slot === 'mb') {
      const gained = [], lost = [];
      const wifiName = (s) => (s.wifiGen ? 'Wi-Fi ' + s.wifiGen : 'Wi-Fi');
      if (!!a.wifi !== !!b.wifi) { if (b.wifi) { up(wifiName(b) + ' built in'); gained.push('wifi'); } else { down('no Wi-Fi'); lost.push('wifi'); } }
      else if (a.wifi && b.wifi && WIFI_RANK[a.wifiGen] && WIFI_RANK[b.wifiGen] && a.wifiGen !== b.wifiGen) (WIFI_RANK[b.wifiGen] > WIFI_RANK[a.wifiGen] ? up : down)('Wi-Fi ' + b.wifiGen, '(was Wi-Fi ' + a.wifiGen + ')');
      if (a.ramSlots && b.ramSlots && a.ramSlots !== b.ramSlots) (b.ramSlots > a.ramSlots ? up : down)(b.ramSlots + ' memory slots', '(was ' + a.ramSlots + ')');
      if (a.m2 != null && b.m2 != null && a.m2 !== b.m2) (b.m2 > a.m2 ? up : down)(plural(b.m2, 'M.2 SSD slot'), '(was ' + a.m2 + ')');
      const la = parseFloat(a.lan), lb = parseFloat(b.lan);
      if (la && lb && la !== lb) (lb > la ? up : down)(b.lan + ' network', '(was ' + a.lan + ')');
      if (!!a.usb4 !== !!b.usb4) { if (b.usb4) up('USB4'); else down('no USB4'); }
      else if (!!a.usbC !== !!b.usbC) { if (b.usbC) up('rear USB-C'); else down('no rear USB-C'); }
      if (!!a.pcie5 !== !!b.pcie5) { if (b.pcie5) up('PCIe 5.0 support'); else down('no PCIe 5.0'); }
      if (a.ff && b.ff && a.ff !== b.ff) same(b.ff + ' size', '(was ' + a.ff + ')');
      const ca = chipsetOf(cur), cb = chipsetOf(cand);
      if (ca && cb && ca !== cb) same(cb + ' chipset', '(was ' + ca + ')');
      const memDdr = sel.mem && sel.mem.s && sel.mem.s.ddr;
      const ddrClash = !!(b.ddr && memDdr && memDdr !== b.ddr);
      if (ddrClash) down('takes ' + b.ddr + ' memory only', '(the ' + memDdr + ' in the build will not fit)');
      else if (a.ddr && b.ddr && a.ddr !== b.ddr) same('takes ' + b.ddr + ' memory', '(was ' + a.ddr + ')');
      const sticks = sel.mem ? (sel.mem.s.sticks || 1) : 0;
      const freeA = (a.ramSlots || 2) - sticks, freeB = (b.ramSlots || 2) - sticks;
      // The drive in the build only takes an M.2 slot if it is an M.2 drive (none chosen yet: assume it will be).
      const ssdM2 = !sel.ssd || sel.ssd.virtual ? 1 : (sel.ssd.s.kind === 'nvme' || sel.ssd.s.kind === 'm2sata' ? 1 : 0);
      const m2A = (a.m2 || 0) - ssdM2, m2B = (b.m2 || 0) - ssdM2;
      const roomUp = (freeB > 0 && freeA <= 0) || (m2B > 0 && m2A <= 0), roomDown = (freeA > 0 && freeB <= 0) || (m2A > 0 && m2B <= 0);
      if (gained.includes('wifi')) line('Connects to Wi-Fi with no separate adapter.'); else if (lost.includes('wifi')) line('No Wi-Fi: it needs a cable to the router, or a Wi-Fi adapter.');
      if (a.ramSlots && b.ramSlots && sticks && (freeA > 0) !== (freeB > 0)) line(freeB > 0 ? 'With the ' + numWord(sticks) + '-stick memory in the build, ' + plural(freeB, 'slot') + ' stay' + (freeB === 1 ? 's' : '') + ' free to add more later.' : 'The memory in the build would fill every slot, so adding more later means replacing it.');
      if ((m2A > 0) !== (m2B > 0)) line(m2B > 0 ? 'A spare M.2 slot for a second SSD later.' : 'No spare M.2 slot for a second SSD later.');
      if (la && lb && lb > la) dim('Faster networking only helps with a router or switch that supports it.');
      if (T.games.length) dim('No frame-rate change: the board does not set game speed.');
      const ups = spec.filter((x) => x.tone === 'up').length, downs = spec.filter((x) => x.tone === 'down').length;
      // Another board only stands in for this one if it has the same room itself:
      // a free memory slot and a spare M.2 slot wherever this board has them.
      const pFree = (p) => (p.s.ramSlots ? p.s.ramSlots - sticks : 0), pM2 = (p) => (p.s.m2 || 0) - ssdM2;
      const sameBase = (p) => (!b.ddr || p.s.ddr === b.ddr) && fit('mb', p, sel)[0] !== 'no';
      const roomy = (p) => (freeB <= 0 || pFree(p) > 0) && (m2B <= 0 || pM2(p) > 0) && (!b.wifi || p.s.wifi) && sameBase(p);
      if (ddrClash) { line('This board takes ' + b.ddr + ' memory. The ' + memDdr + ' memory in the build will not fit it, so the memory would have to change too.'); verdict = V.warn(save ? saves + ' but needs ' + b.ddr + ' memory' : 'Needs ' + b.ddr + ' memory'); }
      else if (roomUp && !roomDown) { const alt = T.upg && more$ ? cheaperFix(roomy) : null; if (alt) { alsoDoes(alt, 'has the same room to grow'); verdict = V.flat(ups > 2 ? 'Nice to have' : 'More than this build needs'); } else verdict = T.upg ? V.ok(more$ ? 'Worth it for upgrades later' : 'More room to upgrade') : V.flat(more$ ? 'Only helps a later upgrade' : 'More room to upgrade'); }
      else if (roomDown && !roomUp) verdict = T.upg ? V.warn(save ? saves + ' but less room to upgrade' : 'Less room to upgrade') : V.flat(save ? saves + ', less room to upgrade' : 'Less room to upgrade');
      else if (gained.includes('wifi')) { const alt = more$ ? cheaperFix((p) => p.s.wifi && (freeA <= 0 || pFree(p) > 0) && (m2A <= 0 || pM2(p) > 0) && sameBase(p)) : null; if (alt) { alsoDoes(alt, 'has Wi-Fi too'); verdict = V.flat('Wi-Fi, but a cheaper board has it too'); } else verdict = V.flat(more$ ? 'Worth it if it needs Wi-Fi' : 'Adds Wi-Fi'); }
      else if (lost.includes('wifi')) verdict = V.flat(save ? saves + ', but no Wi-Fi' : 'No Wi-Fi');
      else if (ups || downs) verdict = more$ ? V.flat(ups ? 'Nice to have' : 'Fewer features, costs more') : save ? (downs ? V.flat(saves + ', fewer features') : V.ok('More features and ' + saves.toLowerCase())) : V.flat('Same price');
    } else if (slot === 'case') {
      if (a.fans != null && b.fans != null && a.fans !== b.fans) (b.fans > a.fans ? up : down)(plural(b.fans, 'fan') + ' fitted', '(was ' + a.fans + ')');
      if (!!a.usbC !== !!b.usbC) { if (b.usbC) up('front USB-C'); else down('no front USB-C'); }
      const atxA = !!(a.takes && a.takes.includes('ATX')), atxB = !!(b.takes && b.takes.includes('ATX'));
      if (a.takes && b.takes && atxA !== atxB) { if (atxB) up('takes full-size ATX boards'); else down('no room for a full-size ATX board'); }
      if (a.gpuMax && b.gpuMax && a.gpuMax !== b.gpuMax) (b.gpuMax > a.gpuMax ? up : down)('graphics cards up to ' + b.gpuMax + ' mm', '(was ' + a.gpuMax + ')');
      if (a.size && b.size && a.size !== b.size) same(b.size, '(was ' + a.size.toLowerCase() + ')');
      if ((a.glass || '') !== (b.glass || '')) same(!b.glass ? (a.glass === 'Mesh' ? 'no mesh front' : 'no glass side') : b.glass === 'Mesh' ? 'mesh front' : b.glass.toLowerCase());
      if (!!a.rgb !== !!b.rgb) same(b.rgb ? 'RGB lighting' : 'no RGB lighting');
      if (!!a.quiet !== !!b.quiet && b.quiet) same('sound-damped');
      if (!!a.includesPsu !== !!b.includesPsu) same(b.includesPsu ? 'power supply included' : 'no power supply included');
      const warm = (sel.gpu && !sel.gpu.virtual && gpuWatts(sel.gpu) >= 200) || cpuWatts(cpu) >= 105;
      const fanUp = a.fans != null && b.fans != null && b.fans > a.fans, fanDown = a.fans != null && b.fans != null && b.fans < a.fans;
      if (fanUp) line('More fans fitted moves more air from day one, with nothing extra to buy.' + (warm ? ' This build runs warm, so that helps.' : ''));
      else if (fanDown) line('Fewer fans fitted.' + (warm ? ' This build runs warm, so it may need a fan adding.' : ''));
      const ups = spec.filter((x) => x.tone === 'up').length, downs = spec.filter((x) => x.tone === 'down').length;
      if (fanUp && warm) verdict = V.flat(more$ ? 'Better airflow for this build' : 'Better airflow');
      else if (fanDown && warm) verdict = V.flat(save ? saves + ', less airflow' : 'Less airflow');
      else if (ups && !downs) verdict = more$ ? V.flat('Nice to have') : V.ok(save ? 'More features and ' + saves.toLowerCase() : 'More features, same price');
      else if (downs && !ups) verdict = save ? V.flat(saves + ', fewer features') : V.flat('Fewer features');
      else verdict = V.flat(save ? saves + ', down to looks' : 'Down to looks');
    } else if (slot === 'cool') {
      const w = cpuWatts(cpu); const hot = w >= 105; const cname = cpu ? vsName('cpu', cpu) : 'processor';
      // true: the processor comes with a cooler; false: it does not; null: the listing does not say.
      const boxed = cpu ? cpu.s.cooler : null;
      const kind = (p) => (p.s.liquid ? 'liquid cooler' : 'air cooler');
      // Figures some listings give: the heat the cooler is rated for, and its noise at full speed.
      const rated = (p) => { const m = p.virtual ? null : String(p.title || '').match(/\b(\d{2,3})\s?W\s*(?:TDP|heat dissipation)\b/i); return m ? +m[1] : null; };
      const noise = (p) => { const m = p.virtual ? null : String(p.title || '').match(/\b(\d{2}(?:\.\d)?)\s?dB\s?\(?A?\)?/i); return m ? +m[1] : null; };
      const ra = rated(cur), rb = rated(cand), na = noise(cur), nb = noise(cand);
      const anyFigure = !!(rb || nb || ra || na);
      const tooSmall = !!(rb && w && rb < w);
      const fits = (p) => fit('cool', p, sel)[0] === 'ok' && !(rated(p) && w && rated(p) < w);
      if (!cpu) {
        if (cand.virtual) down('no separate cooler', '(uses the one in the processor box)'); else if (cur.virtual) up('a separate ' + kind(cand));
        dim('Choose a processor to see whether it needs a separate cooler.');
        verdict = V.flat(save ? saves + ', no processor chosen' : 'No processor chosen yet');
      } else if (cur.virtual) {
        up('a separate ' + kind(cand));
        if (rb) same('rated for ' + rb + ' W'); if (nb) same(nb + ' dB(A) at full speed');
        if (tooSmall) { line('Rated for ' + rb + ' W. The ' + cname + ' gives off about ' + w + ' W.'); verdict = V.warn('Rated below this processor'); }
        else if (boxed === false) {
          line('The ' + cname + ' has no cooler in the box, so the build needs one.');
          const alt = more$ ? cheaperFix(fits) : null;
          if (alt) { alsoDoes(alt, 'fits this processor too,'); verdict = V.flat('Needed, but a cheaper one fits'); } else verdict = V.ok('Needed: no cooler in the box');
        } else if (boxed == null) { line('The listing does not say whether the ' + cname + ' comes with a cooler. If it does not, the build needs one.'); verdict = V.flat('Check if a cooler is included'); }
        else if (hot) {
          line('The ' + cname + ' runs hot (about ' + w + ' W), which is a lot for the cooler in the box.');
          const alt = more$ ? cheaperFix(fits) : null;
          if (alt) { alsoDoes(alt, 'fits this processor too,'); verdict = V.flat('Nice to have'); } else verdict = V.ok('Worth it for this processor');
        } else { line('The cooler in the box is enough for the ' + cname + ', so a separate one is optional.'); verdict = V.flat('Not needed for this processor'); }
      } else if (cand.virtual) {
        down('no separate cooler', '(uses the one in the processor box)');
        if (boxed === false) { line('The ' + cname + ' has no cooler in the box, so it cannot go without one.'); verdict = V.warn(save ? saves + ' but no cooler in the box' : 'No cooler in the box'); }
        else if (boxed == null) { line('The listing does not say whether the ' + cname + ' comes with a cooler.'); verdict = V.flat(save ? saves + ' if a cooler is included' : 'Check if a cooler is included'); }
        else if (hot) { line('The ' + cname + ' runs hot (about ' + w + ' W), which is a lot for the cooler in the box.'); verdict = V.warn(save ? saves + ' but small for this processor' : 'Small for this processor'); }
        else { line('The cooler in the box is enough for the ' + cname + '.'); verdict = save ? V.ok(saves + ', enough for this processor') : V.flat('Enough for this processor'); }
      } else {
        if (!!a.liquid !== !!b.liquid) same(kind(cand), '(was ' + (a.liquid ? 'liquid' : 'air') + ')');
        const mm = (p) => { const m = String(p.title || '').match(/\b(120|240|280|360|420)\s?mm\b/i); return p.s.liquid && m ? +m[1] : null; };
        const ma = mm(cur), mb2 = mm(cand);
        if (ma && mb2 && ma !== mb2) (mb2 > ma ? up : down)(mb2 + ' mm radiator', '(was ' + ma + ')');
        if (ra && rb && ra !== rb) (rb > ra ? up : down)('rated for ' + rb + ' W', '(was ' + ra + ')'); else if (rb && !ra) same('rated for ' + rb + ' W');
        if (na && nb && na !== nb) (nb < na ? up : down)(nb + ' dB(A) at full speed', '(was ' + na + ')'); else if (nb && !na) same(nb + ' dB(A) at full speed');
        if (b.liquid && !a.liquid) line('A liquid cooler moves the heat to a radiator on the case. It suits hot processors and takes more fitting.' + (hot ? ' The ' + cname + ' is one (about ' + w + ' W).' : ' The ' + cname + ' does not need it.'));
        else if (a.liquid && !b.liquid) line('An air cooler is simpler, with no pump to wear out.' + (w >= 125 && !rb ? ' The ' + cname + ' runs hot (about ' + w + ' W), so check this one is rated for it.' : ''));
        const bigger = (b.liquid && !a.liquid) || (ma && mb2 && mb2 > ma) || (ra && rb && rb > ra);
        const curSmall = !!(ra && w && ra < w);
        if (tooSmall) { line('Rated for ' + rb + ' W. The ' + cname + ' gives off about ' + w + ' W.'); verdict = V.warn(save ? saves + ' but rated below this processor' : 'Rated below this processor'); }
        else if (curSmall) {
          line('The cooler in the build is rated for ' + ra + ' W, below the ' + cname + '’s ' + w + ' W.' + (rb ? ' This one is rated for ' + rb + ' W.' : ' This listing gives no rating, so check it is rated for at least ' + w + ' W.'));
          if (!rb) verdict = V.flat('Check it is rated for this processor');
          else { const alt = more$ ? cheaperFix((p) => fits(p) && !!rated(p)) : null; if (alt) { alsoDoes(alt, 'is rated for it too,'); verdict = V.flat('Fixes it, but a cheaper one does too'); } else verdict = V.ok(save ? saves + ' and rated for this processor' : more$ ? 'Worth it: rated for this processor' : 'Rated for this processor'); }
        }
        else if (save) verdict = V.flat(anyFigure ? saves : saves + ', no figures to compare');
        else verdict = V.flat(more$ && hot && bigger ? 'Nice to have for a hot processor' : anyFigure || spec.length ? (more$ ? 'Not needed for this processor' : 'Same price') : 'No figures to compare');
      }
      dim(anyFigure ? (!(nb && (na || cur.virtual)) ? 'No noise figures to compare, so none are claimed.' : 'Noise figures are the makers’ own, at full fan speed.') : 'No noise or temperature figures are listed, so none are shown.');
    } else if (slot === 'os') {
      const PRO = 'BitLocker drive encryption, Remote Desktop into this PC and joining a work network';
      if (cur.virtual) { up((b.edition ? 'Windows 11 ' + b.edition : 'a Windows') + ' licence'); line('Needed unless the customer has a Windows 11 licence to move across.'); if (b.edition === 'Pro') dim('Pro adds ' + PRO + '.'); verdict = V.flat('Needed without a licence'); }
      else if (cand.virtual) { down('no Windows licence'); line('Only works if the customer has a Windows 11 licence to move across.'); verdict = V.flat(save ? saves + ' with their own licence' : 'Needs their own licence'); }
      else if (a.edition && b.edition && a.edition !== b.edition) {
        if (b.edition === 'Pro') { up('Pro edition'); line('Pro adds ' + PRO + '.'); dim('Most home users need none of these. No difference in speed or games.'); verdict = V.flat(more$ ? 'Only for work features' : 'Adds work features'); }
        else { down('Home edition'); line('Home leaves out ' + PRO + '.'); dim('No difference in speed or games.'); verdict = save ? V.ok(saves + ', fine for home use') : V.flat('Fine for home use'); }
      }
    }

    const noDiff = !spec.length;
    if (noDiff) same('same spec listed');
    spec[0].text = capFirst(spec[0].text);
    if (!verdict) verdict = more$ ? V.flat('No listed gain') : save ? V.ok(noDiff ? saves + ', same spec listed' : saves) : V.flat(noDiff ? 'Same price, same spec listed' : 'Same price');
    const ups = spec.filter((x) => x.tone === 'up').length, downs = spec.filter((x) => x.tone === 'down').length;
    return { delta: d, vs, verdict, specLabel: ups && !downs ? 'You get' : downs && !ups ? 'You lose' : 'Changes', spec, fps, more, lines };
  }
  // The part in the build: its frame rates at the chosen settings.
  function nowFps(sel, tgt, data) {
    if (!sel || !sel.cpu || !tgt || !(tgt.games || []).length) return null;
    const items = [];
    for (const k of tgt.games) { const g = data.GAMES[k]; if (!g) continue; const e = sureFps(sel.cpu, sel.gpu, k, tgt, data); if (e) items.push({ game: g.name, fps: e.fps }); }
    items.sort((x, y) => x.fps - y.fps);
    return items.length ? { lead: 'At ' + settingsName(tgt), items: items.slice(0, 4), more: Math.max(0, items.length - 4) } : null;
  }

  const api = { DEFAULT_MARKUPS, PROFIT_DEFAULTS, markupFor, profit, shortName, SLOTS, REQUIRED, VIRTUAL, smallPsuCase, chipsetOf, cpuFamily, boardCpu, enrich, estFps, worst, fit, checks, upgradeOf, needs, price, sellPrice, feePrice, powerNeed, cpuWatts, autoBuild, suggest, compare, nowFps };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TMPcbEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
