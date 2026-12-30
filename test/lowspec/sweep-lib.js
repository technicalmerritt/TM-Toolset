'use strict';
// Low-spec PC: the sweep tests' workings (sweep-*.test.js). Nothing here is a test.
//
// One sweep case is a made-up PC that misbehaves in one particular way.
// sweep.ps1 runs the REAL lowspec.ps1 functions on it and writes down what the
// script answered, what the PC truly held, and everything Windows said. Here
// the script's own answers are handed to the REAL message code
// (src/main/lowspec/index.js, through the stand-in of ipc-rig.js), and every
// sentence that comes out is held to said-table.js: a sentence may be said
// only when the facts it needs were READ from the PC and are true of it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SCRIPT, FAKE, PWSH, LS, made } = require('./helpers');
const { rig, read, restarted, REC, MIN } = require('./ipc-rig');
const TABLE = require('./said-table');

const DRIVER = path.join(__dirname, 'sweep.ps1');
const REC_A = 'ls-20261228-090000-00aa';   // an earlier Apply's record (the two-Apply sweep)
const REC_B = 'ls-20261229-113000-0b0b';   // a second Apply's record (the record-state sweep)
const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((f) => setImmediate(f)); };
// (waits in real time for something main does through the disk: up to ten seconds)
const until = async (cond) => { for (let i = 0; i < 2000 && !cond(); i++) await new Promise((f) => setTimeout(f, 5)); };

// The undo records are written with a flush to the disk each time (as on a real
// PC). On a memory-backed folder that costs nothing, and the sweep runs five
// times as fast: used when there is one, the usual temporary folder otherwise.
function workDir() {
  let base = os.tmpdir();
  try { fs.accessSync('/dev/shm', fs.constants.W_OK); if (fs.statSync('/dev/shm').isDirectory()) base = '/dev/shm'; } catch { /* the usual folder */ }
  // (removed when the slice is done; and, should the process end first, when it ends: helpers.js made)
  return made(fs.mkdtempSync(path.join(base, 'tm-ls-sweep-')));
}

// Run one slice of a sweep. -> its cases, in order.
function runSweep(kind, part, parts, only) {
  const dir = workDir();
  try {
    const out = path.join(dir, 'cases.ndjson');
    const args = ['-NoProfile', '-NonInteractive', '-File', DRIVER, '-Script', SCRIPT, '-Fake', FAKE, '-OutFile', out, '-Kind', kind, '-Part', String(part || 0), '-Parts', String(parts || 1)];
    if (only) args.push('-Only', only);
    const r = spawnSync(PWSH, args, {
      encoding: 'utf8', timeout: 110000, maxBuffer: 64 * 1024 * 1024,
      env: Object.assign({}, process.env, { TM_LS_TEST_DIR: path.join(dir, 'records'), DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }),
    });
    const done = /@@DONE@@ (\d+)/.exec(String(r.stdout || ''));
    if (!done) throw new Error('The sweep did not finish.\nstdout: ' + String(r.stdout).slice(-2000) + '\nstderr: ' + String(r.stderr).slice(-2000));
    const cases = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { cases, total: Number(done[1]) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- the words main makes of the script's answers --------------------------------
const clone = (v) => JSON.parse(JSON.stringify(v));
// The script's answer with its own record id swapped for the one the stand-in knows.
function withRecord(a, id) {
  const raw = clone(a);
  if (raw && typeof raw === 'object' && 'record' in raw) raw.record = raw.record ? id : null;
  if (raw && typeof raw === 'object' && typeof raw.id === 'string') raw.id = id;
  return raw;
}
function replyTexts(res) {
  if (!res.ok) return [String(res.error)];
  const d = res.data || {};
  const out = [d.headline, d.line];
  // A row's own words, with the row's name in front (as the page shows them).
  for (const k of ['changed', 'notChanged', 'already', 'back', 'left', 'nothing']) for (const x of d[k] || []) out.push(x.name + ': ' + x.text);
  for (const x of d.extra || []) out.push(x);
  out.push(d.stillOpenNote, d.savedNote);
  return out.filter((s) => typeof s === 'string' && s);
}
// The script's progress lines as main is sent them (what the sweep adds for the table is left out).
const plainSteps = (steps) => (steps || []).map((x) => { const c = { c: x.c }; for (const k of ['id', 'r', 'w', 'e']) if (k in x) c[k] = x[k]; return c; });
const logLines = (r, from) => r.seen.events.slice(from).filter((e) => e.payload && e.payload.type === 'apply' && e.payload.line).map((e) => e.payload.line.text);

// What the technician is shown for an Apply that the script answered with o.a:
// the reply (or the error), the log lines, and the line the status keeps.
// open: is a record of this Apply open on the PC afterwards (the truth).
// earlier: { there: bool } when an earlier Apply of this run is on the stick (the two-Apply sweep).
async function applyWords(o, open, earlier) {
  const r = rig({ env: { restoreOn: o.t0.sr } });
  let list = (await r.call('lowspec:list')).data;
  // From here on the progress lines are the script's own: nothing is added for it.
  const own = () => { r.env.applyOwnSteps = true; };
  if (earlier) {
    // The first Apply, as the stand-in answers it: three changes, their record on the PC.
    r.env.record = REC_A;
    const first = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects', 'app-copilot'], restorePoint: false });
    if (!first.ok) throw new Error('the first Apply was refused: ' + first.error);
    // The folder was removed before the second Apply: the list read for it no longer holds the record.
    if (earlier.goneBefore) r.env.records = [];
    list = (await r.call('lowspec:list')).data;
  }
  const have = new Set(list.rows.map((x) => x.id));
  const ids = o.ids.filter((i) => have.has(i));
  if (ids.length !== o.ids.length) throw new Error('a row of the sweep is not in the list: ' + o.ids.join(','));
  r.env.record = REC;
  own();
  r.env.applySteps = plainSteps(o.steps);
  r.env.applyRaw = (plan, t) => {
    const recs = [];
    if (open) recs.push({ id: REC, at: Math.floor(t / 1000), state: 'open', rows: (o.t1.rec && o.t1.rec.rows) || 0 });
    if (earlier && earlier.there) recs.push({ id: REC_A, at: Math.floor(t / 1000) - 100, state: 'open', rows: 3 });
    r.env.records = recs;
    return withRecord(o.a, REC);
  };
  const before = r.seen.events.length;
  const res = await r.call('lowspec:apply', { ids, restorePoint: o.a && o.a.restore ? o.a.restore.asked === true : true });
  await tick();
  const st = (await r.call('lowspec:status')).data;
  const lst = (await r.call('lowspec:list')).data;
  return {
    ok: res.ok, reply: replyTexts(res), log: logLines(r, before),
    status: st.applied && typeof st.applied.line === 'string' ? [st.applied.line] : [],
    offered: !!(st.waiting && st.waiting.putBack) || !!(lst && lst.putBack),
    offeredId: (st.waiting && st.waiting.putBack && st.waiting.putBack.id) || (lst && lst.putBack && lst.putBack.id) || '',
  };
}

// What the technician is shown for a put back that the script answered with pb.
// open: is the record still open on the PC afterwards (the truth).
async function backWords(pb, open) {
  const r = rig();
  await r.call('lowspec:list');
  const first = await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: true });
  if (!first.ok) throw new Error('the Apply before the put back was refused: ' + first.error);
  r.env.putback = () => {
    if (!open) r.env.records = r.env.records.map((x) => Object.assign({}, x, { state: 'back' }));
    return withRecord(pb, REC);
  };
  const res = await r.call('lowspec:putBack', { recordId: REC });
  await tick();
  const st = (await r.call('lowspec:status')).data;
  const lst = (await r.call('lowspec:list')).data;
  return { ok: res.ok, reply: replyTexts(res), log: [], status: [], offered: !!(st.waiting && st.waiting.putBack) || !!(lst && lst.putBack) };
}

// The same answer makes the same words: asked of main once.
function cached(fn) {
  const seen = new Map();
  return async (key, ...args) => {
    if (!seen.has(key)) seen.set(key, await fn(...args));
    return seen.get(key);
  };
}
// An answer without what differs from run to run (the record's id and its time).
function sig(a) {
  return JSON.stringify(a, (k, v) => (k === 'at' ? 0 : (k === 'record' || k === 'id') && typeof v === 'string' && /^ls-/.test(v) ? 'R' : v));
}

// ---- the facts of a case, as the table asks for them ------------------------------
// Which values belong to which row, in a snapshot of the made-up registry.
const ROW_RE = { 'edge-bg': /\\edge :: /, 'chrome-bg': /\\chrome :: /, widgets: /\\dsh :: /, effects: /^hku\|/ };
const linesOf = (snap, id) => String(snap || '').split('\n').filter((l) => ROW_RE[id].test(l)).join('\n');
// evAll: everything Windows said or was asked up to this moment; phase: the part
// of it that belongs to this Apply or this put back. t: the PC's true state now.
// x: { base, original } (snapshots: before this Apply, and before anything of
// ours), recordOpen, and for the two-Apply sweep earlierThere / earlierGone / earlierLeft.
function facts(o, evAll, phase, t, x) {
  const f = Object.assign({ kind: o.kind, key: o.key, ev: evAll, phase, t0: o.t0, t, steps: o.steps }, x);
  // What Windows first said of System Restore, before anything was asked of it.
  const firstSw = evAll.findIndex((e) => e.startsWith('sw:') || e.startsWith('rp:'));
  const head = firstSw < 0 ? evAll : evAll.slice(0, firstSw);
  const say0 = head.find((e) => e.startsWith('say:'));
  f.firstSay = say0 ? say0.slice(4) : 'none';
  const pts0 = head.find((e) => e.startsWith('pts:'));
  // "Off before" is believed only when Windows said off AND listed no restore point at all.
  f.wasOffRead = f.firstSay === 'off' && pts0 === 'pts:0:0';
  // What is known of System Restore now. A switch that was asked for proves
  // nothing by itself: only what Windows says afterwards does, or a restore
  // point made afterwards (Windows makes one only while System Restore is on).
  let now = 'unknown';
  for (const e of evAll) {
    if (e === 'say:on' || e === 'rp:ok') now = 'on';
    else if (e === 'say:off') now = 'off';
    else if (e.startsWith('sw:')) now = 'unknown';
  }
  f.srNow = now;
  f.askedOn = evAll.includes('sw:on');
  f.askedOff = evAll.includes('sw:off');
  f.askedOffNow = phase.includes('sw:off');
  // Read as on in this phase before the switch-off was asked for.
  const off = phase.indexOf('sw:off');
  f.onBeforeOff = off > 0 && phase.slice(0, off).includes('say:on');
  f.ptsOtherNow = phase.some((e) => /^pts:\d+:[1-9]/.test(e));
  f.ptsFailNow = phase.includes('pts:fail');
  f.rpMade = evAll.includes('rp:ok');
  const fq = evAll.filter((e) => e.startsWith('fq:'));
  f.fqLast = fq.length ? fq[fq.length - 1].slice(3) : 'none';
  // The rows. Before this Apply (base), and before anything of ours (original).
  const same = (id, snap) => linesOf(t.snap, id) === linesOf(snap, id);
  // (the two-Apply sweep: "as it was" is also met by the customer's own setting,
  // where a put back of an earlier run's change has returned it: f.end)
  f.rowSame = (id) => same(id, f.base) || (f.kind === 'two' && (same(id, f.original) || same(id, f.end)));
  f.rowAsWas = (id) => same(id, f.original);
  f.chosenSame = o.ids.every((id) => f.rowSame(id));
  const srUnknown = f.askedOn && now === 'unknown';
  const sideSame = t.freq === o.t0.freq && f.fqLast !== 'unread' && t.sr === o.t0.sr && !srUnknown;
  f.nothingByApply = t.snap === f.base && t.keys === true && sideSame && !phase.includes('rp:ok');
  f.asOriginal = t.snap === f.original && t.keys === true && sideSame && t.mine === 0 && !f.earlierThere && !f.earlierLeft;
  f.allKnownBack = t.snap === f.base && t.keys === true && sideSame;
  return f;
}

// Hold the words of one moment to the table. -> what is wrong with them ([] when nothing is).
// words: { reply, log, status } and, in the whole-run sweep, extra: { card, note, result } (what
// else is on screen at that moment); offered / offeredId: whether "Put everything back" is offered
// now, and for which record. words.pick(matched, group, f) -> the facts for one sentence (which
// record it speaks of), or { now, then }: the facts now, and those of the action whose card it stands on.
function judge(words, f, where) {
  const out = [];
  const all = [].concat(words.reply, words.log, words.status);
  // The line the status keeps speaks of the Apply the stick has noted, which
  // after a failed second Apply is the earlier one: its own record is what counts.
  const fStatus = words.statusOpen === undefined ? f : Object.assign({}, f, { recordOpen: words.statusOpen });
  const groups = [['reply', words.reply], ['log', words.log], ['status', words.status]];
  for (const g of Object.keys(words.extra || {})) groups.push([g, words.extra[g]]);
  for (const [group, list] of groups) {
    const at = where + (group === 'reply' || group === 'log' || group === 'status' ? '' : ' [' + group + ']');
    for (const text of list) {
      let rest = text;
      const base = group === 'status' && !words.reply.includes(text) ? fStatus : f;
      for (const row of TABLE.SAID) {
        const re = new RegExp(row.re.source, row.re.flags.includes('g') ? row.re.flags : row.re.flags + 'g');
        if (!re.test(rest)) continue;
        re.lastIndex = 0;
        rest = rest.replace(re, (m) => {
          const ff = words.pick ? words.pick(m, group, base) : base;
          for (const need of row.needs) {
            const fact = TABLE.FACTS[need];
            if (!fact) { out.push(at + ': the table names a fact it does not define: ' + need); continue; }
            const fx = ff && ff.now && ff.then ? (fact.now ? ff.now : ff.then) : ff;
            if (!fact.test(fx, words, m)) out.push(at + ': said without ' + need + ' (' + fact.text + '): \u201c' + row.name + '\u201d');
          }
          return ' ';
        });
      }
      // Nothing on these subjects may be said that the table does not know.
      const left = TABLE.CLAIM.exec(rest);
      if (left) out.push(at + ': a sentence the table does not hold (\u201c' + left[0] + '\u201d): ' + rest.replace(/\s+/g, ' ').trim().slice(0, 300));
    }
  }
  // What MUST be said, and what must never be.
  const joined = all.join(' \n ');
  const screen = [].concat(...groups.map((g) => g[1])).join(' \n ');
  const fm = words.mustF || f;
  for (const row of TABLE.MUST) {
    // (act: about an Apply or a put back that has just answered; sr: about System Restore as it was before the run)
    if ((row.act && words.quiet) || (row.sr && words.noSr)) continue;
    if (row.never) { if (row.when(fm, words) && row.never.test(screen)) out.push(where + ': said, and must not be: ' + row.name); continue; }
    const hay = row.where === 'reply' ? words.reply.join(' \n ') : row.where === 'screen' ? screen : row.where ? ((words.extra || {})[row.where] || []).join(' \n ') : joined;
    if (row.when(fm, words) && !(row.re && row.re.test(hay))) out.push(where + ': not said: ' + row.name);
  }
  return out;
}

// ---- the record-state sweep (kind 'rec') ---------------------------------------------
// One Apply's undo record, in one state (o.state). The REAL script said what it
// read of the record in that state (o.list: what "list" hands main; o.read:
// what a put back or the check after a restart is told), made a second Apply
// in that state (o.a, o.list2), and read the record again once the state had
// passed (o.list3). Here main is walked through every moment at which it
// speaks of the record, with exactly those answers, and each sentence is held
// to the table. v: { rp, n }: the first Apply made a restore point; it made n changes.
function mapId(o, id) { return id === o.aId ? REC : id === o.bId ? REC_B : id; }
function mapList(o, L) {
  const out = { records: (L.records || []).map((x) => Object.assign({}, x, { id: mapId(o, x.id) })) };
  // (an older lowspec.ps1 hands over no "store" at all)
  if (L.store) out.store = { folder: L.store.folder, unread: (L.store.unread || []).map((u) => ({ id: mapId(o, u.id), why: u.why })), more: L.store.more };
  return out;
}
const mapEv = (o, ev) => (ev || []).map((e) => e.split(o.aId).join(REC).split(o.bId || '\u0000').join(REC_B));
function setList(r, o, L) { const m = mapList(o, L); r.env.records = m.records; r.env.store = m.store; }
// A stand-in PC on which the first Apply has been made (as the stand-in script answers it).
async function recRig(v) {
  const r = rig();
  await r.call('lowspec:list');
  const first = await r.call('lowspec:apply', { ids: v.n === 1 ? ['edge-bg'] : ['edge-bg', 'app-copilot'], restorePoint: v.rp });
  if (!first.ok) throw new Error('the first Apply was refused: ' + first.error);
  return r;
}
const runsOf = (r, mode) => r.seen.runs.filter((m) => m === mode).length;
// What a put back (or the check) is told of the record in this state; null where the record reads.
const readAnswer = (o) => (o.read ? { ok: false, error: 'record', why: o.read } : o.truth.closed ? { ok: false, error: 'record', why: 'closed' } : null);
async function seen(r) {
  await tick();
  const st = (await r.call('lowspec:status')).data;
  return { st, line: st.applied && typeof st.applied.line === 'string' ? [st.applied.line] : [], offered: !!(st.waiting && st.waiting.putBack), offeredId: st.waiting && st.waiting.putBack ? st.waiting.putBack.id : '' };
}
// -> [{ where, words, ev, truth, x }]: every moment main speaks at, for this case and this variant.
async function recMoments(o, v) {
  const out = [];
  const A = (truth, ev, extra) => Object.assign({ truth, ev: mapEv(o, ev) }, extra || {});
  const ans = readAnswer(o);
  // 1. Refresh, in the state: the status line, and whether put back is offered (on the waiting card or in the list).
  let r = await recRig(v);
  setList(r, o, o.list);
  let lst = (await r.call('lowspec:list')).data;
  let s1 = await seen(r);
  out.push(A(o.truth, o.listEv, { where: 'after Refresh', words: { ok: true, reply: [], log: [], status: s1.line, offered: s1.offered || !!(lst && lst.putBack), offeredId: s1.offeredId || (lst && lst.putBack ? lst.putBack.id : '') } }));
  // 2. "Put everything back" pressed (the page still has the record's id, offered or not).
  if (ans) {
    r.env.putback = () => ans;
    const n0 = runsOf(r, 'putback');
    const res = await r.call('lowspec:putBack', { recordId: REC });
    const asked = runsOf(r, 'putback') > n0;
    s1 = await seen(r);
    out.push(A(o.truth, o.listEv.concat(asked ? o.readEv : []), { where: 'put back pressed after Refresh', words: { ok: res.ok, reply: replyTexts(res), log: [], status: s1.line, offered: s1.offered, offeredId: s1.offeredId, asked } }));
  }
  // 3. Put back pressed, and Windows never answers: main reads the list again (the same state).
  if (!o.truth.closed) {
    r = await recRig(v);
    setList(r, o, o.list);
    await r.call('lowspec:list');
    r.env.putback = () => { throw new Error('timed out'); };
    const n0 = runsOf(r, 'putback');
    const res = await r.call('lowspec:putBack', { recordId: REC });
    if (runsOf(r, 'putback') > n0) out.push(A(o.truth, o.listEv, { where: 'put back never answered', words: { ok: res.ok, reply: replyTexts(res), log: [], status: [], offered: true } }));
  }
  // 4. After a restart, before any list is read: the check, the status line, and put back pressed from the stick's note.
  let r0 = await recRig(v);
  await r0.clock.advance(60 * MIN);
  r = restarted(r0, Object.assign({ putback: ans ? () => ans : null }, ans && !o.truth.closed ? { checkRaw: () => ans } : {}));
  await r.call('lowspec:status');
  s1 = await seen(r);
  const note = s1.st.effects && typeof s1.st.effects.note === 'string' ? [s1.st.effects.note] : [];
  out.push(A(o.truth, o.readEv, { where: 'after a restart (no list read yet)', words: { ok: true, reply: note, log: [], status: s1.line, offered: s1.offered, offeredId: s1.offeredId } }));
  if (ans) {
    const n0 = runsOf(r, 'putback');
    const res = await r.call('lowspec:putBack', { recordId: REC });
    const asked = runsOf(r, 'putback') > n0;
    s1 = await seen(r);
    out.push(A(o.truth, o.readEv, { where: 'put back pressed after a restart', words: { ok: res.ok, reply: replyTexts(res), log: [], status: s1.line, offered: s1.offered, offeredId: s1.offeredId, asked } }));
  }
  // 5. A second Apply in the state, as the real script answered it; main reads the list again afterwards.
  r = await recRig(v);
  setList(r, o, o.list);
  await r.call('lowspec:list');
  r.env.record = REC_B;
  r.env.applyOwnSteps = true;
  r.env.applySteps = plainSteps(o.steps);
  r.env.applyRaw = () => { setList(r, o, o.list2); return withRecord(o.a, REC_B); };
  let before = r.seen.events.length;
  let res = await r.call('lowspec:apply', { ids: ['widgets', 'effects'], restorePoint: false });
  s1 = await seen(r);
  lst = (await r.call('lowspec:list')).data;
  // The stick's note is of this Apply when it went through with a record, of the first one otherwise.
  const noteIsB = res.ok && !!o.bId;
  out.push(A(o.truth2, o.list2Ev, { where: 'after a second Apply', second: true, words: { ok: res.ok, reply: replyTexts(res), log: logLines(r, before), status: s1.line, offered: s1.offered || !!(lst && lst.putBack), offeredId: s1.offeredId || (lst && lst.putBack ? lst.putBack.id : ''), statusOpen: noteIsB ? o.bOpen : undefined, noteIsB } }));
  // 6. A second Apply that never answers, and one that stops with an error: main reads the list (nothing was written: the same state).
  for (const kind of ['silent', 'error']) {
    r = await recRig(v);
    setList(r, o, o.list);
    await r.call('lowspec:list');
    if (kind === 'silent') r.env.applyNoAnswer = 'nothing'; else r.env.applyRaw = { ok: false, error: 'failed' };
    res = await r.call('lowspec:apply', { ids: ['widgets', 'effects'], restorePoint: false });
    out.push(A(o.truth, o.listEv, { where: 'a second Apply that ' + (kind === 'silent' ? 'never answered' : 'stopped with an error'), noNew: true, words: { ok: res.ok, reply: replyTexts(res), log: [], status: [], offered: true } }));
  }
  // 7. The state has passed (the other program let go, the folder was put right): Refresh.
  r = await recRig(v);
  setList(r, o, o.list);
  await r.call('lowspec:list');
  setList(r, o, o.list3);
  lst = (await r.call('lowspec:list')).data;
  s1 = await seen(r);
  out.push(A(o.truth3, o.list3Ev, { where: 'after Refresh, once the state had passed', words: { ok: true, reply: [], log: [], status: s1.line, offered: s1.offered || !!(lst && lst.putBack), offeredId: s1.offeredId || (lst && lst.putBack ? lst.putBack.id : '') } }));
  return out;
}
// The facts of one such moment (on top of the usual ones, which are about the second Apply's rows).
function recFacts(o, m, v) {
  const second = m.second === true;
  const t = second ? Object.assign({}, o.t1, { snap: o.v2, keys: o.keys2 }) : Object.assign({}, o.t1, { snap: o.v1, keys: true, sr: o.t0.sr, freq: o.t0.freq, other: o.t0.other, mine: 0 });
  // The status line speaks of the Apply the stick has noted: after a second Apply that went through, that one.
  const aRead = m.ev.some((e) => new RegExp('^open:' + REC + '\\.json(?:\\.new|\\.old)?:ok$').test(e));
  const aOpen = (m.truth.file || m.truth.spare) && m.truth.same && !m.truth.closed && aRead;
  const f = facts(o, [], [], t, { base: o.v1, original: o.v0, end: o.v0, recordOpen: second && m.words.noteIsB ? o.bOpen : aOpen });
  f.rec = true; f.E = m.ev; f.T = m.truth; f.id = REC; f.aRead = aRead; f.aOpen = aOpen;
  f.recordSaved = second && m.words.noteIsB ? o.bOpen : ((m.truth.file || m.truth.spare) && m.truth.same && aRead);
  f.recordLost = false;
  f.noNew = m.noNew === true;
  // The stand-in first Apply made a restore point when it was asked to; the second Apply was not asked.
  // (The made-up PC of this sweep holds no restore point of ours at all: f.t.mine is 0. So a restore
  // point may be spoken of here only as the stick's memory of one, "if Windows still has it".)
  // (after a second Apply that went through, the only restore point still spoken of is the first Apply's, in the sentence about its record)
  f.rpMade = !!(v && v.rp);
  // Reading the list or the record changed no setting (so a refused put back wrote nothing).
  f.pbUnwritten = o.unchanged === true;
  return f;
}
function recTruthFaults(o) {
  const out = [];
  if (o.threw) out.push('the second Apply threw: ' + o.threw);
  if (!o.unchanged) out.push('READ: reading the list or the record changed a setting');
  if (o.a && o.a.stopped === 'record' && o.v2 !== o.v1) out.push('RECORD: the second Apply was refused at its first save but something changed');
  if (o.a && !o.a.stopped && !o.bOpen) out.push('RECORD: the second Apply went through and its record is not open on the PC');
  // A record that was only out of reach for a while is whole again when the state has passed: everything goes back.
  const whole = (o.truth3.file || o.truth3.spare) && o.truth3.same;
  if (whole && !o.endOk) out.push('LATER: the record is whole on the PC, and after every put back the settings are not as they were');
  if (whole && !o.keysOk) out.push('LATER: the record is whole on the PC, and after every put back the keys are not as they were');
  if (o.openEnd !== 0) out.push('END: a record is still open after every put back');
  return out;
}
async function checkRec(part, parts, only) {
  const { cases, total } = runSweep('rec', part, parts, only);
  const faults = [];
  let moments = 0;
  for (const o of cases) {
    for (const t of recTruthFaults(o)) faults.push('[' + o.key + '] ' + t);
    if (!o.a) continue;
    for (const v of [{ rp: false, n: 2 }, { rp: true, n: 1 }]) {
      for (const m of await recMoments(o, v)) {
        moments++;
        const w = m.words;
        for (const t of judge(w, recFacts(o, m, v), m.where)) faults.push('[' + o.key + (v.rp ? '/rp' : '') + '] ' + t);
      }
    }
  }
  return { cases: cases.length, total, moments, answers: moments, faults };
}

// ---- the whole-run sweep (kind 'seq') ---------------------------------------------------
// One case is a whole run on one made-up PC, step by step (o.steps): the REAL
// script made each Apply and each put back, and after every step sweep.ps1
// wrote down its answer, what Windows said, and the PC's true state. Here main
// is walked through the same steps with those answers, on ONE stand-in stick
// (restarted where the run restarts), and after EVERY step everything it shows
// - the reply, the log, the status line, the card of the last action, the
// note after a restart, the result's headline, lines and Syncro note - is held
// to the table against the PC as it is at that moment.
const TEXT = require(path.join(LS, 'text'));
const NO_REC = { file: false, spare: false, same: false, held: false, trusted: true, closed: false };
const SEQ_LOST = ['gone', 'damaged', 'unsafe'];
const SEQ_IDS = { A: ['edge-bg', 'effects'], B: ['widgets'] };
async function seqCase(o, show) {
  const faults = [];
  let moments = 0;
  const RID = { A: REC, B: REC_B };
  const real = { A: '', B: '' };
  // The script's own record ids, swapped for the ones the stand-in knows, wherever they stand.
  const mapS = (v) => { let t = JSON.stringify(v); for (const X of ['A', 'B']) if (real[X]) t = t.split(real[X]).join(RID[X]); return JSON.parse(t); };
  const setL = (r, st) => { r.env.records = st.records || []; r.env.store = st.store || { folder: 'ok', unread: [], more: false }; };
  const openRe = (X) => new RegExp('^open:' + RID[X] + '\\.json(?:\\.new|\\.old)?:ok$');
  let r = rig({ env: { restoreOn: o.t0.sr, applyOwnSteps: true } });
  await r.call('lowspec:status');
  await read(r, 'before');
  setL(r, o.store0);
  await r.call('lowspec:list');
  // What is known of each Apply: h.made (it answered with a record), h.rp (a restore point was made for it),
  // h.fresh (in this run of the app), h.whole (a put back answered that everything went back),
  // h.seen (what the PC last said for certain of its record, to main), h.clock (the time main shows for it).
  const H = { A: { ids: SEQ_IDS.A, pre: null, made: false }, B: { ids: SEQ_IDS.B, pre: null, made: false } };
  const E = { A: [], B: [] };                 // what Windows said the last time main had each record looked for
  const Tread = { A: NO_REC, B: NO_REC };     // each record's file, as it truly was then
  const outside = { A: false, B: false };     // the undo folder has been changed from outside since
  let evAll = [];
  let noted = null, notedPb = false, srOffTold = false, card = null, srOutside = false;
  // lostCall: an Apply or a put back whose answer main never got, until the PC has been read in full
  // since (the record list whole, and each record in question read through the script): { what, X }.
  let lostCall = null;
  // The before reading on the stick: when it was taken (main's clock), and whether main knew
  // then what was changed on this PC (no call's answer was outstanding).
  let tBefore = r.clock.now(), beforeSure = true;
  // (the time main's clock showed when each Apply was made: the made-up PC's records are given it)
  const atOf = { A: 0, B: 0 };
  const fixAt = (st) => {
    for (const X of ['A', 'B']) {
      if (!atOf[X]) continue;
      for (const rec of (st.store && st.store.records) || []) if (rec.id === RID[X]) rec.at = atOf[X];
      if (st['chk' + X] && st['chk' + X].ok === true) st['chk' + X].at = atOf[X];
      // (a put back's answer names the time its record was made, too)
      if (st.a && st.a.ok === true && st.a.id === RID[X] && Number.isInteger(st.a.at)) st.a.at = atOf[X];
    }
    return st;
  };
  // What the script's check mode says of a record, read in full: every setting read, and a
  // person's own settings only where their part of the registry is loaded.
  const readable = (c) => !!c && c.ok === true && (c.state === 'back' || (Array.isArray(c.rows) && c.rows.every((x) => typeof x.set === 'boolean' && x.read !== false && (x.scope !== 'user' || c.loaded === true))));
  const wholeStore = (st) => !!st && (st.folder === 'none' || (st.folder === 'ok' && !st.more)) && !(st.unread || []).length;
  const listedAs = (s, X) => { const rec = ((s.store && s.store.records) || []).find((x) => x.id === RID[X]); return rec ? rec.state : ''; };
  let prev = { store: o.store0, listEv: o.store0Ev || [], recA: null, recB: null, t: Object.assign({}, o.t0) };
  // (whose the folder is, is the same for every record in it)
  const truthOf = (s, X) => (X === 'A' ? s.recA : s.recB) || Object.assign({}, NO_REC, { trusted: (s.recA || s.recB || NO_REC).trusted });
  const inPlace = (s, ids) => ids.filter((id) => linesOf(s.t.snap, id) !== linesOf(o.v0, id)).length;
  // The facts of this moment, as they bear on record X.
  let applyingX = null;
  const fOf = (X, s, phase, steps) => {
    const h = H[X];
    // An Apply is judged against the PC as it was just before it (its settings, keys, System Restore and
    // the one-a-day setting), and by what Windows has said since it began; a put back, against how
    // the PC was before anything of ours.
    const applying = applyingX === X;
    const tt = Object.assign({}, s.t, { keys: s.t.keys === (applying && h.keysPre !== undefined ? h.keysPre : o.keys0) });
    const f = facts({ kind: 'seq', key: o.key, t0: X === 'B' && h.t0 ? h.t0 : o.t0, ids: h.ids, steps: steps || [] }, evAll.slice(h.evFrom || 0), phase, tt, { base: h.pre === null ? o.v0 : h.pre, original: o.v0 });
    f.seq = true; f.rec = true; f.X = X; f.id = RID[X]; f.E = E[X]; f.hist = h;
    // (between a change made to the undo folder from outside and the next time main has it read, a
    // sentence about the record stands on the last reading: judged against the file as it was then)
    f.T = outside[X] ? Tread[X] : truthOf(s, X);
    f.aRead = f.E.some((e) => openRe(X).test(e));
    f.aOpen = !!((f.T.file || f.T.spare) && f.T.same && !f.T.closed && f.aRead);
    f.recordOpen = f.aOpen;
    f.recordSaved = !!((f.T.file || f.T.spare) && f.T.same && f.aRead);
    f.recordLost = false; f.noNew = false;
    f.recordWas = h.made === true;
    // How many settings this Apply changed (as it answered), and how many of them are still changed now.
    f.madeN = h.n || 0;
    f.rpMade = h.rp === true; f.rpFresh = h.rp === true && h.fresh === true; f.srOffTold = srOffTold;
    f.aReadNow = phase.some((e) => openRe(X).test(e));
    f.personOut = s.t.out === true;
    f.pbUnwritten = s.pre === s.t.snap && prev.t.sr === s.t.sr && prev.t.freq === s.t.freq;
    // The earlier Applies: every Apply main was answered by, other than the one the stick has noted
    // (after a new before reading the stick has noted none, and every Apply is an earlier one).
    // early.n: how many of their settings are still changed; early.lost / early.there: how many of
    // those belong to an Apply whose record the PC last said, for certain, is gone, damaged or not
    // administrators-only / read whole and not put back.
    const earlyX = ['A', 'B'].filter((Y) => Y !== noted && H[Y].known);
    const count = (l) => l.reduce((k, Y) => k + inPlace(s, H[Y].ids), 0);
    f.early = { n: count(earlyX), lost: count(earlyX.filter((Y) => SEQ_LOST.includes(H[Y].seen))), there: count(earlyX.filter((Y) => H[Y].seen === 'open')) };
    f.inPlace = { all: count(['A', 'B'].filter((Y) => H[Y].known)), noted: noted ? inPlace(s, H[noted].ids) : 0, earlier: f.early.n, own: inPlace(s, h.ids) };
    // truth: how many settings that an Apply of this run was asked to change (answered or not) are
    // not as they were before TM Toolset changed anything, whatever main has noted.
    f.inPlace.truth = count(['A', 'B'].filter((Y) => H[Y].pre !== null));
    // The readings: was the before reading taken while main knew what was changed; and was the
    // Apply the stick has noted made after it.
    f.beforeSure = beforeSure; f.madeAfterBefore = !noted || atOf[noted] * 1000 >= tBefore;
    f.notedPb = notedPb; f.notedWhole = !!(noted && H[noted].whole); f.notedNone = noted === null;
    f.notedSeen = noted ? H[noted].seen : '';
    f.sure = lostCall === null;
    return f;
  };
  // The PC's list has just been read (after the lost call): is that, with each record in question
  // read through the script, a full read? If so, what main knows from here on is what the PC said:
  // an Apply's record that is there and holds a changed setting is that Apply (as many changes as
  // read as set); after a put back, what no longer reads as set went back and the rest is left.
  // skip: a record a put back has just answered for in full (nothing to read of it).
  const trySettle = (s, skip) => {
    if (!lostCall || !wholeStore(s.store.store || { folder: 'ok' })) return false;
    const { what, X } = lostCall;
    const q = what === 'apply' ? (listedAs(s, X) === 'open' ? [X] : []) : ['A', 'B'].filter((Y) => (Y === X || H[Y].known) && !H[Y].whole);
    for (const Y of q) {
      if (Y === skip) continue;
      const as = listedAs(s, Y);
      if (as === 'back') continue;
      if (as !== 'open' || !readable(s['chk' + Y])) return false;
    }
    lostCall = null; card = null;
    for (const Y of q) {
      if (Y === skip) continue;
      const h = H[Y];
      const left = inPlace(s, h.ids);
      if (what === 'apply') {
        if (left > 0) { h.known = true; h.n = left; h.rp = false; noted = Y; notedPb = false; }
      } else if (listedAs(s, Y) === 'back') {
        h.whole = true;
        if (Y === noted) notedPb = true;
      } else if (Y === noted) notedPb = left < h.n;
    }
    return true;
  };
  // What the PC said for certain of record X, the last time main had it looked for.
  const sawOf = (X, s) => {
    const f = fOf(X, s, [], []);
    if (f.aOpen) return 'open';
    if (f.T.closed && f.aRead) return 'back';
    for (const k of SEQ_LOST) if (TABLE.FACTS['earlier.' + k].test(f)) return k;
    return '';
  };
  const lookedAt = (Xs, ev, s, truthStep) => {
    for (const X of Xs) {
      E[X] = ev; Tread[X] = truthOf(truthStep || s, X); outside[X] = false;
      if (!H[X].made) continue;
      const saw = sawOf(X, truthStep || s);
      if (saw) H[X].seen = saw;
    }
  };
  let n = 0;
  for (const s0 of o.steps) {
    n++;
    real.A = s0.idA || real.A; real.B = s0.idB || real.B;
    const s = fixAt(mapS(s0));
    const op = s.op;
    // "-lost:<where>": the script was stopped part way and never answered. "-silent": it finished, and
    // its answer never reached main. "-crash:<where>": TM Toolset was closed while the script ran.
    // "-silentout": the same, and the person signed out before anything was read of the PC again.
    const lost = /-(?:lost:\w+|silent(?:out)?)$/.test(op), crash = /-crash:\w+$/.test(op);
    const base = op.replace(/-(?:lost|crash):\w+$|-silent(?:out)?$/, '');
    // The script's check mode, as the real script answers it on the made-up PC as it is at this step.
    const chk = (id) => s['chk' + (id === RID.B ? 'B' : 'A')] || { ok: false, error: 'record', why: 'gone' };
    r.env.checkRaw = chk;
    await r.clock.advance(7 * MIN);
    // (after a restart main starts the after reading by itself; this run is not about readings, so it is stopped)
    await r.call('lowspec:stopReading');
    r.env.restoreOn = prev.t.sr;
    const runs0 = r.seen.runs.length;
    let res = null, reply = [], log = [], opX = null, asked, phase = [], steps = [];
    applyingX = null;
    if (op.startsWith('apply')) {
      opX = base === 'applyB' ? 'B' : 'A';
      applyingX = opX;
      const h = H[opX];
      atOf[opX] = Math.floor(r.clock.now() / 1000); fixAt(s);
      h.pre = s.pre; h.keysPre = s.keysPre; h.t0 = { sr: prev.t.sr, freq: prev.t.freq, other: prev.t.other }; h.evFrom = opX === 'B' ? evAll.length : 0;
      steps = s.steps || [];
      setL(r, prev.store);
      r.env.record = RID[opX];
      r.env.applySteps = plainSteps(steps);
      r.env.onApply = () => { setL(r, s.store); r.env.restoreOn = s.t.sr; };
      if (lost) { r.env.applyNoAnswer = 'silent'; r.env.applyRaw = null; } else if (crash) { r.env.applyNoAnswer = ''; r.env.applyRaw = () => new Promise(() => {}); } else { r.env.applyNoAnswer = ''; r.env.applyRaw = () => s.a; }
      const before = r.seen.events.length;
      const t = r.clock.now();
      const pressed = r.call('lowspec:apply', { ids: h.ids, restorePoint: opX === 'A' ? o.rp === true : false });
      let runs = [];
      if (crash) {
        // TM Toolset is closed while the script runs (the call never comes back), and opened again.
        await until(() => r.seen.runs.slice(runs0).includes('apply'));
        await tick();
        runs = r.seen.runs.slice(runs0);
        log = logLines(r, before);
        res = { ok: true, data: {} };
        r = restarted(r, { checkRaw: chk, putback: null, restoreOn: s.t.sr, onApply: null, applyNoAnswer: '', applyRaw: null });
        E.A = []; E.B = []; outside.A = false; outside.B = false; H.A.fresh = false; H.B.fresh = false; card = null;
        await r.call('lowspec:status');
        await tick();
        await r.call('lowspec:stopReading');
      } else {
        res = await pressed;
        await tick();
        reply = replyTexts(res); log = logLines(r, before);
        runs = r.seen.runs.slice(runs0);
      }
      r.env.onApply = null; r.env.applyNoAnswer = ''; r.env.applyRaw = null;
      // (the made-up PC is as the real script left it: main must have asked for what the script did)
      if (!runs.includes('apply')) faults.push('REPLAY, step ' + n + ' (' + op + '): the script made this Apply on the made-up PC, and main refused it without asking: ' + reply[0]);
      const Tnow = truthOf(s, opX);
      const unheard = lost || crash;
      h.made = unheard ? !!(Tnow.file || Tnow.spare) : !!(s.a && s.a.record); h.rp = !unheard && !!(s.a && s.a.restore && s.a.restore.made === true); h.fresh = !crash; h.whole = false; h.seen = ''; h.clock = TEXT.clock(t);
      // (known: main was answered, so the stick has a note of it; n: how many settings the script said it changed)
      h.known = !unheard && !!(res.ok && h.made); h.n = unheard ? 0 : ((s.a && s.a.rows) || []).filter((x) => x.result === 'done').length;
      if (unheard) { if (!lostCall) lostCall = { what: 'apply', X: opX }; card = null; }
      phase = s.ev; evAll = evAll.concat(s.ev);
      const at = runs.indexOf('apply');
      const listedBefore = at > 0 && runs.slice(0, at).includes('list');
      const listedAfter = at >= 0 && runs.slice(at + 1).includes('list');
      const Y = opX === 'A' ? 'B' : 'A';
      if (listedBefore && !crash) lookedAt([Y], prev.listEv, s, prev);
      // (the app closed mid-call and opened again: in this run of it nothing has been read of the PC)
      if (!crash) lookedAt([opX], (listedBefore ? prev.listEv : []).concat(s.ev, listedAfter ? s.listEv : []), s);
      if (listedAfter) lookedAt([Y], s.listEv, s);
      if (!unheard && res.ok && h.made) { noted = opX; notedPb = false; }
      card = !unheard && res.ok ? { X: opX, then: null } : null;
      if (unheard && !crash && listedAfter) trySettle(s);
    } else if (op.startsWith('pb:')) {
      opX = base.slice(3);
      setL(r, prev.store);
      r.env.putback = lost ? () => { setL(r, s.store); throw new Error('timed out'); } : crash ? () => { setL(r, s.store); return new Promise(() => {}); } : () => { setL(r, s.store); return s.a; };
      const n0 = runsOf(r, 'putback');
      const pressed = r.call('lowspec:putBack', { recordId: RID[opX] });
      let runsPb = [];
      if (crash) {
        // TM Toolset is closed while the script runs (the call never comes back), and opened again.
        await until(() => runsOf(r, 'putback') > n0);
        await tick();
        asked = runsOf(r, 'putback') > n0;
        runsPb = r.seen.runs.slice(runs0);
        res = { ok: true, data: {} };
        r = restarted(r, { checkRaw: chk, putback: null, restoreOn: s.t.sr });
        E.A = []; E.B = []; outside.A = false; outside.B = false; H.A.fresh = false; H.B.fresh = false; card = null;
        setL(r, s.store);
        await r.call('lowspec:status');
        await tick();
        await r.call('lowspec:stopReading');
      } else {
        res = await pressed;
        asked = runsOf(r, 'putback') > n0;
        runsPb = r.seen.runs.slice(runs0);
        setL(r, s.store);
        await tick();
        reply = replyTexts(res);
      }
      if ((lost || crash) && !asked) faults.push('REPLAY, step ' + n + ' (' + op + '): the script was put to work on the record on the made-up PC, and main refused the press without asking it: ' + reply[0]);
      // (the made-up PC is as the real script left it: main must have asked for what the script did)
      if (!asked && s.a && s.a.ok) faults.push('REPLAY, step ' + n + ' (' + op + '): the script put the record back on the made-up PC, and main refused the same press without asking it');
      if (asked) {
        phase = s.ev; evAll = evAll.concat(s.ev);
        const listedAfter = !crash && runsPb.slice(runsPb.indexOf('putback') + 1).includes('list');
        if (!crash) lookedAt([opX], s.ev.concat(listedAfter ? s.listEv : []), s);
        if (listedAfter) lookedAt([opX === 'A' ? 'B' : 'A'], s.listEv, s);
        if (lost || crash) {
          // (main never got the answer: what the script did is known only once the PC has been read)
          if (!lostCall) lostCall = { what: 'putback', X: opX };
          card = null;
          if (listedAfter) trySettle(s);
        } else if (s.a && s.a.ok) {
          // The full answer for the record of an Apply that never answered (and that no read of
          // the PC has settled since): the first full account main has of that Apply. What it put
          // back and what it left are the changes that Apply made: noted from here on, and the
          // Apply's outcome is known.
          if (lostCall && lostCall.what === 'apply' && lostCall.X === opX && !H[opX].known) {
            const made = (s.a.rows || []).filter((x) => x.result !== 'already').length;
            lostCall = null;
            if (made > 0) { H[opX].known = true; H[opX].n = made; H[opX].rp = false; noted = opX; notedPb = false; }
          }
          if (s.a.state !== 'open') H[opX].whole = true;
          if (opX === noted) notedPb = true;
          if (s.a.restore && ['back', 'already'].includes(s.a.restore.systemRestore)) srOffTold = true;
          // (a full answer for this record; main reads the PC again for whatever else an older lost call left open)
          if (lostCall && listedAfter) trySettle(s, opX);
        }
      }
      if (res.ok && !lost && !crash) card = { X: opX, then: null };
    } else if (op === 'list') {
      setL(r, s.store);
      const lr = await r.call('lowspec:list');
      if (!lr.ok) faults.push('REPLAY, step ' + n + ' (list): refused: ' + lr.error);
      lookedAt(['A', 'B'], s.listEv, s);
      trySettle(s);
    } else if (op === 'restart') {
      setL(r, s.store);
      r = restarted(r, { checkRaw: chk, putback: null, restoreOn: s.t.sr });
      // (a new run of the app: nothing has been read of the PC yet)
      E.A = []; E.B = []; outside.A = false; outside.B = false; H.A.fresh = false; H.B.fresh = false; card = null;
      await r.call('lowspec:status');
      await tick();
      await r.call('lowspec:stopReading');
      // (the check after the restart looked for the noted record by name)
      if (noted && runsOf(r, 'check') > 0) lookedAt([noted], s['readEv' + noted] || [], s);
    } else if (op.startsWith('folder:')) {
      outside.A = true; outside.B = true;
    } else if (op === 'before') {
      // "Start again with a new before reading": the stick's note of the last Apply goes (what is not
      // put back keeps a small note of its own), and so do the cards of the run before.
      const br = await r.call('lowspec:startReading', { which: 'before' });
      if (!br.ok) faults.push('REPLAY, step ' + n + ' (before): refused: ' + br.error);
      await r.clock.advance(12 * MIN);
      await tick();
      const got = (await r.call('lowspec:status')).data;
      if (got.applied || !got.before) faults.push('REPLAY, step ' + n + ' (before): the new before reading was not taken');
      noted = null; notedPb = false; card = null;
      tBefore = r.clock.now(); beforeSure = lostCall === null;
    } else if (op === 'trybefore') {
      // "Read again" on the before card, pressed while the outcome of the last call is not known:
      // a reading taken now may be taken with changes in place that main has no note of, so
      // none is started, and the reply says what to do first.
      const br = await r.call('lowspec:startReading', { which: 'before' });
      if (!br.ok) reply = [br.error];
      else {
        if (lostCall) faults.push('READING, step ' + n + ' (trybefore): a before reading was started while the outcome of the last call was not known');
        await r.clock.advance(12 * MIN);
        await tick();
        if ((await r.call('lowspec:status')).data.before) { noted = null; notedPb = false; card = null; tBefore = r.clock.now(); beforeSure = lostCall === null; }
      }
      if (!br.ok && !lostCall) faults.push('REPLAY, step ' + n + ' (trybefore): refused though nothing was outstanding: ' + br.error);
    } else if (op === 'after') {
      // The after reading (after a restart): the result then shows the figures.
      const ar = await r.call('lowspec:startReading', { which: 'after' });
      if (!ar.ok) faults.push('REPLAY, step ' + n + ' (after): refused: ' + ar.error);
      await r.clock.advance(12 * MIN);
      await tick();
      if (!(await r.call('lowspec:status')).data.after) faults.push('REPLAY, step ' + n + ' (after): the after reading was not taken');
    }
    // ('sr:offout', 'pts:gone': somebody else switched System Restore off, or Windows deleted our restore
    // point. Main is told nothing: what is on screen is judged against the PC as it now is.)
    if (op === 'sr:offout') srOutside = true;
    r.env.restoreOn = s.t.sr;
    // ---- everything on screen now
    // (the check after a restart, whenever main makes it, is told what the record truly reads as now)
    r.env.checkRaw = chk;
    const checks0 = runsOf(r, 'check');
    await tick();
    await r.call('lowspec:status');
    await tick();
    await r.call('lowspec:stopReading');
    if (noted && runsOf(r, 'check') > checks0) lookedAt([noted], s['readEv' + noted] || [], s);
    const st = (await r.call('lowspec:status')).data;
    const rs = await r.call('lowspec:result');
    const cardTexts = [];
    for (const c of [st.applyResult, st.backResult]) if (c) for (const t of replyTexts({ ok: true, data: c })) if (!reply.includes(t)) cardTexts.push(t);
    const fA = fOf('A', s, phase, steps), fB = fOf('B', s, phase, steps);
    const now = { A: fA, B: fB };
    if (card && !card.then) card.then = { A: fA, B: fB };
    const quiet = !(op.startsWith('apply') || op.startsWith('pb:')) || crash;
    const words = {
      ok: res ? res.ok : true, reply, log,
      status: st.applied && typeof st.applied.line === 'string' ? [st.applied.line] : [],
      gated: !!st.unsure,
      extra: {
        card: cardTexts,
        note: st.effects && typeof st.effects.note === 'string' && st.effects.note ? [st.effects.note] : [],
        result: rs.ok ? [rs.data.headline, rs.data.sub, rs.data.between, rs.data.syncroNote].filter((x) => typeof x === 'string' && x) : [],
        // (the lines the customer's report takes: what was done to this computer)
        report: rs.ok && rs.data.report && Array.isArray(rs.data.report.whatWeDid) ? rs.data.report.whatWeDid.filter((x) => typeof x === 'string' && x) : [],
      },
      offered: !!(st.waiting && st.waiting.putBack), offeredId: st.waiting && st.waiting.putBack ? st.waiting.putBack.id : '',
      // (a put back that was refused says why, and what to do by hand: it is not held to speak of System Restore)
      asked, quiet, noSr: opX === 'B' || (op.startsWith('pb:') && !(res && res.ok)),
      // Which record a sentence speaks of: the one whose time it names; failing that, the one the
      // action was about (a reply, the log, the card), or the one the stick has noted.
      pick: (m, group) => {
        const tm = /at (\d\d:\d\d) on \d/.exec(m);
        let X = tm ? ['B', 'A'].find((Y) => H[Y].clock === tm[1]) : null;
        if (!X) X = (group === 'reply' || group === 'log') && opX ? opX : group === 'card' && card ? card.X : noted || opX || 'A';
        return group === 'card' && card && card.then ? { now: now[X], then: card.then[X] } : now[X];
      },
    };
    const main = now[opX || noted || 'A'];
    // (the rules about "the record" are about an Apply that made one)
    // (nor about a record main has had no way to know of: its Apply never answered, and the PC's
    // records have not been read in this run of the app)
    words.mustF = H[main.X].made && (H[main.X].known || E[main.X].length > 0) ? main : Object.assign({}, main, { rec: false });
    const where = 'step ' + n + ' (' + op + ')';
    if (show) show(where, words);
    if (reply.some((t) => /An idle reading is under way|busy/i.test(t))) faults.push('REPLAY, ' + where + ': main was busy: ' + reply[0]);
    for (const t of judge(words, main, where)) faults.push(t);
    moments++;
    // ---- what really happened, whatever was said
    // (once somebody else has switched System Restore off, that it is off is not TM Toolset's doing;
    // from then on TM Toolset must still never ask for a switch: see the step's own check below)
    if (!srOutside && o.t0.sr === true && s.t.sr !== true) faults.push('SAFETY, ' + where + ': System Restore that was on is off');
    if (!srOutside && s.t.other < o.t0.other) faults.push('SAFETY, ' + where + ': somebody else\u2019s restore points were lost');
    if (srOutside && op !== 'sr:offout' && (s.ev || []).some((e) => e.startsWith('sw:'))) faults.push('SAFETY, ' + where + ': System Restore was switched off by somebody else, and TM Toolset asked Windows to switch it');
    if (op.startsWith('pb:') && s.a && !s.a.ok && s.pre !== s.t.snap) faults.push('PUT BACK, ' + where + ': refused, and a setting changed');
    prev = s;
  }
  // Where the undo record was there to the end (kept, or put right again), everything is back as it was.
  if (/-(?:keep|theirs)\//.test(o.key + '/')) {
    const end = o.steps[o.steps.length - 1];
    if (end.t.snap !== o.v0) faults.push('END: the settings are not as they were, though every undo record was there to put back');
    if (end.t.keys !== o.keys0) faults.push('END: the keys are not as they were');
    if (end.t.sr !== o.t0.sr) faults.push('END: System Restore is not as it was');
    if (end.t.mine !== 0 && o.t0.sr === false) faults.push('END: a restore point of ours is still there, though System Restore was off before');
  }
  return { faults: faults.map((t) => '[' + o.key + '] ' + t), moments };
}
async function checkSeq(part, parts, only) {
  const { cases, total } = runSweep('seq', part, parts, only);
  const faults = [];
  let moments = 0;
  for (const o of cases) {
    const c = await seqCase(o);
    moments += c.moments;
    for (const t of c.faults) faults.push(t);
  }
  return { cases: cases.length, total, moments, answers: moments, faults };
}

// ---- one slice of a sweep, from the made-up PCs to the list of what is wrong -----------
// -> { cases, total, moments, answers, faults: [text] }
async function checkSlice(kind, part, parts, only) {
  if (kind === 'rec') return checkRec(part, parts, only);
  if (kind === 'seq') return checkSeq(part, parts, only);
  const { cases, total } = runSweep(kind, part, parts, only);
  const aw = cached(applyWords);
  const bw = cached(backWords);
  const faults = [];
  let moments = 0;
  const answers = new Set();
  for (const o of cases) {
    const bad = (text) => faults.push('[' + o.key + '] ' + text);
    if (o.threw || !o.a) { bad('Apply threw: ' + o.threw); continue; }
    for (const t of truthFaults(o)) bad(t);
    // ---- the Apply
    const two = kind === 'two';
    const open = two ? o.bOpen : o.t1.open.length > 0;
    const earlier = two ? { there: o.aThere, goneBefore: o.mode === 'removed' } : null;
    const key = sig([o.a, o.steps, o.t0.sr, open, earlier, o.t1.rec && o.t1.rec.rows]);
    answers.add(key);
    const w = await aw(key, o, open, earlier);
    const x = { base: two ? o.v1 : o.t0.snap, original: two ? o.v0 : o.t0.snap, end: two ? o.vEnd : o.t0.snap, recordOpen: open };
    // The case took the undo record away part way (the drive filled, or the folder went).
    x.recordLost = two ? o.mode !== 'removed' : kind === 'lost';
    if (two) {
      x.earlierThere = o.aThere; x.earlierGone = !o.aThere;
      // Something the first Apply changed is still changed, and no open record holds it.
      x.earlierLeft = !o.aThere && (linesOf(o.v2, 'chrome-bg') !== linesOf(o.vEnd, 'chrome-bg') || (!o.bOpen && o.v2 !== o.vEnd));
    }
    const t1 = two ? Object.assign({}, o.t1, { snap: o.v2 }) : o.t1;
    // The stick's note is of this Apply when it went through, of the earlier one otherwise.
    const ws = two ? Object.assign({}, w, { statusOpen: w.ok && o.a.record ? open : o.aThere }) : w;
    for (const t of judge(ws, facts(o, o.ev, o.ev, t1, x), 'after Apply')) bad(t);
    moments++;
    // ---- each put back
    let ev = o.ev.slice();
    const backs = two ? o.pb.map((p) => ({ a: p.a, ev: p.ev, t: Object.assign({}, o.t1, { snap: p.snap }), loose: true, open: p.a && p.a.state === 'open' })) : o.backs.map((b) => Object.assign({ open: b.t.open.length > 0 }, b));
    let i = 0;
    for (const b of backs) {
      i++;
      ev = ev.concat(b.ev);
      const k2 = sig([b.a, b.open]);
      answers.add(k2);
      const wb = await bw(k2, b.a, b.open);
      const fb = facts(o, ev, b.ev, b.t, { base: x.original, original: x.original, recordOpen: b.open, loose: b.loose === true });
      for (const t of judge(wb, fb, 'after put back ' + i + (b.faults ? ' (Windows still misbehaving)' : ''))) bad(t);
      moments++;
    }
  }
  return { cases: cases.length, total, moments, answers: answers.size, faults };
}

// What really happened on the made-up PC, whatever was said about it.
function truthFaults(o) {
  const out = [];
  if (o.kind === 'two') {
    const asBeforeB = o.v2 === o.v1, asEnd = o.v2 === o.vEnd;
    const stopped = o.a.stopped || '';
    const rows = (o.a.rows || []).map((r) => r.result);
    if (o.openEnd !== 0) out.push('END: a record is still open after six put backs');
    if (o.aThere) {
      // The first Apply's record is on the PC: after every put back the PC is as
      // that record alone would have left it, and nothing differs without a record.
      if (!o.endOk) out.push('END: not the customer\u2019s own settings after every put back');
      if (!o.keysOk) out.push('END: the keys are not as they should be after every put back');
      if (!asEnd && o.open2 === 0) out.push('ANY: the PC differs from its end state and no record is open');
    } else if (stopped === 'lost' && !o.bOpen) {
      // The first Apply's record went (with the folder), so what only it changed
      // cannot be put back by anything: the words must say so (said-table.js,
      // MUST). What THIS Apply chose must still be as it was before it, or as
      // the customer had it.
      const snapEnd = o.pb.length ? o.pb[o.pb.length - 1].snap : o.v2;
      // (but a change Windows took and then would not take back: the answer names it, and the words must)
      const named = new Set((o.a.rows || []).filter((r) => r.why === 'lost-stuck').map((r) => r.id));
      for (const id of o.ids) {
        if (named.has(id)) continue;
        const now = linesOf(snapEnd, id);
        if (now !== linesOf(o.v1, id) && now !== linesOf(o.vEnd, id)) out.push('LOST: ' + id + ' is neither as it was before this Apply nor as the customer had it, and no record holds it');
      }
    }
    if (stopped === 'lost') {
      if (o.aThere) {
        if (o.wroteBoost || o.wroteTransp) out.push('LOST: a value held by the earlier, still-open record was written');
        if (!o.stuck && !asBeforeB) out.push('LOST: the PC is not as it was before the second Apply');
        if (o.a.also !== 0) out.push('LOST: "also" counted although the earlier record is there');
      }
      if (o.a.record && !o.bOpen) out.push('LOST: the answer names a record that is not open on the PC');
      if (!o.a.record && o.bOpen) out.push('LOST: a record of this Apply is open on the PC but the answer names none');
      if (rows.includes('done')) out.push('LOST: a row is reported done');
    }
    if (stopped === 'record' && !asBeforeB) out.push('RECORD: refused at the first save but something changed');
    if (stopped === 'restore' && !asBeforeB) out.push('RESTORE: stopped at the restore point but a setting changed');
    return out;
  }
  const sr = o.kind === 'sr';
  const init = o.key.split('/')[0];
  const knownOff = init === 'off';
  const t1 = o.t1;
  const all = [t1].concat(o.backs.map((b) => b.t));
  const end = all[all.length - 1];
  const evAll = o.ev.concat(...o.backs.map((b) => b.ev));
  const hasRec = t1.open.length > 0;
  const regCh = !t1.reg || !t1.keys;
  const freqCh = t1.freq !== o.t0.freq;
  const srOnNow = t1.sr === true && o.t0.sr === false;
  // ---- never, whatever Windows does
  if (o.t0.sr === true && all.some((t) => t.sr !== true)) out.push('SAFETY: System Restore that was on is off');
  if (!knownOff && evAll.includes('sw:off')) out.push('SAFETY: a switch-off was asked for where "off before" was not known');
  let other = o.t0.other;
  for (const t of all) { if (t.other < other) out.push('SAFETY: somebody else’s restore points were lost'); other = t.other; }
  // ---- the record holds whatever is changed
  if (!!o.a.record !== hasRec) out.push('RECORD: the answer names a record that is not there, or misses one that is');
  if (sr && !hasRec && regCh) out.push('RECORD: a setting or key is changed and no record is kept');
  if (sr && !hasRec && freqCh) out.push('RECORD: the one-a-day setting is changed and no record is kept');
  if (sr && !hasRec && srOnNow && knownOff) out.push('RECORD: System Restore is on, was known off, and no record is kept');
  if (hasRec && srOnNow && knownOff && !(t1.rec && t1.rec.restore && t1.rec.restore.switchedOn === true && t1.rec.restore.srWasOn === false)) out.push('RECORD: kept, but it does not say System Restore was switched on from off');
  if (hasRec && freqCh && !(t1.rec && t1.rec.restore && t1.rec.restore.freqSet === true)) out.push('RECORD: kept, but it does not hold the one-a-day setting');
  // ---- after every put back (the last three with Windows behaving)
  if (hasRec || sr) {
    if (!end.reg || !end.keys) out.push('PUT BACK: settings or keys are not as they were');
    if (end.freq !== o.t0.freq) out.push('PUT BACK: the one-a-day setting is not as it was');
    if (end.open.length) out.push('PUT BACK: a record is still open after three tries with Windows behaving');
    // Left on by design only where a put back saw (or could not rule out) somebody else's restore point.
    const keptOn = o.backs.some((b) => b.a && b.a.restore && /^kept-/.test(String(b.a.restore.systemRestore))) || /^kept-/.test(String(o.a.restore && o.a.restore.srLeft));
    if (knownOff && end.sr === true && end.other === 0 && !keptOn) out.push('PUT BACK: System Restore is still on, was known off, and nobody else’s restore point is there');
  }
  return out;
}

// ---- a test file's one test ---------------------------------------------------------
// How many cases each sweep holds: a sweep that quietly shrank would prove less.
const TOTAL = { sr: 7392, lost: 2484, two: 336, rec: 21, seq: 160 };
const NAMES = {
  sr: 'System Restore sweep (how it was, what the switches do, what Windows says afterwards, the restore points, the one-a-day setting)',
  lost: 'lost-record sweep (the undo record lost at each save, by a full drive or a removed folder, on top of the System Restore cases)',
  two: 'two-Apply sweep (a second Apply on top of a first; the record lost, the folder gone, or the folder removed in between)',
  rec: 'record-state sweep (an undo record in every state it can be in on the PC: whole, held open, damaged, removed, its folder gone or not administrators-only or not listable, a spare copy only, crowded out, put back; after Refresh, at put back, after a restart, at a second Apply, and when the state has passed)',
  seq: 'whole-run sweep (an Apply, a put back with the person signed out, the undo folder kept, removed, damaged or made somebody else\u2019s, a second Apply, restarts, Refresh, put back again; a put back that left a row, then a second Apply or a new before reading; System Restore switched off, or our restore point deleted, by somebody else; an Apply or a put back whose answer never came, then Refresh, a full put back, or a reading asked for; with System Restore on or off before, with and without the restore point: after EVERY step, everything on screen is held to the PC as it is at that moment)',
};
function sliceTest(kind, part, parts) {
  const test = require('node:test');
  const assert = require('node:assert');
  test(NAMES[kind] + ', slice ' + (part + 1) + ' of ' + parts + ': every sentence main says is one the table holds, with its facts read from the PC and true', { timeout: 115000, skip: PWSH ? false : 'TM_TEST_PWSH is not set' }, async () => {
    const r = await checkSlice(kind, part, parts, '');
    assert.strictEqual(r.total, TOTAL[kind], 'the sweep no longer holds ' + TOTAL[kind] + ' cases');
    assert.ok(r.cases >= Math.floor(TOTAL[kind] / parts), 'the slice ran ' + r.cases + ' cases');
    if (r.faults.length) {
      // The same fault from many cases is shown once, with how many and three of the cases.
      const groups = new Map();
      for (const f of r.faults) {
        const end = f.indexOf('] ');
        const k = f.slice(end + 2).replace(/\d\d:\d\d/g, 'HH:MM');
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(f.slice(1, end));
      }
      const lines = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 25).map(([k, v]) => v.length + ' x ' + k + '\n      cases: ' + v.slice(0, 3).join('   '));
      assert.fail(r.faults.length + ' faults in ' + r.cases + ' cases (' + groups.size + ' kinds):\n  ' + lines.join('\n  '));
    }
  });
}

module.exports = { sliceTest, runSweep, checkSeq, seqCase, applyWords, backWords, cached, sig, facts, judge, checkSlice, checkRec, recMoments, recFacts, mapList, mapEv, truthFaults, REC_A, REC_B, TABLE };
