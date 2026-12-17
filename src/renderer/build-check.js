'use strict';

// Custom build check: a build saved in PC Builder for this ticket, set beside
// what Windows can see in the PC (the Information tab's facts).
//
// Pure functions, so they can be tested without a window. Only each part's
// TITLE is read from the saved build: never its supplier code or its price,
// so nothing here can show a trade price or a part code. Matching is by model
// number (7700X, B650, RTX 4060 Ti, 2TB), so different wording from the
// supplier does not count as a mismatch.
(function () {
  const PART_ROWS = [
    { slot: 'cpu', label: 'Processor' },
    { slot: 'mb', label: 'Motherboard' },
    { slot: 'mem', label: 'Memory' },
    { slot: 'ssd', label: 'Storage' },
    { slot: 'gpu', label: 'Graphics' },
    { slot: 'os', label: 'Windows' },
  ];
  const EYE_SLOTS = [['psu', 'Power supply'], ['case', 'case'], ['cool', 'cooler']];

  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
  const arr = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

  // Words in upper case with punctuation removed ("RTX 4060 Ti" -> RTX, 4060, TI).
  function words(s) { return str(s, 300).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean); }
  // Things that are not a model number: sizes, speeds, memory types, sockets.
  // Supplier titles also carry clock speeds ("3.3GHz" splits into 3 and 3GHZ),
  // a graphics card's memory as "16G", core and thread counts ("20C/28T") and
  // an M.2 drive's length ("2280"); none of these is in what Windows reports.
  // 5600G and 13400T (4-5 digits) are still model numbers.
  const NOT_MODEL = /^(\d+(GB|TB|MB|MHZ|GHZ|MT|MTS|W|MM|CM|HZ|NM|V|L)|\d{1,2}G|\d{1,3}[CT]|22(30|42|60|80|110)|\d+X\d+GB|\dX|DDR\d|LPDDR\d|GDDR\d\w?|AM\d|LGA\d+|M2|PCIE\d?|GEN\d|NVME\d?|SATA\d?|USB\d?|WIFI\d?\w?|\d{1,2}|X\d)$/;
  const SUFFIX = new Set(['TI', 'SUPER', 'XT', 'XTX', 'X3D', 'GRE']);
  // The model numbers in a part's title: words with a digit (3+ characters),
  // plus a suffix that changes the model (4060 Ti is not 4060).
  function modelTokens(s) {
    const w = words(s);
    const out = [];
    for (let i = 0; i < w.length; i++) {
      const t = w[i];
      if (t.length < 3 || !/\d/.test(t) || NOT_MODEL.test(t)) continue;
      out.push(SUFFIX.has(w[i + 1]) ? t + ' ' + w[i + 1] : t);
    }
    return out;
  }
  // Every model number of the order is in what Windows reports, and a suffix
  // the order does not have (Ti, Super) is not.
  function sameModel(ordered, found) {
    const want = modelTokens(ordered);
    if (!want.length) return null; // nothing to match on
    const fw = words(found);
    const has = (tok) => {
      const parts = tok.split(' ');
      const i = fw.indexOf(parts[0]);
      if (i < 0) return false;
      if (parts[1]) return fw[i + 1] === parts[1];
      return !SUFFIX.has(fw[i + 1]);
    };
    return want.every(has);
  }
  // "2TB" -> 2000, "500GB" -> 500, "32GB (2x16GB)" -> 32 (the first total).
  function sizeGB(s) {
    const t = str(s, 300).toUpperCase();
    let m = /(\d+(?:\.\d+)?)\s*TB\b/.exec(t);
    if (m) return Math.round(Number(m[1]) * 1000);
    m = /(?:^|[^X\d])(\d{2,4})\s*GB\b/.exec(t);
    return m ? Number(m[1]) : null;
  }
  function kitMHz(s) {
    const t = str(s, 300).toUpperCase();
    const m = /(\d{4})\s*(MHZ|MT\/?S)\b/.exec(t) || /DDR\d-(\d{4})\b/.exec(t);
    return m ? Number(m[1]) : null;
  }
  function ddrGen(s) { const m = /\bDDR([2-5])\b/.exec(str(s, 300).toUpperCase()); return m ? 'DDR' + m[1] : ''; }
  const sizeText = (g) => (g >= 1000 ? Math.round(g / 100) / 10 + ' TB' : Math.round(g) + ' GB');
  const near = (a, b, pct) => Math.abs(a - b) <= Math.max(a, b) * pct;

  function row(label, ordered, found, result, extra) {
    return Object.assign({ label, ordered, found, sub: '', result, text: RESULT_TEXT[result] || '', cls: RESULT_CLS[result] || '' }, extra || {});
  }
  const RESULT_TEXT = { match: 'Matches', size: 'Different size', different: 'Different', speed: 'Turn on XMP', eye: 'Check by eye', activate: 'Not activated' };
  const RESULT_CLS = { match: 'ok', size: 'bad', different: 'bad', speed: 'warn', eye: 'flat', activate: 'warn' };

  // build: { parts: { slot: { title, virtual? } } }  (code and price are ignored)
  // facts: the Information tab's data (cpu, board, memory, disks, graphics, os)
  // -> { rows, issues: [text], different, toCheck, memory: { kit, run } | null }
  function compare(build, facts) {
    const parts = (build && build.parts && typeof build.parts === 'object') ? build.parts : {};
    const f = facts && typeof facts === 'object' ? facts : {};
    const title = (slot) => (parts[slot] && !parts[slot].virtual ? str(parts[slot].title, 200) : '');
    const rows = [];
    const issues = [];
    const later = []; // things to change in the BIOS: listed after the wrong parts
    let memory = null;
    const amd = /\b(AMD|RYZEN)\b/i.test(title('cpu') + ' ' + str(f.cpu && f.cpu.name));
    const fix = (what) => 'Fit the right ' + what + ', or change the build and the quote with the customer.';
    const fixLater = fix('part');

    for (const { slot, label } of PART_ROWS) {
      const ordered = title(slot);
      if (!ordered) {
        if (slot === 'gpu' && parts.gpu && parts.gpu.virtual) rows.push(row(label, 'Built-in graphics', str(arr(f.graphics).map((g) => g && g.name).filter(Boolean).join(', '), 200) || 'Windows can’t read this', 'eye'));
        continue;
      }
      if (slot === 'cpu') {
        const found = str(f.cpu && f.cpu.name, 160);
        if (!found) { rows.push(row(label, ordered, 'Windows can’t read this', 'eye')); continue; }
        const same = sameModel(ordered, found);
        rows.push(row(label, ordered, found, same === false ? 'different' : same ? 'match' : 'eye'));
        if (same === false) issues.push(label + ': the order is for ' + ordered + ', but this PC has ' + found + '. ' + fixLater);
      } else if (slot === 'mb') {
        const b = f.board || {};
        const found = str([b.manufacturer, b.product].filter(Boolean).join(' '), 160);
        if (!found) { rows.push(row(label, ordered, 'Windows can’t read this', 'eye')); continue; }
        const same = sameModel(ordered, found);
        rows.push(row(label, ordered, found, same === false ? 'different' : same ? 'match' : 'eye'));
        if (same === false) issues.push(label + ': the order is for ' + ordered + ', but this PC has ' + found + '. ' + fixLater);
      } else if (slot === 'mem') {
        const m = f.memory || {};
        const mods = arr(m.modules).filter((x) => x && typeof x === 'object');
        const capSum = mods.reduce((t, x) => t + (num(x.capacityGB) || 0), 0);
        const total = capSum || (num(m.totalGB) ? Math.round(num(m.totalGB)) : 0);
        if (!total) { rows.push(row(label, ordered, 'Windows can’t read this', 'eye')); continue; }
        const gens = [...new Set(mods.map((x) => str(x.generation, 12)).filter(Boolean))];
        const found = total + ' GB' + (gens.length ? ' ' + gens.join('/') : '') + (mods.length ? ', ' + mods.length + (mods.length === 1 ? ' stick' : ' sticks') : '');
        const want = sizeGB(ordered);
        const wantGen = ddrGen(ordered);
        const kit = kitMHz(ordered);
        const run = mods.reduce((t, x) => Math.max(t, num(x.configuredMHz) || 0), 0) || null;
        if (kit && run) memory = { kit, run };
        let r = 'match', sub = '';
        if (want && !near(want, total, 0.06)) r = 'size';
        else if (wantGen && gens.length && !gens.includes(wantGen)) r = 'different';
        else if (kit && run && run < kit * 0.97) { r = 'speed'; sub = 'Running at ' + run + ' MHz, not ' + kit; }
        const out = row(label, ordered, found, r, { sub });
        if (r === 'speed') out.text = amd ? 'Turn on EXPO' : 'Turn on XMP';
        rows.push(out);
        if (r === 'size') issues.push('Memory: the order is for ' + want + ' GB, and ' + total + ' GB is fitted. ' + fix('memory'));
        if (r === 'different') issues.push('Memory: the order is for ' + wantGen + ', but this PC has ' + gens.join('/') + '. ' + fix('memory'));
        if (r === 'speed') later.push('Memory: the kit is sold as ' + kit + ' MHz but is running at ' + run + '. Turn on ' + (amd ? 'EXPO' : 'XMP') + ' in the BIOS, then press Check again.');
      } else if (slot === 'ssd') {
        const disks = arr(f.disks).filter((d) => d && typeof d === 'object' && str(d.model));
        if (!disks.length) { rows.push(row(label, ordered, 'Windows can’t read this', 'eye')); continue; }
        const want = sizeGB(ordered);
        const byModel = disks.filter((d) => sameModel(ordered, d.model) === true);
        const bySize = want ? disks.filter((d) => num(d.sizeGB) && near(want, num(d.sizeGB), 0.1)) : [];
        const pick = byModel.find((d) => !want || (num(d.sizeGB) && near(want, num(d.sizeGB), 0.1))) || byModel[0] || bySize[0] || disks[0];
        const got = num(pick.sizeGB);
        const sub = got ? Math.round(got) + ' GB' : '';
        let r;
        if (want && got && !near(want, got, 0.1)) r = 'size';
        else if (sameModel(ordered, pick.model) === false && !(want && got && near(want, got, 0.1))) r = 'different';
        else if (sameModel(ordered, pick.model) === false) r = 'eye';
        else r = 'match';
        rows.push(row(label, ordered, str(pick.model, 160), r, { sub }));
        if (r === 'size') issues.push('Storage: the order is for a ' + sizeText(want) + ' drive, and a ' + sizeText(got) + ' drive is fitted. ' + fix('drive'));
        if (r === 'different') issues.push('Storage: the order is for ' + ordered + ', but this PC has ' + str(pick.model, 160) + '. ' + fixLater);
      } else if (slot === 'gpu') {
        const gs = arr(f.graphics).map((g) => str(g && g.name, 160)).filter(Boolean);
        if (!gs.length) { rows.push(row(label, ordered, 'Windows can’t read this', 'eye')); continue; }
        const hit = gs.find((g) => sameModel(ordered, g) === true);
        const anyKnown = modelTokens(ordered).length > 0;
        rows.push(row(label, ordered, hit || gs.join(', '), hit ? 'match' : anyKnown ? 'different' : 'eye'));
        if (!hit && anyKnown) issues.push(label + ': the order is for ' + ordered + ', but this PC has ' + gs.join(', ') + '. ' + fixLater);
      } else if (slot === 'os') {
        const os = f.os || {};
        const found = str(os.name, 120).replace(/^Microsoft\s+/i, '');
        if (!found) { rows.push(row(label, ordered, 'Windows can’t read this', 'eye')); continue; }
        const ver = (s) => { const m = /\bWINDOWS\s+(\d{2})\b/.exec(str(s).toUpperCase()); return m ? m[1] : ''; };
        const ed = (s) => { const m = /\b(HOME|PRO|EDUCATION|ENTERPRISE)\b/.exec(str(s).toUpperCase()); return m ? m[1] : ''; };
        const same = (!ver(ordered) || ver(ordered) === ver(found)) && (!ed(ordered) || ed(ordered) === ed(found));
        const shown = found + (os.displayVersion ? ' ' + str(os.displayVersion, 12) : '');
        const act = str(os.activation, 30);
        let r = same ? 'match' : 'different';
        if (same && /^not/i.test(act)) r = 'activate';
        rows.push(row(label, ordered, shown, r, { sub: act }));
        if (!same) issues.push('Windows: the order is for ' + ordered + ', but this PC has ' + found + '. Install the right edition, or change the build and the quote with the customer.');
        if (r === 'activate') later.push('Windows: it is not activated yet. Activate it before hand-over.');
      }
    }
    // Windows can't read the power supply, case or cooler.
    const eye = EYE_SLOTS.map(([s]) => title(s)).filter(Boolean);
    if (eye.length) {
      const names = EYE_SLOTS.filter(([s]) => title(s)).map(([, n]) => n);
      const label = names.length > 1 ? names.slice(0, -1).join(', ') + ', ' + names[names.length - 1] : names[0];
      rows.push(row(label.charAt(0).toUpperCase() + label.slice(1), eye.join(' · '), 'Windows can’t read these', 'eye', { eyeOnly: true }));
    }
    const different = rows.filter((r) => r.cls === 'bad').length;
    const toCheck = rows.filter((r) => r.result === 'eye').length;
    return { rows, issues: issues.concat(later), different, toCheck, memory };
  }

  // The step's note, in words the stick may keep ("1 different, 1 to check").
  function stepNote(res) {
    if (!res || !res.rows.length) return { text: '', kind: '', done: false };
    if (!res.different && !res.toCheck) return { text: 'All match', kind: 'ok', done: true };
    const bits = [];
    if (res.different) bits.push(res.different + ' different');
    if (res.toCheck) bits.push(res.toCheck + ' to check');
    return { text: bits.join(', '), kind: res.different ? 'bad' : 'warn', done: false };
  }
  // The memory speed step: "4800 of 6000 MHz".
  function xmpNote(res) {
    const m = res && res.memory;
    if (!m) return null;
    const ok = m.run >= m.kit * 0.97;
    return { text: m.run + ' of ' + m.kit + ' MHz', kind: ok ? 'ok' : 'warn', done: ok };
  }

  const api = { compare, stepNote, xmpNote, modelTokens, sameModel, sizeGB, kitMHz };
  if (typeof window !== 'undefined') window.TMBuildCheck = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
