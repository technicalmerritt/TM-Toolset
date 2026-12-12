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

  const api = { DEFAULT_MARKUPS, PROFIT_DEFAULTS, markupFor, profit, shortName, SLOTS, REQUIRED, VIRTUAL, smallPsuCase, chipsetOf, cpuFamily, boardCpu, enrich, estFps, worst, fit, checks, upgradeOf, needs, price, sellPrice, feePrice, powerNeed, cpuWatts, autoBuild, suggest };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TMPcbEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
