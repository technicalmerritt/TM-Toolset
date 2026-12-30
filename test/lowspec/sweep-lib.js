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
const { SCRIPT, FAKE, PWSH } = require('./helpers');
const { rig, restarted, REC, MIN } = require('./ipc-rig');
const TABLE = require('./said-table');

const DRIVER = path.join(__dirname, 'sweep.ps1');
const REC_A = 'ls-20261228-090000-00aa';   // an earlier Apply's record (the two-Apply sweep)
const REC_B = 'ls-20261229-113000-0b0b';   // a second Apply's record (the record-state sweep)
const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((f) => setImmediate(f)); };

// The undo records are written with a flush to the disk each time (as on a real
// PC). On a memory-backed folder that costs nothing, and the sweep runs five
// times as fast: used when there is one, the usual temporary folder otherwise.
function workDir() {
  let base = os.tmpdir();
  try { fs.accessSync('/dev/shm', fs.constants.W_OK); if (fs.statSync('/dev/shm').isDirectory()) base = '/dev/shm'; } catch { /* the usual folder */ }
  return fs.mkdtempSync(path.join(base, 'tm-ls-sweep-'));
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
const logLines = (r, from) => r.seen.events.slice(from).filter((e) => e.payload && e.payload.type === 'apply' && e.payload.line).map((e) => e.payload.line.text);

// What the technician is shown for an Apply that the script answered with o.a:
// the reply (or the error), the log lines, and the line the status keeps.
// open: is a record of this Apply open on the PC afterwards (the truth).
// earlier: { there: bool } when an earlier Apply of this run is on the stick (the two-Apply sweep).
async function applyWords(o, open, earlier) {
  const r = rig({ env: { restoreOn: o.t0.sr } });
  let list = (await r.call('lowspec:list')).data;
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
  r.env.applySteps = (o.steps || []).filter((s) => s.c !== 'record');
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
  const f = Object.assign({ kind: o.kind, key: o.key, ev: evAll, phase, t0: o.t0, t }, x);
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
function judge(words, f, where) {
  const out = [];
  const all = [].concat(words.reply, words.log, words.status);
  // The line the status keeps speaks of the Apply the stick has noted, which
  // after a failed second Apply is the earlier one: its own record is what counts.
  const fStatus = words.statusOpen === undefined ? f : Object.assign({}, f, { recordOpen: words.statusOpen });
  for (const text of all) {
    let rest = text;
    const ff = words.status.includes(text) && !words.reply.includes(text) ? fStatus : f;
    for (const row of TABLE.SAID) {
      const re = new RegExp(row.re.source, row.re.flags.includes('g') ? row.re.flags : row.re.flags + 'g');
      if (!re.test(rest)) continue;
      rest = rest.replace(re, ' ');
      for (const need of row.needs) {
        const fact = TABLE.FACTS[need];
        if (!fact) { out.push(where + ': the table names a fact it does not define: ' + need); continue }
        if (!fact.test(ff)) out.push(where + ': said without ' + need + ' (' + fact.text + '): \u201c' + row.name + '\u201d');
      }
    }
    // Nothing on these subjects may be said that the table does not know.
    const left = TABLE.CLAIM.exec(rest);
    if (left) out.push(where + ': a sentence the table does not hold (\u201c' + left[0] + '\u201d): ' + rest.replace(/\s+/g, ' ').trim().slice(0, 300));
  }
  // What MUST be said.
  const joined = all.join(' \n ');
  for (const row of TABLE.MUST) {
    if (row.when(f, words) && !(row.re && row.re.test(row.where === 'reply' ? words.reply.join(' \n ') : joined))) out.push(where + ': not said: ' + row.name);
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
  return { st, line: st.applied && typeof st.applied.line === 'string' ? [st.applied.line] : [], offered: !!(st.waiting && st.waiting.putBack) };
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
  out.push(A(o.truth, o.listEv, { where: 'after Refresh', words: { ok: true, reply: [], log: [], status: s1.line, offered: s1.offered || !!(lst && lst.putBack) } }));
  // 2. "Put everything back" pressed (the page still has the record's id, offered or not).
  if (ans) {
    r.env.putback = () => ans;
    const n0 = runsOf(r, 'putback');
    const res = await r.call('lowspec:putBack', { recordId: REC });
    const asked = runsOf(r, 'putback') > n0;
    s1 = await seen(r);
    out.push(A(o.truth, o.listEv.concat(asked ? o.readEv : []), { where: 'put back pressed after Refresh', words: { ok: res.ok, reply: replyTexts(res), log: [], status: s1.line, offered: s1.offered, asked } }));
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
  out.push(A(o.truth, o.readEv, { where: 'after a restart (no list read yet)', words: { ok: true, reply: note, log: [], status: s1.line, offered: s1.offered } }));
  if (ans) {
    const n0 = runsOf(r, 'putback');
    const res = await r.call('lowspec:putBack', { recordId: REC });
    const asked = runsOf(r, 'putback') > n0;
    s1 = await seen(r);
    out.push(A(o.truth, o.readEv, { where: 'put back pressed after a restart', words: { ok: res.ok, reply: replyTexts(res), log: [], status: s1.line, offered: s1.offered, asked } }));
  }
  // 5. A second Apply in the state, as the real script answered it; main reads the list again afterwards.
  r = await recRig(v);
  setList(r, o, o.list);
  await r.call('lowspec:list');
  r.env.record = REC_B;
  r.env.applySteps = (o.steps || []).filter((x) => x.c !== 'record');
  r.env.applyRaw = () => { setList(r, o, o.list2); return withRecord(o.a, REC_B); };
  let before = r.seen.events.length;
  let res = await r.call('lowspec:apply', { ids: ['widgets', 'effects'], restorePoint: false });
  s1 = await seen(r);
  lst = (await r.call('lowspec:list')).data;
  // The stick's note is of this Apply when it went through with a record, of the first one otherwise.
  const noteIsB = res.ok && !!o.bId;
  out.push(A(o.truth2, o.list2Ev, { where: 'after a second Apply', second: true, words: { ok: res.ok, reply: replyTexts(res), log: logLines(r, before), status: s1.line, offered: s1.offered || !!(lst && lst.putBack), statusOpen: noteIsB ? o.bOpen : undefined, noteIsB } }));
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
  out.push(A(o.truth3, o.list3Ev, { where: 'after Refresh, once the state had passed', words: { ok: true, reply: [], log: [], status: s1.line, offered: s1.offered || !!(lst && lst.putBack) } }));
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
  f.rpMade = !!(v && v.rp) && !(second && m.words.noteIsB);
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

// ---- one slice of a sweep, from the made-up PCs to the list of what is wrong -----------
// -> { cases, total, moments, answers, faults: [text] }
async function checkSlice(kind, part, parts, only) {
  if (kind === 'rec') return checkRec(part, parts, only);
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
const TOTAL = { sr: 7392, lost: 2484, two: 336, rec: 21 };
const NAMES = {
  sr: 'System Restore sweep (how it was, what the switches do, what Windows says afterwards, the restore points, the one-a-day setting)',
  lost: 'lost-record sweep (the undo record lost at each save, by a full drive or a removed folder, on top of the System Restore cases)',
  two: 'two-Apply sweep (a second Apply on top of a first; the record lost, the folder gone, or the folder removed in between)',
  rec: 'record-state sweep (an undo record in every state it can be in on the PC: whole, held open, damaged, removed, its folder gone or not administrators-only or not listable, a spare copy only, crowded out, put back; after Refresh, at put back, after a restart, at a second Apply, and when the state has passed)',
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

module.exports = { sliceTest, runSweep, applyWords, backWords, cached, sig, facts, judge, checkSlice, checkRec, recMoments, recFacts, mapList, mapEv, truthFaults, REC_A, REC_B, TABLE };
