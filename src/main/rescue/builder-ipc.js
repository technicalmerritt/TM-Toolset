'use strict';
// IPC for the TM Rescue builder card on the Boot drive tab (bench PC, never inside
// TM Rescue itself).
//
//   rescueBuild:ready        { iso, cert, fresh }    frame 1a: checks, tool slots, builds
//   rescueBuild:prepare      { iso, cert }           start the pipeline (refused unless 1a allows it)
//   rescueBuild:status       ()                      the running or finished job (no paths)
//   rescueBuild:cancel       ()                      stop only what this job started; keep the build folder
//   rescueBuild:show         ()                      bring our PEBakery window to the front
//   rescueBuild:reset        ()                      forget a finished job (back to 1a)
//   rescueBuild:builds       ()                      the recent builds table
//   rescueBuild:markPassed   { name }                "TM Rescue 2026-12" passed on a real PC
//   rescueBuild:remove       { name, confirm }       remove one build's ISOs (typed phrase)
//   rescueBuild:openLog      ()                      open the failed build's log, when known
//   rescueBuild:logToFeedback ()                     add a note about the failed build to Feedback & Fixes
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// Rules:
//   - The renderer sends an ISO file name, a certificate choice or a build name.
//     Every path is worked out here; none is sent back.
//   - Only the build folder and the library's Rescue folder are written to.
//   - Nothing is downloaded but the pinned PhoenixPE (builder.js), and only kept
//     when its SHA-256 matches. Tools in the slots are only looked for.
//   - Hyper-V is only read, never switched on or off.
//   - Logs: step ids, outcomes and counts. Never a path, a user name or a key.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const builder = require('./builder');
const builds = require('./builds');
const slots = require('./slots');

const PROFILE = path.join(__dirname, 'phoenixpe-profile.json');
const PHRASE = (name) => 'REMOVE ' + String(name || '').replace(/^TM Rescue /, '').toUpperCase();

function register(ipcMain, deps) {
  const D = deps || {};
  const log = (what, outcome, detail) => { try { D.tmLog('rescue-build', what, outcome, detail ? String(detail).slice(0, 80) : undefined); } catch { /* ignore */ } };
  const ok = (data) => ({ ok: true, data });
  const fail = (e) => ({ ok: false, error: String((e && e.message) || e || 'Something went wrong.').slice(0, 400) });
  const sys32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const ps = (script, args, env, extra) => D.runPowerShellScript(Object.assign({ scriptPath: path.join(__dirname, script), scriptArgs: args || [], env: env || undefined, timeoutMs: 60000 }, extra || {}));

  let job = null;          // the running or last job
  let preparing = false;   // a Prepare is between its checks and starting the job
  let jobBuildDir = null;
  let hashCache = null;    // { size, mtimeMs, ok } for the downloaded PhoenixPE
  let found = null;        // { tar, sevenZip } once looked for
  let hyperv = null;       // { state, at }
  let stickCache = null;   // { letter, label, at }

  const refuseHere = () => (D.isWinPE ? { ok: false, error: 'TM Rescue is built on your bench PC, not from inside TM Rescue. Open the Boot drive tab on the bench PC.' } : null);

  async function readProfile() {
    try { return builder.readProfile(JSON.parse(await fsp.readFile(PROFILE, 'utf8'))); } catch { return builder.readProfile(null); }
  }

  // Windows' tar and 7-Zip 23+, looked for once (or again on Check again).
  async function lookForUnpackers(fresh) {
    if (found && !fresh) return found;
    const tar = path.join(sys32(), 'tar.exe');
    const out = { tar: fs.existsSync(tar) ? tar : null, sevenZip: null };
    const cands = [process.env.ProgramFiles, 'C:\\Program Files', process.env['ProgramFiles(x86)']].filter(Boolean).map((d) => path.join(d, '7-Zip', '7z.exe'));
    for (const c of cands) {
      if (!fs.existsSync(c)) continue;
      const text = await new Promise((resolve) => {
        try { execFile(c, [], { windowsHide: true, timeout: 10000 }, (_e, so, se) => resolve(String(so || '') + String(se || ''))); } catch { resolve(''); }
      });
      out.sevenZip = { path: c, version: builder.parse7zVersion(text) };
      if (out.sevenZip.version) break;
    }
    found = out;
    return out;
  }

  async function lookForHyperV(fresh) {
    if (hyperv && !fresh && Date.now() - hyperv.at < 10 * 60000) return hyperv.state;
    let state = 'unknown';
    try { const r = await ps('builder-host.ps1', ['-Action', 'hyperv'], null, { timeoutMs: 45000 }); if (r && r.ok && /^(on|off|absent|unknown)$/.test(r.hyperv)) state = r.hyperv; } catch { /* unknown */ }
    hyperv = { state, at: Date.now() };
    return state;
  }

  // Any answer from GitHub (where PhoenixPE comes from) counts as connected.
  async function online() {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 8000);
    try { await D.fetch('https://github.com/', { method: 'HEAD', redirect: 'manual', signal: ac.signal, headers: { 'User-Agent': 'TM-Toolset' } }); return true; } catch { return false; } finally { clearTimeout(t); }
  }

  async function freeBytes(dir) {
    try { const s = await fsp.statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
  }

  async function buildDirFor(ctx) {
    const libDrive = /^([A-Za-z]):\\/.exec(String(ctx.dir || ''));
    const lib = libDrive ? { mode: ctx.mode, drive: libDrive[1], freeBytes: await freeBytes(libDrive[1] + ':\\') } : null;
    return builder.pickBuildDir({ cFree: await freeBytes('C:\\'), lib });
  }

  async function phoenixCached(buildDir) {
    const p = path.join(buildDir, 'Downloads', builder.PHOENIX.file);
    let st;
    try { st = await fsp.lstat(p); } catch { return false; }
    if (!st.isFile() || st.isSymbolicLink() || st.size !== builder.PHOENIX.size) return false;
    if (hashCache && hashCache.size === st.size && hashCache.mtimeMs === st.mtimeMs) return hashCache.ok;
    const okHash = (await D.sha256File(p).catch(() => '')) === builder.PHOENIX.sha256;
    hashCache = { size: st.size, mtimeMs: st.mtimeMs, ok: okHash };
    return okHash;
  }

  // The TM stick with TM-Tools: the stick TM Toolset runs from, else a USB stick
  // with a TM-Tools folder (never a link). Only its label and letter leave here.
  async function tmStick(ctx, fresh) {
    if (stickCache && !fresh && Date.now() - stickCache.at < 60000) return stickCache.v;
    let v = null;
    const tryLetter = async (letter, label) => (/^[A-Z]$/.test(letter) && await slots.toolsDirOf(letter + ':\\') ? { letter, label: String(label || '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 32) } : null);
    if (ctx.mode === 'stick' && ctx.drive) v = await tryLetter(String(ctx.drive.letter || '').toUpperCase(), ctx.drive.label);
    if (!v) {
      try {
        const { sticks } = await D.bootSticks();
        for (const s of sticks) {
          for (const vol of s.disk.volumes || []) { v = await tryLetter(vol.letter, vol.label); if (v) break; }
          if (v) break;
        }
      } catch { v = null; }
    }
    stickCache = { v, at: Date.now() };
    return v;
  }

  // The library step runs an hour or more after Prepare. The library is looked up
  // again and must be the same folder, still reachable and still a plain folder;
  // otherwise nothing is written (its drive letter may now be another drive's).
  async function libraryStill(ctx) {
    const now = await D.bootContext(false);
    const gone = () => new builder.StepError("The installer library can't be reached any more, so the finished ISOs were not added to it. They are still in the build folder. Plug the library's drive back in, then press Try again.", 'ELIBRARY');
    if (!now || now.dirError || now.dir !== ctx.dir) throw gone();
    if (now.mode === 'stick') throw new builder.StepError(builder.STICK_LIBRARY, 'ELIBRARY');
    const st = await fsp.lstat(ctx.dir).catch(() => null);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) throw gone();
  }

  // Copies cut short (app closed, drive pulled) leave <name>.iso.tmcopy behind. Only
  // our own names, only plain files, and only while no build is copying (the one
  // calling this is the only writer).
  async function tidyParts(dir) {
    for (const n of await fsp.readdir(dir).catch(() => [])) {
      if (!/^TM-Rescue-.+\.iso\.tmcopy$/i.test(n)) continue;
      const p = path.join(dir, n);
      const st = await fsp.lstat(p).catch(() => null);
      if (st && st.isFile() && !st.isSymbolicLink()) await fsp.rm(p, { force: true }).catch(() => {});
    }
  }

  // Is nobody else holding this file open? On Windows: an exclusive open (libuv's
  // UV_FS_O_EXLOCK, share mode 0) fails while oscdimg or anything else has it open.
  // Elsewhere (tests, never shipped) the answer is yes.
  async function isFree(file) {
    if (process.platform !== 'win32') return true;
    const EXLOCK = fs.constants.UV_FS_O_EXLOCK || 0x10000000;
    let fh = null;
    try { fh = await fsp.open(file, fs.constants.O_RDONLY | EXLOCK); return true; } catch { return false; } finally { if (fh) await fh.close().catch(() => {}); }
  }

  async function libraryBuilds(ctx) {
    if (ctx.dirError) return [];
    return builds.listBuilds(ctx.dir, await D.readManifest(ctx.dir));
  }

  function buildsView(list) {
    const groups = builds.groupBuilds(list);
    const removable = builds.removable(groups);
    return {
      groups: groups.map((g) => ({ name: g.name, made: g.made, windowsBuild: g.windowsBuild, windowsVersion: g.windowsVersion, phoenixpe: g.phoenixpe, tested: g.tested, variants: g.variants, sizes: g.isos.map((b) => b.size) })),
      removable,
      phrases: Object.fromEntries(removable.map((n) => [n, PHRASE(n)])),
    };
  }

  async function gather(a, fresh) {
    const ctx = await D.bootContext(false);
    const entries = ctx.dirError ? [] : await D.describedEntries(ctx);
    const isos = builder.isoChoices(entries);
    const [space, unp, net, hv, profile, list] = await Promise.all([
      buildDirFor(ctx), lookForUnpackers(fresh), online(), lookForHyperV(fresh), readProfile(), libraryBuilds(ctx),
    ]);
    const stick = await tmStick(ctx, fresh);
    // TM Rescue is 64-bit (x64) WinPE with no WoW64, so a 32-bit copy can't run there:
    // checked the same way TM Rescue home checks it.
    const pres = stick ? await slots.presence(await slots.toolsDirOf(stick.letter + ':\\'), { machines: slots.machinesFor('x64') }) : slots.SLOTS.map((s) => ({ id: s.id, slot: s.slot, product: s.product, url: s.url, found: false }));
    const groups = builds.groupBuilds(list);
    const want = a && typeof a.iso === 'string' ? a.iso : '';
    const view = builder.readiness({
      isos, iso: want, cert: a && a.cert, phoenixCached: await phoenixCached(space.dir), found: unp, internet: net, space,
      hyperv: hv, slots: { stick, list: pres }, groups, profile, libraryOnStick: ctx.mode === 'stick',
    });
    return { ctx, entries, isos, space, unp, profile, view, list };
  }

  ipcMain.handle('rescueBuild:ready', async (_e, args) => {
    const no = refuseHere(); if (no) return no;
    try {
      const a = args && typeof args === 'object' ? args : {};
      const g = await gather(a, a.fresh === true);
      return ok({ ready: g.view, builds: buildsView(g.list), job: builder.view(job), certs: ['both', '2023', '2011'] });
    } catch (e) { return fail(e); }
  });

  // The library step's helpers, for the library chosen when Prepare started (ctx).
  function libraryDeps(ctx) {
    return {
      libraryNames: async () => { try { return await fsp.readdir(builds.rescueDir(ctx.dir)); } catch { return []; } },
      libraryCheck: () => libraryStill(ctx),
      copyToLibrary: async (src, name, j) => {
        const dir = builds.rescueDir(ctx.dir);
        await D.plainOrMissing(dir, true);
        // Only the Rescue folder is made, inside a library folder that is already
        // there (libraryCheck): a missing library is never re-created.
        await fsp.mkdir(dir).catch((e) => { if (!e || e.code !== 'EEXIST') throw e; });
        await D.plainOrMissing(dir, true);
        await tidyParts(dir);
        const dest = path.join(dir, name);
        await D.plainOrMissing(dest, false);
        if (fs.existsSync(dest)) throw new builder.StepError('A build called ' + name + ' is already in the library, so it was not replaced. Press Try again.', 'EEXIST');
        return D.hashAndCopy(src, dest, j, (got, total) => { j.live = { text: 'Copying ' + name + ' to the library · ' + Math.round(got / 1048576) + ' of ' + Math.round(total / 1048576) + ' MB', done: got, total }; });
      },
      // Only a plain file of a TM Rescue name, in the Rescue folder, that this job copied.
      removeFromLibrary: async (name) => {
        if (!builds.FILE_RE.test(String(name))) return;
        const p = path.join(builds.rescueDir(ctx.dir), name);
        const st = await fsp.lstat(p).catch(() => null);
        if (st && st.isFile() && !st.isSymbolicLink()) await fsp.rm(p);
      },
      record: (recs) => D.withManifest(async () => {
        const m = await D.readManifest(ctx.dir);
        for (const r of recs) builds.recordBuild(m, r);
        await D.writeManifest(ctx.dir, m);
      }),
    };
  }

  ipcMain.handle('rescueBuild:prepare', async (_e, args) => {
    const no = refuseHere(); if (no) return no;
    // Claimed before the first await, so a second Prepare can't slip in while this
    // one is still checking and start a second pipeline in the same build folder.
    if (preparing || (job && job.phase === 'running')) { log('prepare', 'refused'); return { ok: false, error: 'A build is already running. Wait for it to finish, or press Cancel.' }; }
    preparing = true;
    try {
      if (D.isBootBusy && D.isBootBusy()) throw new Error('Something else is still running on this tab. Wait for it to finish, then try again.');
      if (D.isElevated && !D.isElevated()) throw new Error('Building TM Rescue needs TM Toolset to be running as administrator. Close it and start it again as administrator.');
      const a = args && typeof args === 'object' ? args : {};
      const cert = ['both', '2023', '2011'].includes(String(a.cert)) ? String(a.cert) : 'both';
      const g = await gather({ iso: a.iso, cert }, false);
      if (!g.profile.ready) throw new Error('The build settings are waiting for the first hand build, so nothing was prepared.');
      if (g.ctx.mode === 'stick') throw new Error(builder.STICK_LIBRARY);
      if (!g.view.canPrepare) throw new Error('Not ready yet. ' + g.view.blockers.join(' '));
      const choice = g.isos.find((c) => c.file === g.view.iso);
      const isoPath = await D.bootFile(g.ctx, choice.file);
      const size = (await fsp.stat(isoPath)).size;
      const entry = g.entries.find((e) => e.file === choice.file) || {};
      const unp = g.unp;
      jobBuildDir = g.space.dir;
      const slotList = slots.SLOTS.map((s) => ({ slot: s.slot, product: s.product, folders: s.folders, exes: s.exes }));
      job = builder.newJob({ buildDir: g.space.dir, cert, profile: g.profile, storageDir: D.storageDir(g.ctx), slots: slotList,
        iso: { path: isoPath, file: choice.file, title: choice.title, build: choice.build, version: entry.version || choice.version, size } });
      const month = builds.parseFile(builds.isoName(new Date(), '2023', [])).month;
      job.title = 'Building TM Rescue ' + month + ' from ' + choice.title + ' with PhoenixPE ' + builder.PHOENIX.version + ' · ' + builder.certWords(cert) + '.';
      const ctx = g.ctx;
      const pdeps = {
        fs: fsp, fetch: D.fetch, spawn, sha256File: D.sha256File, now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), pollMs: 5000,
        found: unp, killTree: D.killTree,
        runPs: (o) => ps(o.script, [], o.env, { onChild: o.onChild, timeoutMs: o.timeoutMs }),
        dismount: (iso) => D.dismount(iso),
        findProcs: async (root) => { const r = await ps('builder-host.ps1', ['-Action', 'find', '-Root', root], null, { timeoutMs: 30000 }).catch(() => null); return r && r.ok && Array.isArray(r.procs) ? r.procs.filter((p) => Number.isInteger(p.pid)) : []; },
        stopProc: async (pid, root) => { await ps('builder-host.ps1', ['-Action', 'stop', '-Root', root, '-ProcId', String(pid)], null, { timeoutMs: 30000 }).catch(() => null); },
        ...libraryDeps(ctx),
        isFree,
        log: (step, outcome, detail) => log(step, outcome, detail),
      };
      log('prepare', 'start', cert + ', ' + choice.build);
      builder.runPipeline(job, pdeps).then((j) => log('pipeline', j.phase), () => log('pipeline', 'error'));
      return ok(builder.view(job));
    } catch (e) { log('prepare', 'refused'); return fail(e); } finally { preparing = false; }
  });

  ipcMain.handle('rescueBuild:status', async () => ok(builder.view(job)));

  ipcMain.handle('rescueBuild:cancel', async () => {
    try {
      if (!job || job.phase !== 'running') return ok(builder.view(job));
      await builder.cancel(job, {
        killTree: D.killTree, dismount: (iso) => D.dismount(iso),
        findProcs: async (root) => { const r = await ps('builder-host.ps1', ['-Action', 'find', '-Root', root], null, { timeoutMs: 30000 }).catch(() => null); return r && r.ok && Array.isArray(r.procs) ? r.procs : []; },
        stopProc: async (pid, root) => { await ps('builder-host.ps1', ['-Action', 'stop', '-Root', root, '-ProcId', String(pid)], null, { timeoutMs: 30000 }).catch(() => null); },
      });
      log('cancel', 'ok');
      return ok(builder.view(job));
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('rescueBuild:show', async () => {
    try {
      if (!job || !job.pebakery || !job.base) throw new Error("PEBakery isn't open yet. It opens by itself at the Press Build step.");
      const r = await ps('builder-host.ps1', ['-Action', 'show', '-Root', job.base, '-ProcId', String(job.pebakery)], null, { timeoutMs: 20000 }).catch(() => null);
      if (!r || !r.ok || !r.shown) throw new Error("PEBakery's window couldn't be brought to the front. Look for it on the taskbar.");
      return ok({ shown: true });
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('rescueBuild:reset', async () => {
    if (job && job.phase === 'running') return { ok: false, error: 'A build is still running. Press Cancel first.' };
    job = null;
    return ok(builder.view(null));
  });

  ipcMain.handle('rescueBuild:builds', async () => {
    const no = refuseHere(); if (no) return no;
    try { const ctx = await D.bootContext(false); return ok(buildsView(await libraryBuilds(ctx))); } catch (e) { return fail(e); }
  });

  ipcMain.handle('rescueBuild:markPassed', async (_e, args) => {
    const no = refuseHere(); if (no) return no;
    try {
      const name = String((args && args.name) || '');
      const ctx = await D.bootContext(false);
      if (ctx.dirError) throw new Error('The installer library can\'t be reached. Plug its drive in, then try again.');
      const groups = builds.groupBuilds(await libraryBuilds(ctx));
      if (!groups.some((g) => g.name === name)) throw new Error('That build is no longer in the library. Press Check again.');
      await D.withManifest(async () => {
        const m = await D.readManifest(ctx.dir);
        builds.markPassed(m, name, new Date().toISOString());
        await D.writeManifest(ctx.dir, m);
      });
      log('mark', 'bench');
      return ok(buildsView(await libraryBuilds(ctx)));
    } catch (e) { return fail(e); }
  });

  // Remove one build: only one removable() offers, only with the typed phrase.
  ipcMain.handle('rescueBuild:remove', async (_e, args) => {
    const no = refuseHere(); if (no) return no;
    try {
      if (job && job.phase === 'running') throw new Error('Wait for the build to finish first.');
      // A stick being made on this tab (Make or Menu sticks) may be copying from a
      // TM Rescue ISO right now, so nothing is removed until it has finished.
      if (D.isBootBusy && D.isBootBusy()) throw new Error('A stick is being made on this tab. Wait for it to finish, then try again. Nothing was removed.');
      const name = String((args && args.name) || '');
      const ctx = await D.bootContext(false);
      if (ctx.dirError) throw new Error('The installer library can\'t be reached. Plug its drive in, then try again.');
      const list = await libraryBuilds(ctx);
      const groups = builds.groupBuilds(list);
      if (!builds.removable(groups).includes(name)) throw new Error(groups.length <= 3 ? 'Builds are only removed when there are more than three.' : 'That build can\'t be removed: it is the newest one that passed on a real PC, or it is no longer in the library.');
      const typed = String((args && args.confirm) || '').trim().replace(/\s+/g, ' ').toUpperCase();
      if (typed !== PHRASE(name)) throw new Error('Type ' + PHRASE(name) + ' exactly to remove it.');
      const files = list.filter((b) => b.name === name).map((b) => b.file);
      for (const f of files) {
        const p = path.join(builds.rescueDir(ctx.dir), f);
        const st = await fsp.lstat(p).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        try { await fsp.rm(p); } catch (e) { throw new Error(e && (e.code === 'EBUSY' || e.code === 'EPERM') ? 'Windows is still using ' + f + '. Close anything using it, then try again.' : f + " couldn't be removed" + (e && e.code ? ' (' + e.code + ')' : '') + '.'); }
      }
      await D.withManifest(async () => {
        const m = await D.readManifest(ctx.dir);
        if (m.rescue && typeof m.rescue === 'object') for (const f of files) delete m.rescue[f];
        await D.writeManifest(ctx.dir, m);
      });
      log('remove', 'ok', files.length + ' files');
      return ok(buildsView(await libraryBuilds(ctx)));
    } catch (e) { return fail(e); }
  });

  function logFile() {
    if (!job || !job.base || !job.profile || !job.profile.log) return null;
    if (!builder.LOG_EXT.test(job.profile.log)) return null;   // never a .cmd or .exe, even if the profile changes
    const rel = builder.safeRel(job.profile.log);
    return rel ? path.join(job.base, ...rel) : null;
  }

  ipcMain.handle('rescueBuild:openLog', async () => {
    try {
      const f = logFile();
      if (!f || !fs.existsSync(f)) throw new Error("The build log wasn't found. PEBakery may have stopped before it wrote one.");
      const err = await D.shell.openPath(f);
      if (err) throw new Error("The build log couldn't be opened. " + err);
      return ok({ opened: true });
    } catch (e) { return fail(e); }
  });

  // A note in Feedback & Fixes: the step, the message and the end of the log.
  // User names in paths are taken out; nothing is sent anywhere.
  ipcMain.handle('rescueBuild:logToFeedback', async () => {
    try {
      if (!job || job.phase !== 'failed' || !job.error) throw new Error('There is no failed build to report.');
      let tailText = '';
      const f = logFile();
      if (f) {
        try {
          const st = await fsp.lstat(f);
          if (st.isFile() && !st.isSymbolicLink()) {
            const fh = await fsp.open(f, 'r');
            try { const n = Math.min(st.size, 16384); const b = Buffer.alloc(n); await fh.read(b, 0, n, st.size - n); tailText = b.toString('utf8'); } finally { await fh.close(); }
          }
        } catch { tailText = ''; }
      }
      const clean = (s) => String(s || '').replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\r\n]+/gi, 'C:\\Users\\...').replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
      const lines = clean(tailText).split(/\r?\n/).filter((l) => l.trim()).slice(-40);
      const text = 'TM Rescue build failed at "' + job.error.label + '": ' + job.error.text
        + '\nWindows ' + (job.iso.version || '') + ' (' + job.iso.build + '), PhoenixPE ' + builder.PHOENIX.version + ', ' + builder.certWords(job.cert) + '.'
        + (lines.length ? '\n\nEnd of the build log:\n' + lines.join('\n') : '\n\nThe build log was not found.');
      const r = await D.feedbackAdd({ type: 'bug', text: text.slice(0, 6000), where: 'Boot drive > TM Rescue' });
      if (!r || !r.ok) throw new Error("The note couldn't be saved to Feedback & Fixes. Try again.");
      log('feedback', 'ok', lines.length + ' lines');
      return ok({ added: true });
    } catch (e) { return fail(e); }
  });

  // libraryDeps is returned for the tests only; main uses getJob and buildDir.
  return { getJob: () => job, buildDir: () => jobBuildDir, libraryDeps };
}

module.exports = { register, PHRASE };
