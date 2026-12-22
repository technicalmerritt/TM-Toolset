'use strict';

// The job record behind the customer report (window.TMJobRecord).
//
// While a guided job runs, this keeps a record of it against the Syncro ticket
// it is for, through window.jobRecord (main checks and stores everything, see
// main/job-record-store.js):
//   - "before" readings, taken when the job starts. Where the app has only just
//     opened, they are the reads it made at launch (TMPrefetch.peekFirst, which
//     a tab taking its warm result cannot consume), so nothing has to be run
//     twice. Otherwise they are read fresh. Each reading is sent as soon as it
//     arrives, and main keeps only the first of each.
//   - what the tools changed: programs removed, privacy settings applied,
//     start-up items switched off or on, drivers installed, repairs run, junk
//     cleared, and the agent, Emsisoft, asset, quote and backup steps. Names
//     only, never a path or a command line.
//   - the step ticks, the technician's name and the customer note.
//   - "after" readings, taken when the job is finished (runAfterChecks).
// The record is bound to the ticket loaded when the job starts (or the first
// one loaded after it) and stays with that ticket even if another ticket is
// looked at later. With no ticket at all it is kept in memory only, until the
// app closes. Before readings are never taken after a restart part-way
// through a job.
//
// Nothing here may throw into a tool: every entry point is guarded.
(function () {
  const H12 = 12 * 3600 * 1000;
  const WAIT_MS = 150000;
  // How long Finish waits for a scan already running in the Issue Scan tab: a
  // little longer than a scan may take (SCAN_TIMEOUT_MS in main/scanner/scan.js).
  const SCAN_WAIT_MS = 220000;
  // The kinds of change, and the readings each one affects.
  const AFFECTS = { debloat: ['bloat'], privacy: ['privacy'], startup: ['startup'], drivers: ['devices'], cleanup: ['freeC'], repairs: [], flags: [], thermal: [] };
  const METRICS = ['privacy', 'bloat', 'startup', 'devices', 'crash', 'drives', 'freeC', 'battery', 'updates', 'av', 'activated', 'ram', 'insights'];
  // Launch reads, and the readings each one gives.
  const LAUNCH = {
    informFast: ['ram', 'insights'],
    privacy: ['privacy'],
    debloat: ['bloat'],
    drives: ['drives', 'freeC'],
    battery: ['battery'],
    crash: ['crash'],
    devices: ['devices'],
  };

  let job = null;         // { id, name, run, startedAt, finished, hasReport }
  let bound = null;       // { ticketId, number }
  let queue = [];         // ops waiting to be written (or for a ticket)
  let sending = false;
  let refused = '';       // main refused the record (another job on the ticket): ops stay in memory
  let local = null;       // the same record kept in memory (used when no ticket is bound)
  let session = [];       // changes made since the app opened with no job running
  const touched = new Set(); // readings changed by an earlier job in this app session
  let lastScanAt = 0;
  let scanSent = false;   // this job has reported its first Issue Scan
  // When this job's work began, and when each reading was first changed by it
  // (adopted changes from before the job count, at the time they were made).
  // A "before" reading that arrives after a change to it is not how the PC
  // came in, and a first scan run after work began is not either.
  let workAt = 0;
  let changedAt = {};
  // Steps whose tick means the PC was changed (the tools above report their own changes).
  // Ticked steps that change the PC, so a first Issue scan after one is not
  // "when it came in". Group C adds the virus job's malware removal, browser
  // reset and Windows repair, the reinstall itself and a part swap.
  const WORK_STEPS = new Set(['updates', 'debloat', 'debloatask', 'privacy', 'startup', 'drivers', 'cleanup', 'fix', 'newdrive', 'newbattery', 'dust', 'paste', 'reseat', 'restore',
    'malware', 'browser', 'winrepair', 'install', 'partrec']);
  let stepsTimer = null;
  let techName = '';
  let techLoaded = null;
  const waiters = [];     // flush() promises

  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v) { const n = Number(v); return typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? (Number.isFinite(n) ? n : null) : null; }
  function ok(res) { return !!(res && res.ok && res.data); }
  function ticketNow() { try { return (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null; } catch { return null; } }
  function activeJob() { try { return (window.TMJobs && window.TMJobs.active && window.TMJobs.active()) || null; } catch { return null; } }
  function running() { const a = activeJob(); return !!(job && !job.finished && a && a.run === job.run); }
  function withTimeout(p, ms) {
    return Promise.race([Promise.resolve(p), new Promise((resolve) => setTimeout(() => resolve(null), ms))]).catch(() => null);
  }
  function toast(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    // Never while PC Builder's Customer view is on screen (it names a ticket).
    try { const p = document.getElementById('panel-pcbuilder'); if (window.tmPresent ? window.tmPresent.on() : (p && !p.hidden && p.getAttribute('data-view') === 'customer')) return; } catch { /* show it */ }
    t.textContent = msg;
    t.className = 'toast toast--show toast--error';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, 6000);
  }

  // ---------- readings from each tool's own result ----------
  function privacyOf(res) {
    const d = ok(res) ? res.data : null;
    if (!d || d.ok === false || !Array.isArray(d.items) || !d.items.length) return undefined;
    // The Privacy tab's own rating (TMPrivacy.rate): only the settings the shop
    // recommends for this job count, so the report and the tab always agree.
    if (window.TMPrivacy && window.TMPrivacy.rate) {
      let jid = job && job.id;
      if (!jid) { try { const a = window.TMJobs && window.TMJobs.active ? window.TMJobs.active() : null; jid = a && a.id; } catch { jid = null; } }
      try {
        const sc = window.TMPrivacy.rate(d.items, { newpc: jid === 'newpc' });
        return sc && sc.total > 0 ? { priv: sc.priv, total: sc.total } : undefined;
      } catch { /* fall back to every applicable setting */ }
    }
    const appl = d.items.filter((i) => i && i.state !== 'na');
    return { priv: appl.filter((i) => i.state === 'private').length, total: appl.length };
  }
  function bloatOf(res) {
    const d = ok(res) ? res.data : null;
    if (!d || d.ok === false || !Array.isArray(d.apps)) return undefined;
    return { flagged: d.apps.filter((a) => a && a.bloat).length, apps: d.apps.length };
  }
  function startupOf(res) {
    const d = ok(res) ? res.data : null;
    if (!d || !Array.isArray(d.items)) return undefined;
    const items = d.items.filter(Boolean);
    return { on: items.filter((i) => i.enabled).length, total: items.length };
  }
  function devicesOf(res) {
    const d = ok(res) ? res.data : null;
    const n = d ? num(d.problemCount) : null;
    return n == null ? undefined : { problems: n };
  }
  function crashOf(res, now) {
    const d = ok(res) ? res.data : null;
    if (!d || d.error) return undefined;
    const t = Number.isFinite(now) ? now : Date.now();
    let recent;
    if (window.TMCrash && window.TMCrash.tally) recent = window.TMCrash.tally(d, t).recent;
    else recent = arr(d.dumps).filter((x) => x && !(Date.parse(x.time) < t - 30 * 86400000)).length;
    const events = arr(d.events).filter((e) => e && e.kind === 'bugcheck' && Date.parse(e.time) >= t - 30 * 86400000).length;
    return { recent, events };
  }
  function mediaOf(d) {
    const bus = String(d.busType || d.interface || '').toLowerCase();
    const m = String(d.mediaType || '').toLowerCase();
    if (/nvme/.test(bus)) return 'nvme';
    if (/ssd|solid/.test(m)) return 'ssd';
    if (/hdd|hard/.test(m)) return 'hdd';
    return '';
  }
  // Drives keep their serial here only long enough to send it: main turns it
  // into a salted hash and never stores the serial itself.
  function drivesOf(res) {
    const d = ok(res) ? res.data : null;
    if (!d || !Array.isArray(d.drives)) return {};
    const out = { drives: [] };
    for (const x of d.drives) {
      if (!x) continue;
      // The shop's own stick and other USB drives are not part of the
      // customer's PC (the drive Windows runs from always is: tmDriveExternal).
      if (x.appStick === true) continue;
      try { if (window.tmDriveExternal && window.tmDriveExternal(x)) continue; } catch { /* keep it */ }
      const vols = arr(x.volumes);
      const c = vols.find((v) => v && /^c:?$/i.test(String(v.drive || '')));
      let health = null;
      try { health = window.tmDriveHealth ? window.tmDriveHealth(x) : null; } catch { health = null; }
      out.drives.push({ serial: x.serial || '', model: x.model || '', sizeGB: num(x.sizeGB), health: health == null ? null : health, temp: num(x.temperatureC), media: mediaOf(x), sys: !!c });
      if (c && num(c.freeGB) != null) {
        const size = num(c.sizeGB);
        out.freeC = { gb: num(c.freeGB), pct: size ? Math.round((num(c.freeGB) / size) * 100) : null };
      }
    }
    return out;
  }
  function batteryOf(res) {
    const d = ok(res) ? res.data : null;
    const TB = window.TMBattery;
    if (!d || !TB || TB.outcome(d) !== 'ok') return undefined;
    const b = TB.primary(d);
    if (!b) return undefined;
    const wear = TB.wearOf(b);
    return { serial: b.serial || '', model: String(b.id || '') + '|' + String(b.designCapacity || ''), health: TB.healthOf(wear), wear, cycles: num(b.cycleCount) };
  }
  function informOf(res) {
    const d = ok(res) ? res.data : null;
    if (!d) return {};
    const out = {};
    const mem = d.memory || {};
    if (num(mem.totalGB) != null) out.ram = { gb: num(mem.totalGB), used: num(mem.usedSlots != null ? mem.usedSlots : arr(mem.modules).length), slots: num(mem.totalSlots) };
    try {
      if (window.TMInform && window.TMInform.computeInsights) out.insights = window.TMInform.computeInsights(d).map((i) => i && i.id).filter(Boolean);
    } catch { /* leave it out */ }
    return out;
  }
  function snapshotOf(res, forBefore) {
    const d = ok(res) ? res.data : null;
    if (!d) return {};
    const out = { updates: { pending: num(d.pending), installedSince: forBefore ? null : num(d.installedSince), reboot: typeof d.reboot === 'boolean' ? d.reboot : null } };
    if (d.av && ['on', 'off'].includes(d.av.state)) out.av = { state: d.av.state, name: d.av.name || '' };
    if (typeof d.activated === 'boolean') out.activated = d.activated;
    return out;
  }
  // Readings from one launch key's result.
  function readingsOf(key, res, forBefore) {
    switch (key) {
      case 'informFast': return informOf(res);
      case 'privacy': { const v = privacyOf(res); return v ? { privacy: v } : {}; }
      case 'debloat': { const v = bloatOf(res); return v ? { bloat: v } : {}; }
      case 'drives': return drivesOf(res);
      case 'battery': { const v = batteryOf(res); return v ? { battery: v } : {}; }
      case 'crash': { const v = crashOf(res); return v ? { crash: v } : {}; }
      case 'devices': { const v = devicesOf(res); return v ? { devices: v } : {}; }
      case 'startup': { const v = startupOf(res); return v ? { startup: v } : {}; }
      case 'snapshot': return snapshotOf(res, forBefore);
      default: return {};
    }
  }
  // A fresh read through the tool's own API (never TMPrefetch.take).
  function fresh(key, since) {
    try {
      switch (key) {
        case 'informFast': return window.inform && window.inform.runFast ? window.inform.runFast() : null;
        case 'privacy': return window.privacy && window.privacy.scan ? window.privacy.scan() : null;
        case 'debloat': return window.debloat && window.debloat.list ? window.debloat.list() : null;
        case 'drives': return window.drives && window.drives.list ? window.drives.list() : null;
        case 'battery': return window.battery && window.battery.list ? window.battery.list() : null;
        case 'crash': return window.crash && window.crash.list ? window.crash.list() : null;
        case 'devices': return window.devices && window.devices.list ? window.devices.list() : null;
        case 'startup': return window.startupItems && window.startupItems.list ? window.startupItems.list() : null;
        case 'snapshot': return window.report && window.report.snapshot ? window.report.snapshot({ since, pending: true }) : null;
        default: return null;
      }
    } catch { return null; }
  }

  // ---------- the record kept in memory (mirrors main's rules closely enough
  // for a report when no ticket was loaded; main is the record otherwise) ----------
  function fnv(s) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
    return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 16);
  }
  const salt = Math.random().toString(36).slice(2);
  function localId(serial, fallback) {
    const s = String(serial || '').trim().toUpperCase();
    if (s.length >= 4 && !/^(.)\1*$/.test(s) && !/^(0+|NONE|UNKNOWN|DEFAULT STRING|TO BE FILLED.*)$/.test(s)) return { idh: fnv(salt + '|' + s), idq: 'serial' };
    return { idh: fnv(salt + '|model|' + String(fallback || '').toUpperCase()), idq: 'model' };
  }
  function localSnap(snap) {
    const s = JSON.parse(JSON.stringify(snap || {}));
    if (Array.isArray(s.drives)) s.drives = s.drives.map((d) => { const id = localId(d.serial, (d.model || '') + '|' + (d.sizeGB == null ? '' : d.sizeGB)); const o = Object.assign({}, d, id); delete o.serial; return o; });
    if (s.battery) { const id = localId(s.battery.serial, s.battery.model); s.battery = Object.assign({}, s.battery, id); delete s.battery.serial; delete s.battery.model; }
    return s;
  }
  function newLocal(op) {
    return {
      v: 1, ticketNumber: null, run: op.run, job: op.job, tech: op.tech || '', startedAt: op.startedAt, finishedAt: 0, updatedAt: Date.now(),
      answers: op.answers || {}, steps: {}, before: null, after: null, scan: { before: null, after: null },
      changes: { debloat: { n: 0, failed: 0, names: [] }, privacy: { items: [], failed: 0, restorePoint: false }, startup: { off: [], on: [] }, drivers: { n: 0, restart: false }, repairs: [], cleanup: { mb: 0 }, flags: { agent: false, emsisoft: false, asset: false, quote: false, backup: false }, thermal: null, adopted: false },
      notes: '', reported: { saved: 0, printed: 0, posted: 0 }, partial: { before: [], after: [], skipped: [] }, samePc: true, memoryOnly: true,
    };
  }
  const lc = (s) => String(s).toLowerCase();
  // The same name rules as main (job-record-store.js cleanName): a name that
  // looks like a path, file or command line is dropped, a Windows account SID
  // is cut out, and the rest is capped. The memory copy is used for the report
  // (and its private Syncro note) when main refused the record, so it must
  // never carry what main would not keep.
  const NAME_BAD = /[\\/:%"<>|@]|https?|\.(exe|bat|cmd|ps1|lnk|dll|msi|vbs|js)\b|\s-{1,2}[a-z]|\s\/[a-z]/i;
  const SID_RE = /[\s_-]*S-1-(?:5-21|12-1)(?:-\d+){1,6}/gi;
  function cleanName(v, max) {
    if (typeof v !== 'string') return '';
    let s = v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s || NAME_BAD.test(s)) return '';
    s = s.replace(SID_RE, ' ').replace(/\s+/g, ' ').replace(/^[\s_.-]+|[\s_-]+$/g, '').trim();
    return s ? s.slice(0, max || 80).trim() : '';
  }
  // The Thermals load test: numbers only, the same rule as main (job-record-store.js cleanThermal).
  function thermalNums(d) {
    const out = {};
    for (const k of ['bi', 'bl', 'bd', 'ai', 'al', 'ad']) if (Number.isInteger(d[k]) && d[k] >= 1 && d[k] <= 149) out[k] = d[k];
    if (!Object.keys(out).length) return null;
    const typed = Array.isArray(d.typed) ? ['bi', 'bl', 'ai', 'al'].filter((k) => d.typed.includes(k) && out[k] != null) : [];
    if (typed.length) out.typed = typed;
    return out;
  }
  function applyLocal(op) {
    try {
      if (op.op === 'start') { if (!local || local.run !== op.run) local = newLocal(op); return; }
      if (!local) return;
      const r = local;
      const c = r.changes;
      r.updatedAt = Date.now();
      switch (op.op) {
        case 'before': {
          if (r.finishedAt) return;
          const s = localSnap(op.snap);
          r.before = r.before || { at: s.at, src: s.src, from: {} };
          for (const k of METRICS) if (s[k] !== undefined && r.before[k] === undefined) { r.before[k] = s[k]; r.before.from[k] = { src: s.src, at: s.at }; }
          return;
        }
        case 'after': r.after = localSnap(op.snap); return;
        case 'scan': if (!r.scan.before) r.scan.before = op.facts; else r.scan.after = op.facts; return;
        case 'steps': if (!r.finishedAt) { r.steps = op.steps || {}; if (op.answers) r.answers = op.answers; } return;
        case 'notes': r.notes = String(op.text || '').slice(0, 2000); return;
        case 'tech': r.tech = op.name || ''; return;
        case 'finish': if (op.steps) r.steps = op.steps; if (op.answers) r.answers = op.answers; if (!r.finishedAt) r.finishedAt = op.finishedAt || Date.now(); return;
        case 'reported': r.reported[op.how] = Date.now(); if (op.step) r.steps.report = { st: 'done', at: Date.now() }; return;
        case 'partial': r.partial[op.phase] = [...new Set((r.partial[op.phase] || []).concat(op.keys || []))]; return;
        case 'adopted': c.adopted = true; return;
        case 'change': {
          if (r.finishedAt) return;
          const d = op.data || {};
          if (op.kind === 'debloat') { c.debloat.n += arr(d.removed).length; c.debloat.failed += Number(d.failed) || 0; for (const raw of arr(d.removed)) { const n = cleanName(raw, 80); if (n && !c.debloat.names.some((x) => lc(x) === lc(n)) && c.debloat.names.length < 60) c.debloat.names.push(n); } }
          else if (op.kind === 'privacy') { for (const it of arr(d.applied)) if (it && /^[a-z0-9]{2,30}$/.test(String(it.id)) && !c.privacy.items.some((x) => x.id === it.id) && c.privacy.items.length < 40) c.privacy.items.push({ id: String(it.id), name: cleanName(it.name, 80) }); c.privacy.failed += Number(d.failed) || 0; if (d.restorePoint) c.privacy.restorePoint = true; }
          else if (op.kind === 'startup') {
            const n = cleanName(d.name, 80); if (!n) return;
            const inOff = c.startup.off.some((x) => lc(x) === lc(n)); const inOn = c.startup.on.some((x) => lc(x) === lc(n));
            if (d.off) { c.startup.on = c.startup.on.filter((x) => lc(x) !== lc(n)); if (!inOn && !inOff) c.startup.off.push(n); }
            else if (inOff) c.startup.off = c.startup.off.filter((x) => lc(x) !== lc(n)); else if (!inOn) c.startup.on.push(n);
          } else if (op.kind === 'drivers') { c.drivers.n += Number(d.n) || 0; if (d.restart) c.drivers.restart = true; }
          else if (op.kind === 'repairs') c.repairs.push(Object.assign({ a: d.action, ok: !!d.ok, x: Number.isInteger(d.exit) ? d.exit : null, at: Date.now() }, ['clean', 'fixed', 'unfixed', 'pending', 'failed'].includes(d.outcome) ? { o: d.outcome } : {}));
          else if (op.kind === 'cleanup') c.cleanup.mb += Number(d.mb) || 0;
          else if (op.kind === 'flags') for (const k of Object.keys(c.flags)) if (d[k] === true) c.flags[k] = true;
          else if (op.kind === 'thermal') c.thermal = thermalNums(d);
          return;
        }
        default:
      }
    } catch { /* the memory copy is best effort */ }
  }

  // ---------- sending ----------
  function push(op) {
    applyLocal(op);
    queue.push(op);
    flush();
  }
  function settleWaiters(result) {
    while (waiters.length) { try { waiters.shift()(result); } catch { /* ignore */ } }
  }
  // Writes what is queued to the bound ticket, 50 changes at a time. Resolves
  // { ok, error? } when the queue is empty (or the write failed).
  function flush() {
    return new Promise((resolve) => {
      waiters.push(resolve);
      if (sending) return;
      (async () => {
        let result = { ok: true };
        sending = true;
        try {
          while (queue.length && bound && !refused && window.jobRecord && window.jobRecord.update) {
            const batch = queue.slice(0, 50);
            const target = bound;
            let res = null;
            try { res = await window.jobRecord.update({ ticketId: target.ticketId, ticketNumber: target.number, ops: batch }); } catch (e) { res = { ok: false, error: (e && e.message) || 'The job record could not be saved.' }; }
            if (res && res.ok) { queue.splice(0, batch.length); continue; }
            const msg = (res && res.error) || 'The job record could not be saved on the USB stick.';
            // A refusal (another job on this ticket, another PC) will not get
            // better by trying again: keep the record in memory from here on.
            if (/already has a job in progress|another PC|no job record yet|not recognised/i.test(msg)) { refused = msg; toast(msg); }
            // A batch main could not understand will never be accepted: drop it
            // so it does not hold up everything after it.
            else if (/not understood|nothing to save|Too many changes/i.test(msg)) { queue.splice(0, batch.length); result = { ok: false, error: msg }; continue; }
            result = { ok: false, error: msg };
            break;
          }
          if (!bound) result = { ok: true, kept: false };
          if (refused) result = { ok: false, error: refused, kept: false };
        } finally { sending = false; }
        settleWaiters(result);
      })();
    });
  }
  function bind(t) {
    if (!job || bound || !t || t.id == null || !/^\d{1,12}$/.test(String(t.id))) return;
    bound = { ticketId: String(t.id), number: /^\d{1,12}$/.test(String(t.number)) ? String(t.number) : '' };
    if (local) local.ticketNumber = bound.number || null;
    flush();
  }

  // ---------- the job's "before" ----------
  function noteChange(metrics, t) {
    if (!workAt || t < workAt) workAt = t;
    for (const m of metrics || []) if (!changedAt[m] || t < changedAt[m]) changedAt[m] = t;
  }
  // arrived: when the reading came back. A reading that came back after this
  // job (or adopted work) had changed it is left out and marked as not taken.
  function sendBefore(readings, src, at, arrived) {
    const snap = { at, src };
    const late = [];
    const when = Number.isFinite(arrived) && arrived > 0 ? arrived : Date.now();
    let n = 0;
    for (const k of Object.keys(readings)) {
      if (readings[k] === undefined) continue;
      if (changedAt[k] && changedAt[k] <= when) { late.push(k); continue; }
      snap[k] = readings[k]; n++;
    }
    if (n) push({ op: 'before', snap });
    if (late.length) push({ op: 'partial', phase: 'before', keys: late });
  }
  function captureBefore(startedAt, launchFresh) {
    const myRun = job && job.run;
    const still = () => job && job.run === myRun;
    for (const key of Object.keys(LAUNCH)) {
      const useLaunch = launchFresh && !LAUNCH[key].some((m) => touched.has(m));
      let pf = null;
      if (useLaunch && window.TMPrefetch && window.TMPrefetch.peekFirst) {
        pf = window.TMPrefetch.peekFirst(key) || (key === 'informFast' ? window.TMPrefetch.peekFirst('inform') : null);
      }
      const src = pf ? 'launch' : 'start';
      const at = pf ? pf.at : Date.now();
      withTimeout(pf ? pf.p : fresh(key), WAIT_MS).then((res) => {
        if (!still()) return;
        // A launch read may have come back long before now (prefetch notes when).
        const arrived = pf && Number(pf.doneAt) > 0 ? Number(pf.doneAt) : Date.now();
        sendBefore(readingsOf(key, res, true), src, at, arrived);
      });
    }
    // Never prefetched, so always read now (the Windows Update search runs in
    // the background and can take a couple of minutes).
    const t0 = Date.now();
    withTimeout(fresh('startup'), WAIT_MS).then((res) => { if (still()) sendBefore(readingsOf('startup', res, true), 'start', t0, Date.now()); });
    withTimeout(fresh('snapshot', startedAt), WAIT_MS + 10000).then((res) => { if (still()) sendBefore(readingsOf('snapshot', res, true), 'start', t0, Date.now()); });
  }

  // ---------- entry points ----------
  async function loadTech() {
    if (!techLoaded) {
      techLoaded = (async () => {
        try { const r = window.report && window.report.branding ? await window.report.branding() : null; if (r && r.ok && r.data && typeof r.data.technician === 'string') techName = r.data.technician; } catch { /* none */ }
      })();
    }
    await withTimeout(techLoaded, 3000);
    return techName;
  }
  function begin(active, fromResume) {
    const startedAt = Number(String(active.run).split(':')[1]) || Date.now();
    job = { id: active.id, name: active.name, run: active.run, startedAt, finished: false, hasReport: false };
    bound = null; queue = []; refused = ''; local = null; lastScanAt = 0;
    scanSent = false; changedAt = {};
    // After a restart part-way through, work has already been done.
    workAt = fromResume ? startedAt : 0;
    clearTimeout(stepsTimer); stepsTimer = null;
    return startedAt;
  }
  function answersNow() {
    try { const f = window.TMJobs && window.TMJobs.forReport && window.TMJobs.forReport(); return (f && f.answers) || {}; } catch { return {}; }
  }
  // A job was started (jobs-ui start()).
  function onStart(active) {
    try {
      if (!active || typeof active.run !== 'string' || !/^[a-z]+:\d{10,14}$/.test(active.run)) return;
      if (job && job.run === active.run && !job.finished) return;
      // Readings an earlier job in this session changed stay in `touched`, so
      // they are read fresh rather than taken from the launch.
      // Another job picked while one was running: jobs-ui has cleared its
      // ticks, so its job record goes too (otherwise the ticket would refuse
      // the new job as "already in progress"). Never a record this job did
      // not write (refused). Sent before the new job's first write, so main
      // handles it first.
      if (job && !job.finished && bound && !refused && window.jobRecord && window.jobRecord.clear) {
        try { Promise.resolve(window.jobRecord.clear({ ticketId: bound.ticketId })).catch(() => {}); } catch { /* ignore */ }
      }
      const startedAt = begin(active, false);
      const launchFresh = window.TMPrefetch && Number.isFinite(window.TMPrefetch.sessionStart) ? (Date.now() - window.TMPrefetch.sessionStart) < H12 : false;
      const pre = session; session = [];
      const startOp = { op: 'start', job: active.id, run: active.run, startedAt, answers: answersNow(), tech: techName };
      push(startOp);
      loadTech().then((name) => { if (name && job && job.run === active.run && name !== startOp.tech) push({ op: 'tech', name }); });
      if (pre.length) {
        if (launchFresh) {
          for (const c of pre) { noteChange(AFFECTS[c.kind], Number(c.at) || Date.now()); push({ op: 'change', kind: c.kind, data: c.data }); }
          push({ op: 'adopted' });
        } else {
          const keys = new Set();
          for (const c of pre) for (const m of AFFECTS[c.kind] || []) keys.add(m);
          if (keys.size) push({ op: 'partial', phase: 'before', keys: [...keys] });
        }
      }
      captureBefore(startedAt, launchFresh);
      bind(ticketNow());
    } catch { /* never break the job */ }
  }
  // The app was restarted with a job running (jobs-ui load()). No "before" is
  // taken now: what the PC is like after a restart part-way through is not how
  // it came in.
  async function onResume(active) {
    try {
      if (!active || typeof active.run !== 'string' || !/^[a-z]+:\d{10,14}$/.test(active.run)) return;
      if (job && job.run === active.run) return;
      begin(active, true);
      let found = null;
      try { const r = window.jobRecord && window.jobRecord.findRun ? await window.jobRecord.findRun({ run: active.run }) : null; found = r && r.ok ? r.data : null; } catch { found = null; }
      if (!job || job.run !== active.run) return;
      if (found && found.ticketId) {
        bound = { ticketId: String(found.ticketId), number: found.ticketNumber ? String(found.ticketNumber) : '' };
        local = newLocal({ run: active.run, job: active.id, startedAt: job.startedAt, answers: {}, tech: techName });
        local.memoryOnly = false;
        flush();
        return;
      }
      // Not recorded before the restart (no ticket was loaded): start the
      // record now, with no "before" readings.
      push({ op: 'start', job: active.id, run: active.run, startedAt: job.startedAt, answers: answersNow(), tech: await loadTech() });
      push({ op: 'partial', phase: 'before', keys: METRICS.slice() });
      bind(ticketNow());
    } catch { /* never break the job */ }
  }
  // Something a tool changed. kind: debloat | privacy | startup | drivers |
  // repairs | cleanup | flags. Never send a path or a command line.
  function change(kind, data) {
    try {
      if (!Object.prototype.hasOwnProperty.call(AFFECTS, kind) || !data || typeof data !== 'object') return;
      const clean = JSON.parse(JSON.stringify(data));
      if (running()) {
        for (const m of AFFECTS[kind]) touched.add(m);
        noteChange(AFFECTS[kind], Date.now());
        push({ op: 'change', kind, data: clean });
      } else {
        session.push({ kind, data: clean, at: Date.now() });
        if (session.length > 200) session.shift();
      }
    } catch { /* never break a tool */ }
  }
  // A tool reported back to the job (jobs-ui signal()).
  function onSignal(key, keep) {
    try {
      const k = keep || {};
      if (key === 'scan') {
        if (!running() || !(window.report && window.report.scanFacts)) return;
        Promise.resolve(window.report.scanFacts()).then((r) => {
          const f = r && r.ok ? r.data : null;
          // The scan tab and its cards both report the same scan: keep it once.
          if (!f || !running() || f.at === lastScanAt) return;
          lastScanAt = f.at;
          // The job's first scan becomes its "before": say so when work had
          // already started (a change, or a ticked step that changes the PC).
          if (!scanSent && workBefore(Number(f.at) || Date.now())) f.late = true;
          scanSent = true;
          push({ op: 'scan', facts: f });
        }).catch(() => {});
        return;
      }
      if (key === 'cleanup') {
        const m = /^(\d+(?:\.\d+)?) (GB|MB) freed$/i.exec(String(k.text || ''));
        if (m) change('cleanup', { mb: Math.round(Number(m[1]) * (/gb/i.test(m[2]) ? 1024 : 1)) });
        return;
      }
      if (key === 'agent' && k.done !== false && k.text === 'Installed') change('flags', { agent: true });
      else if (key === 'emsisoft' && k.text === 'Install links ready') change('flags', { emsisoft: true });
      else if (key === 'asset' && k.done !== false) change('flags', { asset: true });
      else if (key === 'quote' && k.done !== false) change('flags', { quote: true });
      else if (key === 'backup' && k.done !== false) change('flags', { backup: true });
    } catch { /* never break a tool */ }
  }
  function workBefore(t) {
    if (workAt && workAt <= t) return true;
    try {
      const s = stepsSnapshot();
      if (s) for (const id of Object.keys(s.steps)) { const x = s.steps[id]; if (WORK_STEPS.has(id) && x.st === 'done' && (!x.at || x.at <= t)) return true; }
    } catch { /* treat as before the work */ }
    return false;
  }
  function stepsSnapshot() {
    try {
      const f = window.TMJobs && window.TMJobs.forReport ? window.TMJobs.forReport() : null;
      if (!f || !job || f.run !== job.run) return null;
      const steps = {};
      let hasReport = false;
      for (const g of f.groups || []) for (const s of g.steps || []) {
        if (s.id === 'report') hasReport = true;
        if (s.live) continue;
        if (s.st || s.note) steps[s.id] = { st: s.st || '', at: s.at || 0, note: s.note || '', kind: s.kind || '' };
      }
      job.hasReport = hasReport;
      return { steps, answers: f.answers || {} };
    } catch { return null; }
  }
  // The job's ticks were saved (jobs-ui saveNow()).
  function onSave() {
    try {
      if (!running()) return;
      clearTimeout(stepsTimer);
      stepsTimer = setTimeout(() => {
        stepsTimer = null;
        if (!running()) return;
        const s = stepsSnapshot();
        if (s) push({ op: 'steps', steps: s.steps, answers: s.answers });
      }, 1000);
    } catch { /* ignore */ }
  }
  // Finish: the final ticks and the finish time. Resolves { ok, kept, ticket,
  // error? }. kept: false when no ticket was loaded (memory only).
  async function finalise(forReport) {
    try {
      if (!job) return { ok: true, kept: false };
      clearTimeout(stepsTimer); stepsTimer = null;
      const s = stepsSnapshot();
      let steps = s ? s.steps : null;
      let answers = s ? s.answers : null;
      if (!steps && forReport && Array.isArray(forReport.groups)) {
        steps = {};
        for (const g of forReport.groups) for (const st of g.steps || []) { if (st.id === 'report') job.hasReport = true; if (!st.live && (st.st || st.note)) steps[st.id] = { st: st.st || '', at: st.at || 0, note: st.note || '', kind: st.kind || '' }; }
        answers = forReport.answers || {};
      }
      push({ op: 'finish', finishedAt: Date.now(), steps: steps || {}, answers: answers || {} });
      job.finished = true;
      const r = await flush();
      const ticket = bound ? { id: bound.ticketId, number: bound.number } : null;
      if (!bound) return { ok: true, kept: false, ticket: null };
      // Another job already holds this ticket's record (or another PC made it):
      // the record stays in memory for the report, and Finish can go ahead.
      if (refused) return { ok: false, refused: true, kept: false, ticket, error: refused };
      return r && r.ok ? { ok: true, kept: true, ticket } : { ok: false, kept: false, ticket, error: (r && r.error) || 'The job record could not be saved on the USB stick.' };
    } catch (e) {
      return { ok: false, kept: false, error: (e && e.message) || 'The job record could not be saved.' };
    }
  }
  // The report was saved, printed or posted.
  function reported(how) {
    try {
      if (!job || !['saved', 'printed', 'posted'].includes(how)) return;
      push({ op: 'reported', how, step: !!(job.finished && job.hasReport) });
    } catch { /* ignore */ }
  }
  function setNotes(text) {
    try { if (job) push({ op: 'notes', text: String(text == null ? '' : text).slice(0, 2000) }); } catch { /* ignore */ }
  }
  // The technician's name: remembered on this stick and stamped on the job.
  async function setTechnician(name) {
    const n = String(name == null ? '' : name);
    let res = null;
    try { res = window.report && window.report.setTechnician ? await window.report.setTechnician({ name: n }) : null; } catch (e) { res = { ok: false, error: (e && e.message) || 'The name could not be saved.' }; }
    if (res && res.ok) {
      techName = (res.data && res.data.name) || '';
      techLoaded = Promise.resolve();
      if (job) push({ op: 'tech', name: techName });
    }
    return res || { ok: false, error: 'The name could not be saved. Restart TM Toolset and try again.' };
  }
  // The record for a ticket, for the report: this job's own record (from main,
  // or from memory when no ticket was loaded), else whatever the stick holds
  // for that ticket. null when there is none, or it was made on another PC.
  async function forTicket(ticket) {
    try {
      const t = ticket || null;
      if (!t && job && !bound && local) return JSON.parse(JSON.stringify(local));
      if (!t || t.id == null) return null;
      if (bound && String(t.id) === bound.ticketId && (queue.length || sending)) await flush();
      if (bound && String(t.id) === bound.ticketId && refused && local) return JSON.parse(JSON.stringify(Object.assign({}, local, { memoryOnly: true })));
      const r = window.jobRecord && window.jobRecord.get ? await window.jobRecord.get({ ticketId: String(t.id) }) : null;
      const rec = r && r.ok ? r.data : null;
      if (rec && rec.samePc) return rec;
      // This job was finished with no ticket loaded, so its record is only in
      // memory. The ticket loaded afterwards (to send the report) has no
      // record of its own: the report is still this job's, not an empty one.
      if (!rec && job && job.finished && !bound && local) return JSON.parse(JSON.stringify(local));
      return null;
    } catch { return null; }
  }

  // ---------- the checks after Finish ----------
  // onStep({ id, label, state: 'wait'|'now'|'done'|'failed'|'skipped', secs }).
  // Resolves { snap, scanFacts, failed: [ids], skipped: [ids], raw } and
  // writes the after readings to the record. raw holds each tool's own result
  // (by launch key), so the report can be built from these reads instead of
  // running them all a second time.
  let skipScanFlag = false;
  let scanRunning = false;
  function skipScan() {
    skipScanFlag = true;
    if (scanRunning && window.scanner && window.scanner.cancel) { try { window.scanner.cancel(); } catch { /* ignore */ } }
  }
  function afterSteps(withScan) {
    const list = [
      { id: 'privacy', label: 'Privacy settings', keys: ['privacy'], metrics: ['privacy'] },
      { id: 'programs', label: 'Installed programs', keys: ['debloat'], metrics: ['bloat'] },
      { id: 'drives', label: 'Drives and battery', keys: ['drives', 'battery'], metrics: ['drives', 'freeC', 'battery'] },
      { id: 'startup', label: 'Start-up programs and Windows updates', keys: ['startup', 'snapshot'], metrics: ['startup', 'updates', 'av', 'activated'] },
      { id: 'devices', label: 'Devices and drivers', keys: ['devices', 'crash', 'informFast'], metrics: ['devices', 'crash', 'ram', 'insights'] },
    ];
    if (withScan) list.push({ id: 'scan', label: 'Issue Scan', keys: [], metrics: [], scan: true });
    return list;
  }
  async function runAfterChecks(onStep, opts) {
    const say = (o) => { try { if (typeof onStep === 'function') onStep(o); } catch { /* ignore */ } };
    const o = opts || {};
    skipScanFlag = false;
    const rec = o.record || (local ? local : null);
    const startedAt = (job && job.startedAt) || (rec && rec.startedAt) || 0;
    const withScan = o.scan != null ? !!o.scan : !!(rec && rec.scan && rec.scan.before);
    const beforePending = rec && rec.before && rec.before.updates ? rec.before.updates.pending != null : true;
    const snap = { at: Date.now(), src: 'finish' };
    const failed = [], skipped = [];
    const raw = {};
    let scanFacts = null;
    const steps = afterSteps(withScan);
    for (const s of steps) say({ id: s.id, label: s.label, state: 'wait', secs: 0 });
    for (const s of steps) {
      const t0 = Date.now();
      say({ id: s.id, label: s.label, state: 'now', secs: 0 });
      if (s.scan) {
        if (skipScanFlag) { skipped.push('scan'); say({ id: s.id, label: s.label, state: 'skipped', secs: 0 }); continue; }
        let r = null;
        // The Issue Scan tab is already scanning: main runs one scan at a
        // time, so wait for that one and use its result instead.
        const busy = () => { try { return !!(window.TMActivity && window.TMActivity.has && window.TMActivity.has('scan')); } catch { return false; } };
        if (busy()) {
          const until = Date.now() + SCAN_WAIT_MS;
          while (busy() && !skipScanFlag && Date.now() < until) await new Promise((res) => setTimeout(res, 500));
          if (!busy() && !skipScanFlag) r = { ok: true, waited: true };
        }
        if (!r && !skipScanFlag && !busy()) {
          scanRunning = true;
          try { r = window.scanner && window.scanner.run ? await window.scanner.run() : null; } catch { r = null; }
          scanRunning = false;
        }
        if (skipScanFlag || (r && r.cancelled)) { skipped.push('scan'); say({ id: s.id, label: s.label, state: 'skipped', secs: Math.round((Date.now() - t0) / 1000) }); continue; }
        let f = null;
        if (r && r.ok) { try { const x = await window.report.scanFacts(); f = x && x.ok ? x.data : null; } catch { f = null; } }
        if (f) { scanFacts = f; lastScanAt = f.at; say({ id: s.id, label: s.label, state: 'done', secs: Math.round((Date.now() - t0) / 1000) }); }
        else { failed.push('scan'); say({ id: s.id, label: s.label, state: 'failed', secs: Math.round((Date.now() - t0) / 1000) }); }
        continue;
      }
      const results = await Promise.all(s.keys.map((k) => withTimeout(k === 'snapshot'
        ? (window.report && window.report.snapshot ? window.report.snapshot({ since: startedAt, pending: beforePending }) : null)
        : fresh(k), WAIT_MS).then((res) => ({ k, res }))));
      let got = 0;
      for (const { k, res } of results) {
        if (res && res.ok) raw[k] = res;
        const r = readingsOf(k, res, false);
        for (const m of Object.keys(r)) if (r[m] !== undefined) { snap[m] = r[m]; got++; }
      }
      const missing = s.metrics.filter((m) => snap[m] === undefined && !(m === 'battery' || m === 'freeC' || m === 'av' || m === 'activated' || m === 'insights' || m === 'ram'));
      const state = !got || missing.length ? 'failed' : 'done';
      if (state === 'failed') failed.push(s.id);
      say({ id: s.id, label: s.label, state, secs: Math.round((Date.now() - t0) / 1000) });
    }
    if (job) {
      push({ op: 'after', snap });
      if (scanFacts) push({ op: 'scan', facts: scanFacts });
      const keys = [];
      for (const id of failed) { const st = steps.find((x) => x.id === id); if (st) keys.push(...(st.scan ? ['scan'] : st.metrics)); }
      if (keys.length) push({ op: 'partial', phase: 'after', keys });
      if (skipped.length) push({ op: 'partial', phase: 'skipped', keys: skipped });
      await flush();
    }
    return { snap, scanFacts, failed, skipped, raw };
  }

  function current() {
    return job ? { id: job.id, name: job.name, run: job.run, startedAt: job.startedAt, finished: job.finished, ticket: bound ? { id: bound.ticketId, number: bound.number } : null, memoryOnly: !bound || !!refused } : null;
  }

  window.TMJobRecord = Object.freeze({
    onStart, onResume, onSignal, onSave, change, finalise, reported, setNotes, setTechnician, forTicket, runAfterChecks, skipScan, current,
    // Pure helpers, shared with the report and the tests.
    readingsOf, afterSteps,
  });

  window.addEventListener('DOMContentLoaded', () => {
    try {
      if (window.activeTicket && window.activeTicket.onChange) window.activeTicket.onChange((t) => { if (t && job && !bound && !job.finished) bind(t); });
    } catch { /* ignore */ }
    loadTech();
  });
})();
