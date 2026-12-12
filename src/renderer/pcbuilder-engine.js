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
      out.push(Object.assign({}, p, { s }));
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
  function gpuWatts(gpu) { return gpu && !gpu.virtual ? (gpu.s.power || 150) : 0; }
  function powerNeed(sel) { return Math.round((cpuWatts(sel.cpu) + gpuWatts(sel.gpu) + 60) / 10) * 10; }

  // ---- FPS ----
  function estFps(cpu, gpu, gameKey, tgt, data) {
    const g = data.GAMES[gameKey]; if (!g || !cpu) return { fps: 0, limit: '', known: false };
    const dedicated = gpu && !gpu.virtual;
    const idx = dedicated ? gpu.s.index : cpu.s.igpuIndex;
    if (!idx) return { fps: 0, limit: dedicated ? 'graphics card' : 'built-in graphics', known: !!dedicated && gpu.s.index != null };
    const resF = tgt.res === '2160' ? g.res2160 : tgt.res === '1440' ? g.res1440 : 1;
    const gpuFps = g.base1080High * idx / 100 * (g.settings[tgt.set] || 1) * resF;
    const cpuFps = g.cpuCap * (cpu.s.perf || 70) / 100;
    let fps = Math.min(gpuFps, cpuFps);
    // Not enough video memory: heavy stutter, count it as well short of target.
    const vram = dedicated ? gpu.s.vram : null;
    const vramShort = vram && g.minVramGB && vram < g.minVramGB && tgt.set !== 'low';
    if (vramShort) fps *= 0.6;
    return { fps: Math.round(fps), limit: gpuFps <= cpuFps ? (dedicated ? 'graphics card' : 'built-in graphics') : 'processor', known: !!(cpu.s.perf && (dedicated ? gpu.s.index : true)), vramShort: !!vramShort };
  }
  function worst(cpu, gpu, tgt, data) {
    let w = null;
    for (const k of tgt.games) { const e = estFps(cpu, gpu, k, tgt, data); if (!w || e.fps < w.fps) w = Object.assign({ game: k }, e); }
    return w;
  }

  // ---- compatibility ----
  // Returns ['ok' | 'check' | 'no', reason].
  // Slim cases that only take a small (TFX/SFX) power supply.
  function smallPsuCase(k) { const t = (k && k.title) || ''; return /\b(TFX|SFX)\b/i.test(t) && !/\bATX\s+(PSU|power)/i.test(t); }
  function fit(slot, p, sel) {
    const s = p.s || {}; const cpu = sel.cpu, mb = sel.mb, mem = sel.mem, kase = sel.case;
    switch (slot) {
      case 'cpu':
        if (!s.socket) return ['check', "Listing doesn't name the socket"];
        if (mb && mb.s.socket && mb.s.socket !== s.socket) return ['no', 'The chosen board is ' + mb.s.socket];
        return ['ok', s.socket + (s.socketInferred ? ' (from the model name)' : '') + (s.cores ? ' · ' + s.cores + ' cores' : '')];
      case 'mb': {
        if (!s.socket) return ['check', "Listing doesn't name the socket"];
        if (cpu && cpu.s.socket && cpu.s.socket !== s.socket) return ['no', 'Needs a ' + cpu.s.socket + ' board for the chosen processor'];
        if (kase && kase.s.takes && s.ff && !kase.s.takes.includes(s.ff)) return ['no', s.ff + " board won't fit the chosen case"];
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
        if (s.none) { if (!cpu) return ['check', 'Choose a processor first']; return cpu.s.igpu ? ['ok', 'Processor has built-in graphics' + (cpu.s.igpuName ? ' (' + cpu.s.igpuName + ')' : '')] : ['no', 'This processor has no graphics. Add a card']; }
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
  function sellPrice(p, st) { return p && p.price ? pennies(p.price * (1 + (st.markupPct || 0) / 100) * (st.includeVat === false ? 1 : 1.2)) : 0; }
  function feePrice(st) { return pennies((st.buildFee || 0) * (st.includeVat === false ? 1 : 1.2)); }
  function price(sel, st) {
    let trade = 0, parts = 0;
    for (const k of SLOTS) { const p = sel[k]; if (p && !p.virtual && p.price) { trade += p.price; parts += sellPrice(p, st); } }
    parts = pennies(parts); const fee = feePrice(st);
    const total = pennies(parts + fee);
    const net = st.includeVat === false ? total : pennies(total / 1.2);
    return { trade: pennies(trade), parts, fee, net, vat: pennies(total - net), total, margin: pennies(net - trade), incVat: st.includeVat !== false };
  }

  // ---- whole-build picker ----
  // Every in-stock processor x graphics option (built-in graphics included) is
  // tried with compatible boards, memory, storage, case, cooler and PSU that
  // meet the tier's floors. Budget/Mid: cheapest that hits every target (with
  // upgradability worth upgWeight GBP of trade per point when on). High-end:
  // fastest, then most upgradable, then cheapest.
  function autoBuild(cat, tgt, data, keep) {
    const T = data.TIERS[tgt.tier] || data.TIERS.mid; const N = needs(tgt, data);
    const inStock = (arr) => (arr || []).filter((p) => p.stock > 0 && p.price > 0);
    const cheap = (arr) => arr.slice().sort((a, b) => a.price - b.price);
    const minCores = Math.max(N.cores || 0, T.minCores || 0);
    const cpus = inStock(cat.cpu).filter((c) => c.s.socket && (c.s.cores || 0) >= minCores && (c.s.perf || 0) >= (T.minCpu || 0));
    // Halo cards (RTX 5090 class) only when nothing else can reach the target.
    const allGpus = inStock(cat.gpu).filter((g) => g.s.index && !g.s.workstation);
    const gpus = [VIRTUAL.gpu].concat(allGpus.filter((g) => g.s.index < 230));
    const halo = allGpus.filter((g) => g.s.index >= 230);
    const boards = inStock(cat.mb).filter((m) => m.s.socket && m.s.ff && m.s.ddr);
    const mems = inStock(cat.mem).filter((r) => r.s.ddr && r.s.gb >= N.ram);
    const ssds = cheap(inStock(cat.ssd).filter((d) => d.s.tb >= N.ssd && (d.s.kind === 'nvme') && !d.s.enterprise));
    const cases = cheap(inStock(cat.case).filter((k) => k.s.takes && !k.s.includesPsu && !smallPsuCase(k)));
    const coolers = cheap(inStock(cat.cool).filter((f) => f.s.sockets && !f.s.liquid));
    const psus = cheap(inStock(cat.psu).filter((x) => x.s.watts && x.s.ff === 'ATX' && x.s.quality >= T.psuQ));
    if (!cpus.length || !boards.length || !mems.length || !ssds.length || !cases.length || !psus.length) return { ok: false, msg: 'Not enough parts in stock to build from yet. Check the Target catalogue has loaded.' };

    // Per socket+ddr: a few cheap boards plus the most upgradable cheap one.
    const boardSets = {};
    for (const m of cheap(boards)) { const k = m.s.socket + '|' + m.s.ddr; (boardSets[k] = boardSets[k] || []).push(m); }
    for (const k in boardSets) { const l = boardSets[k]; const best = l.filter((m) => (m.s.ramSlots || 2) >= 4 && (m.s.m2 || 0) >= 2).slice(0, 2); boardSets[k] = [...new Set(l.slice(0, 3).concat(best))]; }
    // Two-stick kits run dual-channel (matters for games and built-in graphics); a single stick only if no kit fits.
    const memFor = (mb) => { const l = cheap(mems.filter((r) => r.s.ddr === mb.s.ddr && r.s.sticks <= (mb.s.ramSlots || 2))); const kit = l.filter((r) => r.s.sticks === 2); return kit.length ? kit.slice(0, 1) : l.slice(0, 1); };
    const ssd = ssds[0];
    const os = keep && keep.os !== undefined ? keep.os : null;

    let best = null;
    const run = (gpuList) => { best = null; for (const cpu of cpus) for (const gpu of gpuList) {
      if (N.gpu && (gpu.virtual || (gpu.s.index || 0) < N.gpuMin)) continue;
      if (gpu.virtual && !cpu.s.igpu) continue;
      const w = tgt.games.length ? worst(cpu, gpu, tgt, data) : { fps: Infinity, known: true };
      if (tgt.games.length && !w.fps) continue;
      const hits = !tgt.games.length || w.fps >= tgt.fps * T.head;
      const boxedOk = cpu.s.cooler === true && !T.cool && cpuWatts(cpu) <= 105;
      const cool = boxedOk ? VIRTUAL.cool : coolers.find((f) => f.s.sockets.includes(cpu.s.socket));
      if (!cool) continue;
      const need = Math.round((cpuWatts(cpu) + gpuWatts(gpu) + 60) / 10) * 10;
      const psuA = psus.find((x) => x.s.watts >= need * 1.4); if (!psuA) continue;
      const psuB = psus.find((x) => x.s.watts >= Math.max(need * 1.4, (cpuWatts(cpu) + 250 + 60) * 1.25));
      for (const ddr of ['DDR5', 'DDR4']) {
        for (const mb of boardSets[cpu.s.socket + '|' + ddr] || []) {
          // Big graphics cards and high-end builds get a full-size (ATX) case.
          const wantAtx = T.atxCase || (!gpu.virtual && gpuWatts(gpu) >= 200);
          const kase = cases.find((k) => k.s.takes.includes(mb.s.ff) && (!wantAtx || k.s.takes.includes('ATX'))); if (!kase) continue;
          for (const mem of memFor(mb)) for (const psu of [...new Set([psuA, psuB].filter(Boolean))]) {
            const sel = { cpu, mb, mem, ssd, gpu, psu, case: kase, cool };
            const cost = Object.values(sel).reduce((a, x) => a + (x.virtual ? 0 : x.price), 0);
            const up = upgradeOf(sel, data).score;
            const perf = tgt.games.length ? w.fps : (cpu.s.perf || 60) + (gpu.virtual ? 0 : gpu.s.index || 0) * 0.2;
            const value = cost - (tgt.upg ? up * (T.upgWeight || 0) : 0);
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
    if (!best) return { ok: false, msg: 'No compatible build in stock meets those needs.' };
    if (os !== null) best.sel.os = os;
    else { const wins = cheap(inStock(cat.os).filter((o) => o.s.windows && o.s.edition === 'Home')); best.sel.os = wins[0] || cheap(inStock(cat.os).filter((o) => o.s.windows))[0] || VIRTUAL.os; }
    return { ok: true, sel: best.sel, hits: best.hits, w: best.w, up: best.up };
  }

  const api = { SLOTS, REQUIRED, VIRTUAL, smallPsuCase, enrich, estFps, worst, fit, checks, upgradeOf, needs, price, sellPrice, feePrice, powerNeed, cpuWatts, autoBuild };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TMPcbEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
