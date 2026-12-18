'use strict';
// Menu sticks (Boot drive tab, "TM Rescue" heading): the IPC handlers.
//
//   menustick:status  the sticks (with why each can or can't be used), the
//                     Windows ISOs, the TM Rescue builds and the copy options
//   menustick:plan    the two parts' sizes for what is chosen (sums only)
//   menustick:make    erase one stick and make it (typed phrase, checked here)
//   menustick:cancel  stop at the end of the current file
//   menustick:eject   eject the stick that was just made
//
// Guards (on top of the Boot drive tab's own stick rules in bootdrive/stick.js):
//   - the renderer never names a disk, a drive letter or a path: it sends a stick
//     key, the "seen" value it was shown, ISO file names and ticks; main finds
//     everything again itself and refuses when anything has changed;
//   - "ERASE <letter>" must be typed, and main asks once more in its own window;
//   - a TMBOOT stick (or any stick) whose TM-Jobs holds job folders that haven't
//     been uploaded is never offered;
//   - the TM Rescue ISO is hashed and compared with the builder's record
//     (builds.checkIso) before anything is erased; a mismatch or a record with no
//     checksum is refused. menustick.ps1 fill hashes it again once it has mounted it
//     (Windows keeps a mounted ISO from being changed) and copies nothing from it
//     unless it still matches;
//   - menustick.ps1 checks the disk is still the same one before it erases
//     anything, and every bcdedit command names a store on the stick (checkPlan);
//   - nothing is written through a link on the stick (bootStick.plainOrMissing);
//   - TM-Tools\Keys is never copied; logs hold codes and counts, never a path.

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const M = require('./menustick');
const builds = require('./builds');
const slots = require('./slots');

const SCRIPT = path.join(__dirname, 'menustick.ps1');
const gbText = (n) => (Math.round((Number(n) / 1073741824) * 10) / 10) + ' GB';
const fail = (err) => ({ ok: false, error: String((err && err.message) || err || 'Something went wrong.').slice(0, 500) });

function register(ipcMain, deps) {
  const d = deps;
  let current = null;       // the running make job
  let lastMade = null;      // { id, number, size, letters, labels } of the stick just made
  let facts = null;         // sizes from the last status, for menustick:plan (no paths)
  const send = (payload) => { const w = d.getWindow && d.getWindow(); if (w && !w.isDestroyed()) w.webContents.send('menustick:progress', payload); };

  // ---------- Reading what is there ----------

  // The stick TM-Tools is copied from: the stick TM Toolset runs from, else one
  // labelled TMBOOT, else a TM (Ventoy) boot stick, else a menu stick's data part.
  async function toolsSource(sticks, appDisk) {
    const found = [];
    for (const s of sticks) {
      for (const v of s.disk.volumes || []) {
        const dir = await slots.toolsDirOf(v.letter + ':\\');
        if (!dir) continue;
        const rank = appDisk != null && s.disk.number === appDisk ? 0 : /^TMBOOT$/i.test(v.label || '') ? 1 : s.disk.ventoy ? 2 : /^TMDATA-(23|11)$/i.test(v.label || '') ? 3 : 9;
        if (rank < 9) found.push({ s, v, dir, rank });
      }
    }
    found.sort((a, b) => a.rank - b.rank || a.s.disk.number - b.s.disk.number);
    return found[0] || null;
  }

  // pending: job folders not uploaded (-1: can't tell); tm: a lettered part holds
  // TM-Tools or TM-Jobs (so a part with no letter may hold job results too).
  async function stickFacts(s) {
    let pending = 0; let acts = []; let tm = false;
    for (const v of s.disk.volumes || []) {
      const root = v.letter + ':\\';
      const n = await M.pendingJobs(root).catch(() => -1);
      if (n < 0) pending = -1; else if (pending >= 0) pending += n;
      const tools = await slots.toolsDirOf(root);
      if (tools) tm = true;
      if (tools && !acts.length) acts = await M.activationsIn(tools).catch(() => []);
      if (!tm) tm = await fsp.lstat(path.join(root, 'TM-Jobs')).then(() => true, (e) => !(e && e.code === 'ENOENT'));
    }
    return { pending, activations: acts, tm };
  }

  async function windowsIsos(ctx) {
    if (ctx.dirError) return [];
    const out = [];
    for (const e of await d.bootdrive.listEntries(ctx.dir)) {
      const info = e.info && Number(e.info.build) > 0 ? e.info : null;
      if (!info) { out.push({ file: e.file, title: e.file, sizeBytes: e.size, ok: false, why: 'Not checked yet. Press Check on it in the installer list first.' }); continue; }
      const rel = d.bootdrive.releaseFor(Number(info.build), null);
      const title = 'Windows ' + rel.os + (rel.version ? ' ' + rel.version : '') + ' (' + Number(info.build) + '.' + (Number(info.ubr) || 0) + ')';
      const arch = String(info.arch || 'x64');
      const why = rel.os !== 11 ? 'Menu sticks install Windows 11 only.' : arch !== 'x64' ? 'Only 64-bit (x64) Windows 11 ISOs can go on a menu stick.' : '';
      out.push({ file: e.file, title, sizeBytes: e.size, imageFile: String(info.imageFile || ''), ok: !why, why });
    }
    return out;
  }

  function rescueTitle(b) {
    const ym = b.built ? b.built.slice(0, 7) : '';
    return (/^TM Rescue/i.test(b.name) ? b.name : 'TM Rescue' + (ym ? ' ' + ym : '')) + (b.variant ? ' (' + b.variant + ')' : '');
  }
  async function rescueIsos(ctx) {
    if (ctx.dirError) return [];
    const manifest = await d.bootdrive.readManifest(ctx.dir).catch(() => ({}));
    return (await builds.listForSticks(ctx.dir, manifest)).map((b) => ({
      file: b.file, title: rescueTitle(b), variant: b.variant, sizeBytes: b.sizeBytes, tested: b.tested, ok: b.usable, why: b.why,
    }));
  }

  async function status() {
    const { ctx, sticks, appDisk } = await d.bootSticks();
    const src = await toolsSource(sticks, appDisk);
    const list = [];
    for (const s of sticks) {
      const x = await stickFacts(s);
      const el = M.eligibility(s.info, s.disk, x);
      list.push({
        key: s.info.key, seen: s.info.seen, model: s.info.model, letters: s.info.letters, number: s.info.number, sizeBytes: s.info.sizeBytes,
        known: s.info.known, items: s.info.items, usedBytes: s.info.usedBytes, label: s.info.label,
        offered: el.offered, why: el.why, tag: el.tag, phrase: el.phrase, warn: el.warn, toolsSource: !!(src && src.s.info.key === s.info.key),
      });
    }
    let tools = { found: false };
    if (src) {
      const all = await d.bootStick.treeSize(src.dir, (rel) => M.toolsSkip(rel, { drivers: false }));
      const storage = await d.bootStick.treeSize(path.join(src.dir, 'Drivers', 'Storage'));
      tools = { found: true, key: src.s.info.key, name: d.cleanShown(src.v.label || src.s.info.model) + ' (' + src.v.letter + ':)', bytes: all.bytes, storageBytes: storage.bytes, activations: await M.activationsIn(src.dir).catch(() => []) };
    }
    const drv = await d.bootDriversStick.libraryOf(d.bootDrvDeps, ctx).catch(() => ({ state: 'none', index: null }));
    const brand = M.cleanBrand(await d.brandName().catch(() => ''));
    const app = await d.bootAppInfo();
    const windows = await windowsIsos(ctx);
    const rescue = await rescueIsos(ctx);
    const drvBytes = drv.state === 'ready' && drv.index ? drv.index.files.bytes : 0;
    facts = {
      sticks: new Map(list.map((s) => [s.key, s.sizeBytes])), windows: new Map(windows.map((w) => [w.file, w.sizeBytes])),
      rescue: new Map(rescue.map((r) => [r.file, r.sizeBytes])), app: app.available ? app.bytes : 0,
      tools: tools.found ? tools.bytes : 0, storage: tools.found ? tools.storageBytes : 0, drivers: drvBytes,
    };
    return {
      elevated: d.isElevated(), busy: !!current || !!(d.isBusy && d.isBusy()), minBytes: M.MIN_BYTES, p1Default: M.P1_DEFAULT,
      sticks: list, windows, rescue, libraryError: !!ctx.dirError,
      app, tools, keys: { pc: await d.hasConfig() },
      drivers: { state: drv.state, bytes: drvBytes },
      menu: { '2023': M.menuPreview(brand, '2023'), '2011': M.menuPreview(brand, '2011') },
      labels: { '2023': M.labels('2023'), '2011': M.labels('2011') },
    };
  }

  ipcMain.handle('menustick:status', async () => {
    if (d.isWinPE) return { ok: false, error: 'Menu sticks are made on a Windows PC, not inside TM Rescue.' };
    try { return { ok: true, data: await status() }; } catch (e) { return fail(e); }
  });

  // The two parts' sizes for what is chosen, from the last status (the same sums
  // menustick:make does again from fresh readings).
  function planFor(a) {
    if (!facts) return { ok: false, why: 'Press Look again.' };
    const size = facts.sticks.get(String(a.key || ''));
    const win = facts.windows.get(String(a.windows || ''));
    const res = facts.rescue.get(String(a.rescue || ''));
    if (size == null) return { ok: false, why: 'Choose a stick.' };
    if (win == null || res == null) return { ok: false, why: 'Choose a Windows ISO and a TM Rescue ISO.' };
    const p2 = (a.app === true ? facts.app : 0) + (a.tools === true ? facts.tools - (a.drivers === true ? facts.storage : 0) : 0) + (a.drivers === true ? facts.drivers : 0);
    const plan = M.partitionPlan({ sizeBytes: size, p1Need: win + res, p2Need: p2 });
    return Object.assign(plan, { copyBytes: win + res + p2 });
  }
  ipcMain.handle('menustick:plan', async (_evt, args) => {
    try { return { ok: true, data: planFor(args && typeof args === 'object' ? args : {}) }; } catch (e) { return fail(e); }
  });

  // ---------- Making ----------

  // The step list before anything has started: every step still to do.
  const waitSteps = () => M.STEPS.map((s) => ({ id: s.id, label: s.label, state: 'wait', secs: null }));
  const CHECK_AGAIN = 'Checking the TM Rescue ISO again before copying it';

  function progress(weights) {
    const st = { step: null, frac: 0, done: [], secs: {}, at: {}, start: Date.now(), text: '', noCancel: false };
    const label = (id) => (M.STEPS.find((s) => s.id === id) || {}).label || '';
    const emit = () => {
      const pct = M.overallPct(weights, st.step, st.frac);
      const el = (Date.now() - st.start) / 1000;
      const left = pct >= 3 && el > 20 ? Math.round((el * (100 - pct)) / pct / 60) : null;
      send({
        phase: 'make', pct, noCancel: st.noCancel,
        text: st.text + (left != null ? ' · ' + (left <= 1 ? 'about a minute left' : 'about ' + left + ' minutes left') : ''),
        steps: M.STEPS.map((s) => ({ id: s.id, label: s.label, state: st.done.includes(s.id) ? 'done' : s.id === st.step ? 'now' : 'wait', secs: st.secs[s.id] == null ? null : st.secs[s.id] })),
      });
    };
    const textFor = (id, done, total) => {
      const of = total > 0 ? ': ' + gbText(done) + ' of ' + gbText(total) : '';
      switch (id) {
        case 'erase': return 'Erasing the stick and making its two parts';
        case 'boot': return 'Copying the boot menu';
        case 'rescue': return 'Copying TM Rescue' + of;
        case 'windows': return 'Splitting and copying the Windows installer' + of;
        case 'data': return 'Copying TM-Toolset and TM-Tools' + of;
        default: return 'Checking every file' + (total > 0 ? ': ' + done + ' of ' + total : '');
      }
    };
    return {
      start(id, noCancel) {
        if (st.step && st.step !== id && !st.done.includes(st.step)) this.end(st.step);
        st.step = id; st.frac = 0; st.at[id] = Date.now(); st.noCancel = !!noCancel; st.text = textFor(id, 0, 0); emit();
      },
      run(id, done, total) { if (st.step !== id) this.start(id); st.frac = total > 0 ? done / total : 0; st.text = textFor(id, done, total); emit(); },
      end(id) { if (!st.done.includes(id)) { st.done.push(id); st.secs[id] = Math.max(1, Math.round((Date.now() - (st.at[id] || Date.now())) / 1000)); } if (st.step === id) st.frac = 1; emit(); },
      // Text only, the step list as it is (the fill script's second ISO check).
      note(text) { st.text = String(text || ''); emit(); },
      line(text) { const p = M.parseStep(text); if (!p) return; if (p.state === 'start') this.start(p.step, p.step === 'erase'); else if (p.state === 'run') this.run(p.step, p.done, p.total); else this.end(p.step); },
      minutes() { return Math.max(1, Math.round((Date.now() - st.start) / 60000)); },
    };
  }

  // The stick again, once Windows has caught up: the disk with this device path,
  // holding both letters the script gave it, with the labels it was given.
  async function waitParts(id, letters, labels) {
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, i ? 2500 : 1000));
      try {
        const { sticks } = await d.bootSticks();
        const s = sticks.find((x) => x.disk.id === id);
        if (!s) continue;
        const v1 = s.disk.volumes.find((v) => v.letter === letters.p1);
        const v2 = s.disk.volumes.find((v) => v.letter === letters.p2);
        if (v1 && v2 && v1.label === labels.p1 && v2.label === labels.p2) return s;
      } catch { /* try again */ }
    }
    return null;
  }

  // onMounted(role): the script mounted that ISO itself ("ms|mounted|win" or
  // "ms|mounted|rescue" on stderr), so main may dismount it if the script dies.
  // "ms|isocheck|<done>|<total>": the fill script hashing the mounted TM Rescue ISO.
  async function runScript(mode, job, j, prog, timeoutMs, onMounted) {
    return d.runPowerShellScript({
      scriptPath: SCRIPT, scriptArgs: ['-Mode', mode], env: { TM_MS_JOB: JSON.stringify(j) }, timeoutMs,
      onProgress: (line) => {
        const t = String(line || '').trim();
        const m = /^ms\|mounted\|(win|rescue)$/.exec(t);
        if (m) { if (onMounted) onMounted(m[1]); return; }
        const c = /^ms\|isocheck\|(\d{1,15})\|(\d{1,15})$/.exec(t);
        if (c) { if (prog) prog.note(CHECK_AGAIN + ': ' + gbText(Number(c[1])) + ' of ' + gbText(Number(c[2]))); return; }
        if (prog) prog.line(line);
      },
      onChild: (c) => { job.child = c; },
    });
  }

  ipcMain.handle('menustick:make', async (_evt, args) => {
    if (d.isWinPE) return { ok: false, error: 'Menu sticks are made on a Windows PC, not inside TM Rescue.' };
    { const br = d.bootRepairRefusal && d.bootRepairRefusal(); if (br) return br; }
    if (!d.isElevated()) return { ok: false, error: 'Making a menu stick needs TM Toolset to be running as administrator. Close it and start it again as administrator.' };
    const a = args && typeof args === 'object' ? args : {};
    const variant = M.VARIANTS.includes(String(a.variant)) ? String(a.variant) : '';
    if (!variant) return { ok: false, error: 'Choose the 2023 or the 2011 certificate.' };
    const job = d.claimJob();
    if (!job) return { ok: false, error: 'Something else is still running on the Boot drive tab. Wait for it to finish, then try again.' };
    current = job;
    let cancelFile = null; let isos = {}; let filled = false; let touched = false;
    const mountedByFill = new Set();   // ISOs the fill script mounted itself (never one already open)
    const stop = () => { if (job.cancelled) throw Object.assign(new Error('Cancelled.'), { code: 'ECANCELLED' }); };
    try {
      const wantApp = a.app === true; const wantTools = a.tools === true; const wantKeys = a.keys === true; const wantDrivers = a.drivers === true;
      const first = await d.bootSticks();
      const ctx = first.ctx;
      if (ctx.dirError) throw new Error('The installer library can\'t be reached, so the ISOs can\'t be read. Check the folder under "Where the installers are kept", then try again.');
      const target = first.sticks.find((s) => s.info.key === String(a.key || ''));
      if (!target) throw new Error('That stick is no longer plugged in. Press Look again and choose it again.');
      const el = M.eligibility(target.info, target.disk, await stickFacts(target));
      if (!el.offered) throw new Error(el.why);
      if (String(a.seen || '') !== target.info.seen) throw new Error('The stick has changed since it was listed, so nothing was erased. Press Look again, check it, and choose it again.');
      if (!M.typedOk(a.confirm, el.phrase)) throw new Error('Type ' + el.phrase + ' exactly to confirm erasing the stick.');

      // The two ISOs, found again from their names.
      const win = (await windowsIsos(ctx)).find((w) => w.file === String(a.windows || ''));
      if (!win || !win.ok) throw new Error(win ? win.why : 'That Windows ISO is no longer in the library. Press Look again.');
      const winPath = await d.bootFile(ctx, win.file);
      const res = await builds.resolve(ctx.dir, await d.bootdrive.readManifest(ctx.dir).catch(() => ({})), String(a.rescue || ''), variant);
      if (!res) {
        const seen = (await rescueIsos(ctx)).find((r) => r.file === String(a.rescue || ''));
        if (seen && !seen.ok && seen.why) throw new Error("That TM Rescue ISO can't be used. " + seen.why);
        throw new Error('That TM Rescue ISO is no longer in the library, or is not a ' + variant + ' build. Press Look again and choose one.');
      }
      isos = { win: winPath, rescue: res.path };

      // Partition 2.
      const appInfo = wantApp ? await d.bootAppInfo() : null;
      if (wantApp && !appInfo.available) throw new Error('TM Toolset cannot be copied to the stick. ' + appInfo.why);
      let src = null;
      if (wantTools) {
        src = await toolsSource(first.sticks, first.appDisk);
        if (!src) throw new Error("No stick with a TM-Tools folder is plugged in, so your tools can't be copied. Plug in your TMBOOT stick, or untick Your tools.");
        if (src.s.disk.id === target.disk.id) throw new Error('Your tools would be copied from the stick that is being erased. Choose another stick, or untick Your tools.');
      }
      const drv = wantDrivers ? await d.bootDriversStick.libraryOf(d.bootDrvDeps, ctx) : null;
      if (wantDrivers && drv.state !== 'ready') throw new Error("The storage drivers haven't been fetched yet, or need fetching again. Press Get the storage drivers on the Boot drive page, or untick Storage drivers.");
      const toolsBytes = src ? (await d.bootStick.treeSize(src.dir, (rel) => M.toolsSkip(rel, { drivers: wantDrivers }))).bytes : 0;
      const p2Bytes = (appInfo ? appInfo.bytes : 0) + toolsBytes + (drv ? drv.index.files.bytes : 0);
      const plan = M.partitionPlan({ sizeBytes: target.disk.sizeBytes, p1Need: win.sizeBytes + res.build.sizeBytes, p2Need: p2Bytes });
      if (!plan.ok) throw new Error(plan.why);

      // The TM Rescue ISO must still be the one the builder recorded (its SHA-256),
      // checked before anything is erased. Cancel stops it; nothing is changed. The
      // step list shows nothing started yet (nothing has been erased). The fill script
      // hashes it once more after mounting it (rescueSha256), before copying from it.
      {
        const total = res.build.sizeBytes;
        send({ phase: 'make', pct: 0, noCancel: false, text: 'Checking the TM Rescue ISO is the one that was built', steps: waitSteps() });
        const chk = await builds.checkIso(res.path, { file: res.build.file, size: total, sha256: res.build.sha256 }, job,
          (done, all) => send({ phase: 'make', pct: 0, noCancel: false, text: 'Checking the TM Rescue ISO is the one that was built: ' + gbText(done) + ' of ' + gbText(all || total), steps: waitSteps() }));
        if (!chk.ok) { d.tmLog('menustick', 'rescue-check', 'failed', chk.code); throw new Error(chk.why); }
      }
      stop();

      // Main's own question, naming the stick as main sees it.
      const i = target.info;
      const yes = await d.askDestructive('Erase ' + d.bootStickTitle(i) + ' and make the ' + variant + ' menu stick?',
        (i.label ? 'Label: ' + d.cleanShown(i.label) + '\n' : '')
        + (i.known ? (i.items === 1 ? '1 file or folder' : i.items + ' files or folders') + ' on it, ' + gbText(i.usedBytes || 0) + ' used.' : 'What is on it could not be read: it may be locked, or in a format Windows cannot open.')
        + (el.warn ? '\n\n' + el.warn : '')
        + (wantKeys ? '\n\nYour saved API keys and settings will be copied to it afterwards.' : '')
        + '\n\nEverything on this stick will be erased. This cannot be undone.',
        'Erase this stick');
      if (!yes) { job.cancelled = true; throw Object.assign(new Error('Cancelled. Nothing was changed.'), { code: 'ECANCELLED' }); }
      stop();

      // Once more, this disk alone, immediately before the script (which checks again).
      const q = await d.runPowerShellScript({ scriptPath: d.sticksScript, scriptArgs: ['-Only', String(target.disk.number)], timeoutMs: 30000 }).catch(() => null);
      const qd = q && q.ok && Array.isArray(q.disks) && q.disks.length === 1 ? q.disks[0] : null;
      if (!qd || qd.id !== target.disk.id || qd.number !== target.disk.number || qd.sizeBytes !== target.disk.sizeBytes || !qd.removable || qd.isSystem || qd.partsError) {
        throw new Error('The stick changed while this was being prepared, so nothing was erased. Press Look again and choose it again.');
      }
      stop();

      const labels = M.labels(variant);
      const brand = await d.brandName().catch(() => '');
      const weights = { erase: 300 * 1048576, boot: 120 * 1048576, rescue: res.build.sizeBytes, windows: win.sizeBytes, data: p2Bytes, check: Math.max(200 * 1048576, Math.round((win.sizeBytes + res.build.sizeBytes + p2Bytes) * 0.03)) };
      const prog = progress(weights);
      cancelFile = path.join(d.getDataDir(), 'menustick-cancel-' + crypto.randomUUID().slice(0, 8));
      await fsp.rm(cancelFile, { force: true });
      job.cancelFile = cancelFile;
      const base = {
        disk: { number: target.disk.number, path: target.disk.id, size: target.disk.sizeBytes },
        avoid: Object.keys(first.reserved || {}), labels, cancelFile,
      };

      d.tmLog('menustick', 'make', 'start', variant + ' ' + gbText(target.disk.sizeBytes));
      touched = true;
      const prep = await runScript('prepare', job, Object.assign({}, base, { p1Bytes: plan.p1Bytes }), prog, 10 * 60000);
      if (!prep || !prep.ok) { touched = !!(prep && prep.touched); if (prep && prep.cancelled) throw Object.assign(new Error('Cancelled.'), { code: 'ECANCELLED' }); throw new Error((prep && prep.error) || 'The stick could not be erased.'); }
      const letters = { p1: String(prep.p1 || ''), p2: String(prep.p2 || '') };
      const after = await waitParts(target.disk.id, letters, labels);
      if (!after) throw new Error('The stick was erased, but Windows has not shown its two parts. Unplug it, plug it back in, and make it again.');
      lastMade = { id: target.disk.id, number: after.disk.number, size: after.disk.sizeBytes, letters, labels, model: target.info.model };

      const sysLetter = String(process.env.SystemDrive || 'C:').charAt(0).toUpperCase();
      const bcd = M.bcdPlans({ letter: letters.p1, brand, variant, sysLetter });
      stop();
      filled = true;
      const fillJob = Object.assign({}, base, {
        disk: { number: after.disk.number, path: after.disk.id, size: after.disk.sizeBytes }, letters,
        windowsIso: winPath, rescueIso: res.path, rescueSha256: res.build.sha256, winBoot: M.WIN_BOOT, winExclude: M.WIN_EXCLUDE, rescueBoot: M.RESCUE_BOOT, rescueWim: M.RESCUE_WIM,
        bcd, splitMB: M.SPLIT_MB, fat32Max: M.FAT32_MAX_FILE,
      });
      const fill = await runScript('fill', job, fillJob, prog, 3 * 3600000, (role) => mountedByFill.add(role));
      filled = false;   // the script dismounted the ISOs itself
      if (!fill || !fill.ok) { if (fill && fill.cancelled) throw Object.assign(new Error('Cancelled.'), { code: 'ECANCELLED' }); throw new Error((fill && fill.error) || 'The start-up part could not be made.'); }
      const p1Files = Array.isArray(fill.files) ? fill.files.filter((f) => Array.isArray(f) && typeof f[0] === 'string' && Number.isSafeInteger(f[1])) : [];

      // Partition 1's note of what is on the stick (never a customer detail).
      const R1 = letters.p1 + ':\\';
      await d.bootStick.plainOrMissing(path.join(R1, 'tm-menustick.json'), false);
      await fsp.writeFile(path.join(R1, 'tm-menustick.json'), M.markerJson({ variant, version: d.app.getVersion(), windowsIso: win.file, rescueIso: path.basename(res.path), brand }), 'utf8');

      // Partition 2.
      stop();
      prog.start('data');
      const R2 = letters.p2 + ':\\';
      const p2Files = [];
      let got = 0;
      const tick = (n) => { got += n; prog.run('data', got, p2Bytes); };
      const toolsRoot = path.join(R2, slots.TOOLS_DIR);
      const jobsRoot = path.join(R2, 'TM-Jobs');
      for (const p of [toolsRoot, jobsRoot]) await d.bootStick.plainOrMissing(p, true);
      await d.bootStick.plainOrMissing(path.join(toolsRoot, slots.MARKER), false);
      await fsp.mkdir(toolsRoot, { recursive: true });
      await fsp.mkdir(jobsRoot, { recursive: true });
      let appDone = false; let keysDone = false; let toolsDone = false; let drvDone = null;
      if (appInfo) { let last = 0; await d.bootCopyApp(letters.p2, job, (n) => { tick(n - last); last = n; }); appDone = true; }
      if (wantKeys) { await d.bootCopyKeys(letters.p2); keysDone = true; }
      if (src) {
        await d.bootStick.copyTree(src.dir, toolsRoot, {
          skip: (rel) => M.toolsSkip(rel, { drivers: wantDrivers }), state: job, verify: true, noLinks: true,
          onFile: (n, r) => { p2Files.push([path.join(slots.TOOLS_DIR, ...String(r).split('\\')), n]); tick(n); },
        });
        toolsDone = true;
      }
      await fsp.writeFile(path.join(toolsRoot, slots.MARKER), 'TM Rescue data part. Made by TM Toolset ' + d.app.getVersion() + '.\r\n', 'utf8');
      if (drv) {
        stop();
        let dtmp = null;
        try {
          dtmp = await d.bootLockedDir('tm-drv-');
          let lastD = 0;
          const r = await d.bootDriversStick.copyDriversTo(d.bootDrvDeps, job, drv, R2, { layout: 'plain', tmp: dtmp, version: d.app.getVersion(), onBytes: (n) => { tick(n - lastD); lastD = n; } });
          drvDone = { copied: r.copied };
        } catch (e) {
          if (job.cancelled || (e && e.code === 'ECANCELLED')) throw Object.assign(new Error('Cancelled.'), { code: 'ECANCELLED' });
          drvDone = { failed: true, error: d.bootDriversStick.copyError(e, letters.p2 + ':', 'plain') };
          d.tmLog('menustick', 'drivers', 'failed', String((e && e.code) || 'error').slice(0, 20));
        } finally { if (dtmp) await fsp.rm(dtmp, { recursive: true, force: true }).catch(() => {}); }
      }
      prog.end('data');

      // Check every file listed for both parts: there, a plain file, the same size.
      const all = p1Files.map((f) => [R1, f[0], f[1]]).concat(p2Files.map((f) => [R2, f[0], f[1]]));
      prog.start('check');
      let n = 0;
      for (const [root, rel, size] of all) {
        stop();
        const st = await fsp.lstat(path.join(root, rel)).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink() || st.size !== size) throw Object.assign(new Error('A file on the stick is missing or not the right size (' + rel + '). The stick may be faulty: make it again, or use another stick.'), { code: 'EVERIFY' });
        if (++n % 25 === 0 || n === all.length) prog.run('check', n, all.length);
      }
      prog.end('check');

      d.tmLog('menustick', 'make', 'ok', variant + ' files ' + all.length + (fill.bootsect !== 'ok' ? ' bootsect ' + String(fill.bootsect).slice(0, 10) : ''));
      return { ok: true, data: {
        variant, label: labels.p1, dataLabel: labels.p2, stick: d.cleanShown(target.info.model) + ' (' + letters.p1 + ':)', minutes: prog.minutes(), checked: all.length,
        menu: M.menuPreview(brand, variant), windows: win.title, rescue: rescueTitle(res.build),
        app: appDone ? appInfo.version : null, keys: keysDone, tools: toolsDone, drivers: drvDone,
        activations: toolsDone ? await M.activationsIn(toolsRoot).catch(() => []) : [],
        image: fill.image === 'split' ? 'split' : 'copied', bios: fill.bootsect === 'ok',
      } };
    } catch (e) {
      const cancelled = job.cancelled || (e && e.code === 'ECANCELLED');
      d.tmLog('menustick', 'make', cancelled ? 'cancelled' : 'failed', String((e && e.code) || (touched ? 'after-erase' : 'before-erase')).slice(0, 20));
      const half = touched ? ' The stick is half made: make it again or erase it before you use it.' : '';
      if (cancelled) return { ok: false, cancelled: true, error: (touched ? 'Stopped.' : 'Cancelled. Nothing was changed.') + half };
      return { ok: false, error: String((e && e.message) || e).slice(0, 400) + (touched && !/half made/.test(String(e && e.message)) ? half : '') };
    } finally {
      // Only when the fill script died before it could dismount: only the ISOs it
      // mounted itself, never one the technician (or another tab) already had open.
      if (filled) for (const role of mountedByFill) if (isos[role]) await d.bootDismount(isos[role]).catch(() => {});
      if (cancelFile) await fsp.rm(cancelFile, { force: true }).catch(() => {});
      current = null;
      d.releaseJob(job);
      send({ phase: 'done' });
    }
  });

  ipcMain.handle('menustick:cancel', async () => {
    const job = current;
    if (job) {
      job.cancelled = true;
      if (job.cancelFile) await fsp.writeFile(job.cancelFile, 'cancel\r\n', 'utf8').catch(() => {});
    }
    return { ok: true, data: { cancelling: !!job } };
  });

  ipcMain.handle('menustick:eject', async () => {
    if (d.isWinPE) return { ok: false, error: 'Menu sticks are made on a Windows PC, not inside TM Rescue.' };
    if (current) return { ok: false, error: 'The stick is still being made. Wait for it to finish.' };
    if (!lastMade) return { ok: false, error: 'There is no stick to eject. Use Safely Remove Hardware in the taskbar.' };
    try {
      const { sticks, reserved } = await d.bootSticks();
      const s = sticks.find((x) => x.disk.id === lastMade.id);
      if (!s) { lastMade = null; return { ok: true, data: { ejected: true, gone: true } }; }
      const r = await d.runPowerShellScript({
        scriptPath: SCRIPT, scriptArgs: ['-Mode', 'eject'], timeoutMs: 60000,
        env: { TM_MS_JOB: JSON.stringify({ disk: { number: s.disk.number, path: s.disk.id, size: s.disk.sizeBytes }, letters: lastMade.letters, labels: lastMade.labels, avoid: Object.keys(reserved || {}) }) },
      });
      if (!r || !r.ok) throw new Error((r && r.error) || "Windows didn't eject the stick.");
      if (r.ejected) lastMade = null;
      return { ok: true, data: { ejected: !!r.ejected } };
    } catch (e) { return fail(e); }
  });

  return { channels: ['menustick:status', 'menustick:plan', 'menustick:make', 'menustick:cancel', 'menustick:eject'] };
}

module.exports = { register, SCRIPT };
