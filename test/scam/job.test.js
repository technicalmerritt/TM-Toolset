'use strict';

// Tests for src/main/scam/job.js: the job folder on the USB stick, the
// journal store, evidence and the job's state.
// Run with: node --test test/scam/
//
// Uses temporary folders for the "stick" and for the PC's "C:" drive, a
// settable clock and an fs stand-in that fails part-way through a write.
// Everything is made up: Sam Carter, DESKTOP-7Q2K, ticket 48213, .example
// names. This repository is public. Links here are Linux symbolic links;
// NTFS junctions are a bench item.


const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const J = require('../../src/main/scam/job.js');

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OTHER_SID = 'S-1-5-21-1111111111-2222222222-3333333333-1003';
const PC = 'DESKTOP-7Q2K';
const NAME = 'Sam Carter';
const T0 = '2026-12-20T10:15:00.000Z';
const CANARY_SUBDOMAIN = 'canary-shop-q7z';
const CANARY_TOKEN = 'T0KEN-canary-5f2e9a';

function tempRoots() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-job-'));
  const stick = path.join(base, 'stick', 'data');
  const pc = path.join(base, 'pc');
  fs.mkdirSync(stick, { recursive: true });
  fs.mkdirSync(path.join(pc, 'C'), { recursive: true });
  return { base, stick, pc, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

/** 'C:\\ProgramData\\x.log' -> <pc>/C/ProgramData/x.log */
const mapper = (pcRoot) => (winPath) => path.join(pcRoot, winPath.slice(0, 1).toUpperCase(), ...winPath.slice(3).split('\\'));

/** Put a file on the fake PC. Returns its real path. */
function pcFile(roots, winPath, content) {
  const p = mapper(roots.pc)(winPath);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function clock(start) {
  let t = Date.parse(start || T0);
  return {
    now: () => new Date(t).toISOString(),
    set: (iso) => { t = Date.parse(iso); },
    add: (ms) => { t += ms; },
  };
}

/**
 * An fs whose open/rename can be made to fail. hooks.open(p, flags) may return
 * { failAfter: bytes, code } to make writes on that handle fail once that many
 * bytes have been written (the bytes before it ARE written, as on a stick that
 * fills up). hooks.rename(from, to) may throw.
 */
function faultyFs(hooks) {
  const real = fs.promises;
  const h = hooks || {};
  const err = (code, msg) => Object.assign(new Error(msg || (code + ': C:\\Users\\Sam Carter\\secret path')), { code });
  const wrapHandle = (fh, plan) => {
    let written = 0;
    const room = (n) => Math.max(0, Math.min(n, plan.failAfter - written));
    return {
      fd: fh.fd,
      async write(buf, off, len, pos) {
        const n = room(len === undefined ? buf.length : len);
        if (n > 0) { await fh.write(buf, off || 0, n, pos); written += n; }
        if (n < (len === undefined ? buf.length : len)) throw err(plan.code || 'ENOSPC');
        return { bytesWritten: n, buffer: buf };
      },
      async writeFile(data) {
        const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        const n = room(b.length);
        if (n > 0) { await fh.write(b, 0, n); written += n; }
        if (n < b.length) throw err(plan.code || 'ENOSPC');
      },
      read: (...a) => fh.read(...a),
      stat: (...a) => fh.stat(...a),
      sync: () => fh.sync(),
      close: () => fh.close(),
    };
  };
  const promises = Object.assign({}, real, {
    async open(p, flags, mode) {
      const plan = h.open ? h.open(String(p), flags) : null;
      if (plan && plan.throw) throw err(plan.throw);
      const fh = await real.open(p, flags, mode);
      return plan && typeof plan.failAfter === 'number' ? wrapHandle(fh, plan) : fh;
    },
    async rename(from, to) {
      if (h.rename) h.rename(String(from), String(to));
      return real.rename(from, to);
    },
    async readFile(p, o) {
      if (h.readFile) h.readFile(String(p));
      return real.readFile(p, o);
    },
  });
  return Object.assign({}, fs, { promises, constants: fs.constants, _err: err });
}

function makeStore(roots, extra) {
  const c = (extra && extra.clock) || clock();
  let n = 0;
  const store = J.createStore(Object.assign({
    dataRoot: roots.stick,
    now: c.now,
    randomHex: (bytes) => (++n).toString(16).padStart(bytes * 2, '0').slice(-bytes * 2),
    // Since the fix-and-join step the token goes in `secrets` (always refused)
    // and the subdomain in `forbidden` (replaced in PC text, refused elsewhere).
    forbidden: () => [CANARY_SUBDOMAIN],
    secrets: () => [CANARY_TOKEN],
    fsPathOf: mapper(roots.pc),
  }, extra && extra.opts));
  return { store, clock: c };
}

const jobInput = (over) => Object.assign({ computerName: PC, profileSid: SID, profileName: NAME, sinceUtc: '2026-12-09T14:00:00Z', ticketNumber: 48213 }, over);

// Journal entries (sound under actions-schema.js).
const ACCOUNT = { sid: OTHER_SID, name: 'Support' };
const DONE = { status: 'done', error: null, differs: [] };
function entry(jobId, seq, phase, over) {
  return Object.assign({
    v: 1, jobId, seq, atUtc: T0, phase, intentSeq: null, actionId: 'disable-account', findingId: 'account:' + OTHER_SID,
    target: Object.assign({}, ACCOUNT), before: { enabled: true }, after: null, result: null, reverses: null, reason: null,
  }, over);
}
const decision = (jobId, seq, over) => entry(jobId, seq, 'decision', Object.assign({ actionId: 'leave', findingId: 'tool:teamviewer', target: null, before: null, reason: 'The customer uses it for work' }, over));

/** All file and folder names under dir (relative). */
function allNames(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      out.push(path.join(rel, n));
      const st = fs.lstatSync(p);
      if (st.isDirectory() && !st.isSymbolicLink()) walk(p, path.join(rel, n));
    }
  };
  walk(dir, '');
  return out;
}

const S = require('../../src/main/scam/schema.js');

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const A = require('../../src/main/scam/actions-schema.js');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const jobDirOf = (roots, jobId) => path.join(roots.stick, 'scam', jobId);
const tempsIn = (dir) => allNames(dir).filter((n) => /\.tmp$/.test(n));

async function newJob(t, extra) {
  const roots = tempRoots();
  t.after(roots.cleanup);
  const s = makeStore(roots, extra);
  const r = await s.store.createJob(jobInput());
  assert.equal(r.ok, true, r.error);
  return Object.assign({ roots, jobId: r.data.job.jobId, dir: jobDirOf(roots, r.data.job.jobId) }, s);
}

const SYNCRO_CHECK = (subdomain) => ({
  id: 'remote.syncro', status: 'ok', ms: 12, error: null, notes: [], coverageFrom: null,
  rows: [{ regView: '64', serviceNames: ['Syncro'], serviceRunning: true, hasUuid: true, shopSubdomain: subdomain, dates: [] }],
});
const EMPTY_CHECK = (id) => ({ id, status: 'empty', ms: 3, error: null, notes: [], coverageFrom: null, rows: [] });

// ---- creating and opening -------------------------------------------------------

test('createJob makes the contract layout, named by the job id only, sealed', async (t) => {
  const j = await newJob(t);
  assert.ok(A.isJobId(j.jobId));
  assert.equal(path.basename(j.dir), j.jobId);
  for (const n of ['job.json', 'seal.json', 'evidence', path.join('evidence', 'files'), 'report']) assert.ok(fs.existsSync(path.join(j.dir, n)), n);
  const job = JSON.parse(fs.readFileSync(path.join(j.dir, 'job.json'), 'utf8'));
  assert.deepEqual(A.validateJob(job), []);
  assert.equal(job.state, 'open');
  assert.equal(job.pcKey, A.pcKeyFor(PC, SID));
  // No customer name, PC name or ticket number in any file or folder NAME.
  for (const n of allNames(path.join(j.roots.stick, 'scam'))) {
    assert.ok(!/sam|carter|desktop|7q2k|48213/i.test(n), n);
  }
  const o = await j.store.openJob(j.jobId);
  assert.equal(o.ok, true, o.error);
  assert.deepEqual(o.data.warnings, []);
  assert.equal(o.data.journal.entries, 0);
});

test('createJob: bad input is refused, and a second open job for the same PC is refused', async (t) => {
  const j = await newJob(t);
  assert.equal((await j.store.createJob(jobInput({ profileSid: 'not a sid' }))).code, 'bad-input');
  assert.equal((await j.store.createJob(jobInput({ sinceUtc: 'yesterday' }))).code, 'bad-input');
  assert.equal((await j.store.createJob(null)).code, 'bad-input');
  const again = await j.store.createJob(jobInput());
  assert.equal(again.code, 'job-already-open');
  assert.equal(again.data.jobId, j.jobId);
  // A different PC may have its own job at the same time.
  const other = await j.store.createJob(jobInput({ computerName: 'LAPTOP-2B9X', profileSid: 'S-1-5-21-4444444444-5555555555-6666666666-1001' }));
  assert.equal(other.ok, true);
  // A job holding something that must never be written is refused before anything is made.
  const before = fs.readdirSync(path.join(j.roots.stick, 'scam')).length;
  const bad = await j.store.createJob(jobInput({ computerName: 'X-' + CANARY_SUBDOMAIN, profileSid: 'S-1-5-21-7-8-9-1001' }));
  assert.equal(bad.code, 'forbidden-content');
  assert.equal(fs.readdirSync(path.join(j.roots.stick, 'scam')).length, before);
});

test('openJob: an unknown job and a malformed id', async (t) => {
  const j = await newJob(t);
  assert.equal((await j.store.openJob('scam-20991231T000000Z-00000000')).code, 'job-not-found');
  assert.equal((await j.store.openJob('../../etc')).code, 'bad-input');
  assert.equal((await j.store.openJob('scam-20261220T101500Z-3FA9C2D1')).code, 'bad-input');
});

// ---- scans -------------------------------------------------------------------------

test('saveScan strips the Syncro subdomain, so it can never be written to the stick', async (t) => {
  const j = await newJob(t, { opts: { forbidden: () => [] } });   // even with no forbidden list, the field is stripped by name
  const nested = { id: 'remote.toollogs', status: 'ok', ms: 1, error: null, notes: [], coverageFrom: null, rows: [{ deep: [{ shopSubdomain: CANARY_SUBDOMAIN }] }] };
  const r = await j.store.saveScan(j.jobId, [SYNCRO_CHECK(CANARY_SUBDOMAIN), nested, EMPTY_CHECK('quick.processes')]);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.number, 1);
  const text = fs.readFileSync(path.join(j.dir, 'scan-001.json'), 'utf8');
  assert.ok(!text.includes(CANARY_SUBDOMAIN));
  assert.ok(!text.includes('shopSubdomain'));
  // Nothing anywhere in the job folder holds it.
  for (const n of allNames(j.dir)) {
    const p = path.join(j.dir, n);
    if (fs.lstatSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'utf8').includes(CANARY_SUBDOMAIN), n);
  }
  const back = await j.store.readScan(j.jobId, 1);
  assert.equal(back.ok, true);
  assert.equal(back.data.checks[0].rows[0].serviceRunning, true);
  assert.equal('shopSubdomain' in back.data.checks[0].rows[0], false);
});

test('saveScan replaces the subdomain in PC text, and refuses a scan that holds the token, writing nothing', async (t) => {
  const j = await newJob(t);
  // Changed in the fix-and-join step (review ADV2-06): refusing the whole scan
  // because PC text happens to hold the subdomain made that PC impossible to
  // check. The value is now replaced by "(removed)" and never written; the
  // token is still refused outright.
  const sneaky = EMPTY_CHECK('quick.processes');
  sneaky.notes = ['agent reports to ' + CANARY_SUBDOMAIN.toUpperCase() + '.syncromsp.example'];
  const r = await j.store.saveScan(j.jobId, [sneaky]);
  assert.equal(r.ok, true, r.error);
  const written = fs.readFileSync(path.join(j.dir, 'scan-001.json'), 'utf8');
  assert.ok(!written.toLowerCase().includes(CANARY_SUBDOMAIN.toLowerCase()));
  assert.ok(written.includes('agent reports to (removed).syncromsp.example'));
  assert.equal((await j.store.openJob(j.jobId)).data.job.scans, 1);
  const tok = EMPTY_CHECK('quick.services');
  tok.error = 'Bearer ' + CANARY_TOKEN;
  assert.equal((await j.store.saveScan(j.jobId, [tok])).code, 'forbidden-content');
});

test('two saves in quick succession get scan 1 and scan 2, both readable', async (t) => {
  const j = await newJob(t);
  const [a, b] = await Promise.all([
    j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.processes')], { finishedUtc: '2026-12-20T10:16:00Z' }),
    j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.services')], { finishedUtc: '2026-12-20T10:17:00Z' }),
  ]);
  assert.equal(a.ok && b.ok, true);
  assert.deepEqual([a.data.number, b.data.number].sort(), [1, 2]);
  const o = await j.store.openJob(j.jobId);
  assert.equal(o.data.job.scans, 2);
  assert.deepEqual(o.data.warnings, []);
  assert.equal((await j.store.readScan(j.jobId, 1)).data.checks[0].id, 'quick.processes');
  assert.equal((await j.store.readScan(j.jobId, 2)).data.checks[0].id, 'quick.services');
  assert.equal((await j.store.latestScan(j.jobId)).data.number, 2);
  assert.equal((await j.store.readScan(j.jobId, 3)).code, 'no-scan');
  assert.deepEqual(tempsIn(j.dir), []);
});

test('a job holds 99 scans and no more', async (t) => {
  const j = await newJob(t);
  for (let i = 1; i <= 99; i++) {
    const r = await j.store.saveScan(j.jobId, []);
    assert.equal(r.ok, true, 'scan ' + i + ': ' + r.error);
  }
  assert.equal((await j.store.saveScan(j.jobId, [])).code, 'scan-limit');
  assert.equal(fs.existsSync(path.join(j.dir, 'scan-100.json')), false);
});

test('saveScan: a full stick half-way through leaves no half file and the job as it was', async (t) => {
  let fill = false;
  const ffs = faultyFs({ open: (p) => (fill && /scan-001\.json\.[0-9a-f]{8}\.tmp$/.test(p) ? { failAfter: 40, code: 'ENOSPC' } : null) });
  const j = await newJob(t, { opts: { fs: ffs } });
  fill = true;
  const r = await j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.processes')]);
  assert.equal(r.code, 'stick-full');
  assert.equal(r.error, J.ERRORS['stick-full']);
  assert.equal(fs.existsSync(path.join(j.dir, 'scan-001.json')), false);
  assert.deepEqual(tempsIn(j.dir), []);
  const o = await j.store.openJob(j.jobId);
  assert.equal(o.ok, true, o.error);
  assert.equal(o.data.job.scans, 0);
  fill = false;
  assert.equal((await j.store.saveScan(j.jobId, [])).data.number, 1);
});

test('saveScan: a crash after the scan file but before job.json is said, and the next scan replaces it', async (t) => {
  let crash = false;
  const ffs = faultyFs({ rename: (from, to) => { if (crash && path.basename(to) === 'job.json') throw Object.assign(new Error('x'), { code: 'EIO' }); } });
  const j = await newJob(t, { opts: { fs: ffs } });
  crash = true;
  assert.equal((await j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.processes')])).code, 'stick-gone');
  crash = false;
  const o = await j.store.openJob(j.jobId);
  assert.equal(o.ok, true, o.error);
  assert.equal(o.data.job.scans, 0);
  assert.equal(o.data.warnings.length, 1);
  assert.match(o.data.warnings[0], /being saved/);
  const r = await j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.services')]);
  assert.equal(r.data.number, 1);
  assert.equal(r.data.replacedUnfinished, true);
  assert.equal((await j.store.readScan(j.jobId, 1)).data.checks[0].id, 'quick.services');
});

// ---- the journal -----------------------------------------------------------------------

test('journal: append-only, numbered, checked against the contract', async (t) => {
  const j = await newJob(t);
  const jr = j.store.journalFor(j.jobId);
  assert.deepEqual(await jr.read(), []);
  await jr.append(entry(j.jobId, 1, 'intent'));
  await jr.append(entry(j.jobId, 2, 'result', { intentSeq: 1, after: { enabled: false }, result: Object.assign({}, DONE) }), A.journalLine(entry(j.jobId, 2, 'result', { intentSeq: 1, after: { enabled: false }, result: Object.assign({}, DONE) })));
  await jr.append(decision(j.jobId, 3));
  // A put-back of the finished fix at seq 2.
  await jr.append(entry(j.jobId, 4, 'intent', { actionId: 'put-back', reverses: 2, before: { enabled: false } }));
  const all = await jr.read();
  assert.equal(all.length, 4);
  assert.deepEqual(A.validateJournal(all), []);
  const raw = fs.readFileSync(path.join(j.dir, 'journal.jsonl'), 'utf8');
  assert.equal(raw.split('\n').length, 5);
  assert.ok(raw.endsWith('\n'));
  assert.equal((await j.store.openJob(j.jobId)).data.job.journalSeq, 4);
  assert.equal((await j.store.openJob(j.jobId)).data.journal.openIntents, 1);

  // Out of step, unsound, a line that does not match, another job: all refused, nothing written.
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 9))).code, 'journal-out-of-step');
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 5, { reason: '' }))).code, 'bad-input');
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 5), 'something else\n')).code, 'bad-input');
  assert.equal((await j.store.appendJournal(j.jobId, decision('scam-20261220T101500Z-00000000', 5))).code, 'bad-input');
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 5, { reason: 'key ' + CANARY_TOKEN }))).code, 'forbidden-content');
  // A second result for intent 1 would make the journal unsound.
  assert.equal((await j.store.appendJournal(j.jobId, entry(j.jobId, 5, 'result', { intentSeq: 1, after: { enabled: false }, result: Object.assign({}, DONE) }))).code, 'bad-input');
  assert.equal(fs.readFileSync(path.join(j.dir, 'journal.jsonl'), 'utf8'), raw);
  await assert.rejects(jr.append(decision(j.jobId, 9)), (e) => e instanceof J.JobError && e.code === 'journal-out-of-step');
});

test('journal: two appends of the same seq at once, only one is written', async (t) => {
  const j = await newJob(t);
  const [a, b] = await Promise.all([
    j.store.appendJournal(j.jobId, decision(j.jobId, 1, { findingId: 'tool:anydesk' })),
    j.store.appendJournal(j.jobId, decision(j.jobId, 1, { findingId: 'tool:rustdesk' })),
  ]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal((a.ok ? b : a).code, 'journal-out-of-step');
  assert.equal((await j.store.readJournal(j.jobId)).data.entries.length, 1);
});

test('journal: a torn last entry is reported, never repaired, and blocks further entries', async (t) => {
  const j = await newJob(t);
  await j.store.appendJournal(j.jobId, decision(j.jobId, 1));
  await j.store.appendJournal(j.jobId, decision(j.jobId, 2, { findingId: 'tool:anydesk' }));
  const file = path.join(j.dir, 'journal.jsonl');
  const line = A.journalLine(decision(j.jobId, 3, { findingId: 'tool:rustdesk' }));
  fs.appendFileSync(file, line.slice(0, Math.floor(line.length / 2)));        // the stick was pulled half-way
  const torn = fs.readFileSync(file);

  const r = await j.store.readJournal(j.jobId);
  assert.equal(r.code, 'journal-torn');
  assert.equal(r.data.soundEntries, 2);
  assert.match(r.error, /has not been repaired/);
  assert.equal((await j.store.openJob(j.jobId)).code, 'journal-torn');
  await assert.rejects(j.store.journalFor(j.jobId).read(), (e) => e.code === 'journal-torn');
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 3))).code, 'journal-torn');
  assert.equal((await j.store.saveScan(j.jobId, [])).code, 'journal-torn');
  // Untouched by any of that.
  assert.deepEqual(fs.readFileSync(file), torn);
  // The job can still be closed, so it stops holding Syncro off.
  const c = await j.store.closeJob(j.jobId);
  assert.equal(c.ok, true, c.error);
  assert.equal(c.data.job.closedAs, 'abandoned');
  assert.deepEqual(fs.readFileSync(file), torn);
});

test('journal: an entry changed by hand, a missing line and a broken line are reported', async (t) => {
  const j = await newJob(t);
  for (let i = 1; i <= 3; i++) await j.store.appendJournal(j.jobId, decision(j.jobId, i, { findingId: 'tool:t' + i }));
  const file = path.join(j.dir, 'journal.jsonl');
  const good = fs.readFileSync(file, 'utf8');

  // Still a sound journal by the contract, but not what the app wrote.
  fs.writeFileSync(file, good.replace('The customer uses it for work', 'The customer uses it for play'));
  assert.equal((await j.store.readJournal(j.jobId)).code, 'journal-changed');

  // The last whole line taken off.
  fs.writeFileSync(file, good.split('\n').slice(0, 2).join('\n') + '\n');
  assert.equal((await j.store.readJournal(j.jobId)).code, 'journal-changed');

  // A line in the middle that is not JSON.
  const lines = good.split('\n');
  lines[1] = '{"v":1,';
  fs.writeFileSync(file, lines.join('\n'));
  assert.equal((await j.store.readJournal(j.jobId)).code, 'journal-damaged');

  // The journal deleted outright: fewer entries than the job recorded.
  fs.unlinkSync(file);
  assert.equal((await j.store.readJournal(j.jobId)).code, 'journal-changed');

  fs.writeFileSync(file, good);
  assert.equal((await j.store.readJournal(j.jobId)).data.entries.length, 3);
});

test('journal: still readable after a crash half-way through writing an entry', async (t) => {
  let mode = '';
  const ffs = faultyFs({
    open: (p) => (mode === 'half' && /journal\.jsonl\.[0-9a-f]{8}\.tmp$/.test(p) ? { failAfter: 30, code: 'EIO' } : null),
    rename: (from, to) => {
      if (mode === 'rename' && path.basename(to) === 'journal.jsonl') throw Object.assign(new Error('x'), { code: 'EIO' });
      // The seal's last step (narrowing to the new content) fails: the entry is still there and readable.
      if (mode === 'seal3' && path.basename(to) === 'seal.json' && ++seal3 === 2) throw Object.assign(new Error('x'), { code: 'EIO' });
    },
  });
  let seal3 = 0;
  const j = await newJob(t, { opts: { fs: ffs } });
  await j.store.appendJournal(j.jobId, decision(j.jobId, 1));

  mode = 'half';
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 2, { findingId: 'tool:anydesk' }))).code, 'stick-gone');
  mode = '';
  assert.equal((await j.store.readJournal(j.jobId)).data.entries.length, 1);
  assert.deepEqual(tempsIn(j.dir), []);

  mode = 'rename';
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 2, { findingId: 'tool:anydesk' }))).ok, false);
  mode = '';
  assert.equal((await j.store.readJournal(j.jobId)).data.entries.length, 1);

  mode = 'seal3';
  const r = await j.store.appendJournal(j.jobId, decision(j.jobId, 2, { findingId: 'tool:anydesk' }));
  mode = '';
  assert.equal(r.ok, true, r.error);
  assert.equal((await j.store.readJournal(j.jobId)).data.entries.length, 2);
  // And it carries on normally.
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 3, { findingId: 'tool:rustdesk' }))).ok, true);
  assert.equal((await j.store.openJob(j.jobId)).data.journal.entries, 3);
});

test('journal: when job.json cannot be updated after an entry, the entry stands and the job catches up', async (t) => {
  let block = false;
  const ffs = faultyFs({ rename: (from, to) => { if (block && path.basename(to) === 'job.json') throw Object.assign(new Error('x'), { code: 'EIO' }); } });
  const j = await newJob(t, { opts: { fs: ffs } });
  block = true;
  const r = await j.store.appendJournal(j.jobId, decision(j.jobId, 1));
  block = false;
  assert.equal(r.ok, true);
  assert.equal(r.data.jobUpdated, false);
  const o = await j.store.openJob(j.jobId);
  assert.equal(o.data.job.journalSeq, 0);
  assert.equal(o.data.journal.entries, 1);
  assert.match(o.data.warnings.join(' '), /catches up/);
  await j.store.appendJournal(j.jobId, decision(j.jobId, 2, { findingId: 'tool:anydesk' }));
  const o2 = await j.store.openJob(j.jobId);
  assert.equal(o2.data.job.journalSeq, 2);
  assert.deepEqual(o2.data.warnings, []);
});

// ---- a job folder edited by hand ------------------------------------------------------------

test('a job folder edited by hand is reported as damaged, and is never used', async (t) => {
  const j = await newJob(t);
  await j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.processes')]);
  const jobFile = path.join(j.dir, 'job.json');
  const good = fs.readFileSync(jobFile, 'utf8');

  // Someone marks the job clean in Notepad: a sound job by the contract, but not one the app wrote.
  const edited = JSON.parse(good);
  edited.state = 'clean';
  edited.cleanUtc = '2026-12-20T11:00:00Z';
  assert.deepEqual(A.validateJob(edited), []);
  fs.writeFileSync(jobFile, JSON.stringify(edited));
  for (const r of [await j.store.openJob(j.jobId), await j.store.saveScan(j.jobId, []), await j.store.appendJournal(j.jobId, decision(j.jobId, 1)), await j.store.markNotePosted(j.jobId), await j.store.closeJob(j.jobId)]) {
    assert.equal(r.code, 'job-damaged');
    assert.equal(r.error, J.ERRORS['job-damaged']);
  }
  const list = await j.store.listJobs();
  assert.equal(list.data.jobs[0].readable, false);
  assert.equal(list.data.jobs[0].problem, J.ERRORS['job-damaged']);
  assert.equal(list.data.jobs[0].state, null);

  // Not JSON at all; another job's file; the seal deleted.
  fs.writeFileSync(jobFile, '{ broken');
  assert.equal((await j.store.openJob(j.jobId)).code, 'job-damaged');
  fs.writeFileSync(jobFile, good);
  assert.equal((await j.store.openJob(j.jobId)).ok, true);
  const seal = fs.readFileSync(path.join(j.dir, 'seal.json'));
  fs.unlinkSync(path.join(j.dir, 'seal.json'));
  assert.equal((await j.store.openJob(j.jobId)).code, 'job-damaged');
  fs.writeFileSync(path.join(j.dir, 'seal.json'), seal);

  // A scan changed by hand; a scan file deleted.
  const scan = path.join(j.dir, 'scan-001.json');
  const scanGood = fs.readFileSync(scan, 'utf8');
  fs.writeFileSync(scan, scanGood.replace('quick.processes', 'quick.services'));
  assert.equal((await j.store.readScan(j.jobId, 1)).code, 'scan-damaged');
  fs.unlinkSync(scan);
  assert.equal((await j.store.openJob(j.jobId)).code, 'job-damaged');
  fs.writeFileSync(scan, scanGood);
  assert.equal((await j.store.openJob(j.jobId)).ok, true);

  // A folder in place of a job that is really a link somewhere else.
  const elsewhere = path.join(j.roots.base, 'elsewhere');
  fs.mkdirSync(elsewhere);
  const linked = 'scam-20261220T120000Z-0badf00d';
  fs.symlinkSync(elsewhere, path.join(j.roots.stick, 'scam', linked), 'dir');
  assert.equal((await j.store.openJob(linked)).code, 'job-damaged');
});

test('the evidence list changed by hand is reported, and nothing more is copied', async (t) => {
  const j = await newJob(t);
  pcFile(j.roots, 'C:\\Windows\\System32\\drivers\\etc\\hosts', '127.0.0.1 localhost\n');
  await j.store.keepHostsCopy({ jobId: j.jobId, seq: 1, path: 'C:\\Windows\\System32\\drivers\\etc\\hosts' });
  const mf = path.join(j.dir, 'evidence', 'manifest.json');
  fs.writeFileSync(mf, fs.readFileSync(mf, 'utf8').replace('"seq":1', '"seq":2'));
  assert.equal((await j.store.readManifest(j.jobId)).code, 'manifest-damaged');
  assert.equal((await j.store.openJob(j.jobId)).code, 'manifest-damaged');
  const r = await j.store.copyEvidenceFile(j.jobId, { originalPath: 'C:\\Windows\\System32\\drivers\\etc\\hosts', source: 'hosts-file' });
  assert.equal(r.code, 'manifest-damaged');
});

// ---- evidence ----------------------------------------------------------------------------------

const LOG = 'C:\\ProgramData\\SupremoRemoteDesktop\\Log\\Supremo.00.Incoming.log';
const logRow = (p) => ({ checkId: 'remote.toollogs', row: { artefact: 'supremo.log-incoming', path: p || LOG, lines: [], contentRead: true, dates: [] } });

test('evidence: a remote tool\'s log is copied, hashed and listed before anything is removed', async (t) => {
  const j = await newJob(t);
  const content = '2026-12-10 14:02:11 Incoming connection from DESKTOP-7Q2K\n'.repeat(40);
  pcFile(j.roots, LOG, content);
  const r = await j.store.copyEvidence(j.jobId, [logRow()], { seq: null, computerName: PC });
  assert.equal(r.ok, true, r.error);
  const e = r.data.entries[0];
  assert.equal(e.kind, 'copied');
  assert.equal(e.file, 'evidence\\files\\0001-Supremo.00.Incoming.log.evidence');
  assert.equal(e.originalPath, LOG);
  assert.equal(e.sizeBytes, Buffer.byteLength(content));
  assert.equal(e.sha256, sha(Buffer.from(content)));
  assert.equal(e.source, 'tool-log');
  assert.equal(e.note, null);
  assert.ok(S.isIsoUtc(e.modifiedUtc));
  const copy = path.join(j.dir, 'evidence', 'files', '0001-Supremo.00.Incoming.log.evidence');
  assert.equal(fs.readFileSync(copy, 'utf8'), content);
  const m = await j.store.readManifest(j.jobId);
  assert.deepEqual(A.validateManifest(m.data), []);
  assert.equal(m.data.entries.length, 1);
  const o = await j.store.openJob(j.jobId);
  assert.equal(o.data.evidence.copied, 1);
  assert.equal(o.data.evidence.bytes, Buffer.byteLength(content));
  assert.deepEqual(tempsIn(j.dir), []);
});

test('evidence: only tool logs and the hosts file, never a program', async (t) => {
  const j = await newJob(t);
  pcFile(j.roots, 'C:\\Users\\Sam Carter\\AppData\\Roaming\\svc\\svc-helper.exe', 'MZ');
  const r = await j.store.copyEvidence(j.jobId, [logRow(), { checkId: 'remote.files', row: { path: 'C:\\Users\\Sam Carter\\AppData\\Roaming\\svc\\svc-helper.exe' } }]);
  assert.equal(r.code, 'not-evidence');
  assert.equal((await j.store.readManifest(j.jobId)).data.entries.length, 0);
  await assert.rejects(j.store.keepHostsCopy({ jobId: j.jobId, seq: 1, path: 'C:\\Users\\Sam Carter\\AppData\\Roaming\\svc\\svc-helper.exe' }), (e) => e.code === 'not-evidence');
  assert.equal((await j.store.copyEvidenceFile(j.jobId, { originalPath: '\\\\server\\share\\x.log', source: 'tool-log' })).code, 'bad-input');
  assert.equal((await j.store.copyEvidenceFile(j.jobId, { originalPath: LOG, source: 'program' })).code, 'bad-input');
});

test('evidence: a log that is a link to somewhere else is not followed, and is listed as not copied', async (t) => {
  const j = await newJob(t);
  // The "log" is a link to a file outside the tool's folder (say, a copy of a password store).
  const secret = pcFile(j.roots, 'C:\\Users\\Sam Carter\\Documents\\passwords.txt', 'bank: hunter2');
  const logPath = mapper(j.roots.pc)(LOG);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.symlinkSync(secret, logPath);
  const r = await j.store.copyEvidence(j.jobId, [logRow()]);
  assert.equal(r.ok, true, r.error);
  const e = r.data.entries[0];
  assert.equal(e.kind, 'not-copied');
  assert.equal(e.file, null);
  assert.match(e.note, /link/);
  assert.equal(e.originalPath, LOG);
  assert.deepEqual(fs.readdirSync(path.join(j.dir, 'evidence', 'files')), []);
  for (const n of allNames(j.dir)) {
    const p = path.join(j.dir, n);
    if (fs.lstatSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'utf8').includes('hunter2'), n);
  }
  assert.deepEqual(A.validateManifest((await j.store.readManifest(j.jobId)).data), []);
});

test('evidence: a folder on the way that is a link (a junction on Windows) is not followed', async (t) => {
  const j = await newJob(t);
  pcFile(j.roots, 'C:\\Elsewhere\\Log\\Supremo.00.Incoming.log', 'not the real log');
  const toolDir = mapper(j.roots.pc)('C:\\ProgramData\\SupremoRemoteDesktop');
  fs.mkdirSync(toolDir, { recursive: true });
  fs.symlinkSync(mapper(j.roots.pc)('C:\\Elsewhere\\Log'), path.join(toolDir, 'Log'), 'dir');
  const r = await j.store.copyEvidenceFile(j.jobId, { originalPath: LOG, source: 'tool-log', allowedRoot: 'C:\\ProgramData\\SupremoRemoteDesktop' });
  assert.equal(r.data.entry.kind, 'not-copied');
  assert.match(r.data.entry.note, /folder on the way/);
  // Told about the link folder itself: the link is still not followed.
  const r2 = await j.store.copyEvidenceFile(j.jobId, { originalPath: LOG, source: 'tool-log' });
  assert.equal(r2.data.entry.kind, 'not-copied');
  assert.match(r2.data.entry.note, /link/);
  assert.equal(r2.data.entry.n, 2);
});

test('evidence: a hard link, a missing file, a file over 50 MB and a folder are listed as not copied, with the reason', async (t) => {
  const j = await newJob(t);
  const real = pcFile(j.roots, 'C:\\Windows\\System32\\config\\SAM', 'secrets');
  const logPath = mapper(j.roots.pc)(LOG);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.linkSync(real, logPath);
  const big = 'C:\\ProgramData\\AnyDesk\\ad_svc.trace';
  const bigPath = pcFile(j.roots, big, '');
  fs.truncateSync(bigPath, A.JOB_FOLDER.caps.evidenceFileBytes + 1);    // sparse: 50 MB and a byte
  fs.mkdirSync(mapper(j.roots.pc)('C:\\ProgramData\\AnyDesk\\connection_trace.txt'));

  const rows = [
    logRow(),
    { checkId: 'remote.toollogs', row: { artefact: 'anydesk.trace-connections', path: 'C:\\ProgramData\\AnyDesk\\gone.txt' } },
    { checkId: 'remote.toollogs', row: { artefact: 'anydesk.trace-service', path: big } },
    { checkId: 'remote.toollogs', row: { artefact: 'anydesk.trace-connections', path: 'C:\\ProgramData\\AnyDesk\\connection_trace.txt' } },
  ];
  const r = await j.store.copyEvidence(j.jobId, rows);
  assert.equal(r.ok, true, r.error);
  const [hard, gone, tooBig, folder] = r.data.entries;
  assert.equal(hard.kind, 'not-copied');
  assert.match(hard.note, /hard link/);
  assert.equal(gone.kind, 'not-copied');
  assert.match(gone.note, /no longer there/);
  assert.equal(tooBig.kind, 'not-copied');
  assert.match(tooBig.note, /50 MB/);
  assert.equal(tooBig.sizeBytes, A.JOB_FOLDER.caps.evidenceFileBytes + 1);
  assert.equal(folder.kind, 'not-copied');
  assert.match(folder.note, /not an ordinary file/);
  assert.deepEqual(r.data.entries.map((e) => e.n), [1, 2, 3, 4]);
  assert.deepEqual(fs.readdirSync(path.join(j.dir, 'evidence', 'files')), []);
  for (const e of r.data.entries) assert.ok(!/Sam|Carter|\\/.test(e.note), e.note);
});

test('evidence: the stick filling up half-way through a copy keeps nothing half-copied, and says so', async (t) => {
  let fill = false;
  const ffs = faultyFs({ open: (p) => (fill && /\.evidence\.[0-9a-f]{8}\.tmp$/.test(p) ? { failAfter: 100, code: 'ENOSPC' } : null) });
  const j = await newJob(t, { opts: { fs: ffs } });
  pcFile(j.roots, LOG, 'x'.repeat(5000));
  fill = true;
  const r = await j.store.copyEvidence(j.jobId, [logRow()]);
  fill = false;
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.entries[0].kind, 'not-copied');
  assert.match(r.data.entries[0].note, /filled up/);
  assert.deepEqual(fs.readdirSync(path.join(j.dir, 'evidence', 'files')), []);
  assert.deepEqual(tempsIn(j.dir), []);
  // Once there is room, the next try is copied and numbered after the one that failed.
  const again = await j.store.copyEvidence(j.jobId, [logRow()]);
  assert.equal(again.data.entries[0].kind, 'copied');
  assert.equal(again.data.entries[0].n, 2);
});

test('evidence: when the list itself cannot be written, the copy is not kept and the list is unchanged', async (t) => {
  let block = false;
  const ffs = faultyFs({ open: (p) => (block && /manifest\.json\.[0-9a-f]{8}\.tmp$/.test(p) ? { failAfter: 10, code: 'ENOSPC' } : null) });
  const j = await newJob(t, { opts: { fs: ffs } });
  pcFile(j.roots, LOG, 'log line\n');
  block = true;
  const r = await j.store.copyEvidence(j.jobId, [logRow()]);
  block = false;
  assert.equal(r.ok, false);
  assert.equal(r.code, 'evidence-not-recorded');
  assert.deepEqual(fs.readdirSync(path.join(j.dir, 'evidence', 'files')), []);
  assert.equal((await j.store.readManifest(j.jobId)).data.entries.length, 0);
  assert.equal((await j.store.openJob(j.jobId)).ok, true);
});

test('evidence: the hosts copy for a fix resolves only when a checked copy is on the stick', async (t) => {
  const j = await newJob(t);
  const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
  await assert.rejects(j.store.keepHostsCopy({ jobId: j.jobId, seq: 3, path: hosts }), (e) => e instanceof J.JobError && e.code === 'evidence-not-recorded');
  pcFile(j.roots, hosts, '127.0.0.1 localhost\n0.0.0.0 bank.example\n');
  const e = await j.store.keepHostsCopy({ jobId: j.jobId, seq: 3, path: hosts, computerName: PC });
  assert.equal(e.kind, 'copied');
  assert.equal(e.source, 'hosts-file');
  assert.equal(e.seq, 3);
  // The failed try is still listed: never dropped.
  const m = (await j.store.readManifest(j.jobId)).data;
  assert.deepEqual(m.entries.map((x) => x.kind), ['not-copied', 'copied']);
});

test('evidence: a quarantined file is listed with its hash and id, and nothing is copied', async (t) => {
  const j = await newJob(t);
  const at = '2026-12-20T10:30:00Z';
  const rec = { v: 1, quarantineId: 'q-0123456789abcdef', jobId: j.jobId, seq: 4, originalPath: 'C:\\Users\\Sam Carter\\AppData\\Roaming\\svc\\svc-helper.exe', sizeBytes: 81920, sha256: 'ab'.repeat(32), createdUtc: '2026-12-10T14:30:00Z', modifiedUtc: '2026-12-10T14:30:00Z', sddl: null, zoneText: null, quarantinedAtUtc: at, keepUntilUtc: A.keepUntil(at) };
  const r = await j.store.recordQuarantined(j.jobId, rec, PC);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.entry.kind, 'quarantined');
  assert.equal(r.data.entry.file, null);
  assert.equal(r.data.entry.quarantineId, rec.quarantineId);
  assert.deepEqual(fs.readdirSync(path.join(j.dir, 'evidence', 'files')), []);
  assert.equal((await j.store.recordQuarantined(j.jobId, Object.assign({}, rec, { jobId: 'scam-20261220T101500Z-00000000' }), PC)).code, 'bad-input');
});

test('evidence: not on a clean or closed job', async (t) => {
  const j = await newJob(t);
  pcFile(j.roots, LOG, 'x');
  await j.store.closeJob(j.jobId);
  assert.equal((await j.store.copyEvidence(j.jobId, [logRow()])).code, 'job-closed');
});

// ---- the job's state -----------------------------------------------------------------------------

const TILES = (over) => Object.assign({ 'needs-decision': 0, fixed: 1, left: 1, clear: 7, 'could-not-check': 0 }, over);

test('markClean works the journal and scan times out itself, and refuses with plain reasons', async (t) => {
  const j = await newJob(t);
  const yes = { counts: TILES(), couldNotCheckAccepted: true, confirmed: true };
  const no = await j.store.markClean(j.jobId, yes);
  assert.equal(no.code, 'not-clean-yet');
  assert.match(no.data.why.join(' '), /no scan yet/);

  await j.store.saveScan(j.jobId, [], { finishedUtc: '2026-12-20T10:20:00Z' });
  // A fix journalled after the scan, then interrupted: two reasons.
  await j.store.appendJournal(j.jobId, entry(j.jobId, 1, 'intent', { atUtc: '2026-12-20T10:25:00Z' }));
  await j.store.appendJournal(j.jobId, entry(j.jobId, 2, 'result', { atUtc: '2026-12-20T10:26:00Z', intentSeq: 1, after: { enabled: false }, result: Object.assign({}, DONE) }));
  await j.store.appendJournal(j.jobId, entry(j.jobId, 3, 'intent', { atUtc: '2026-12-20T10:27:00Z', findingId: 'account:other', target: { sid: SID, name: 'sam' } }));
  const two = await j.store.markClean(j.jobId, yes);
  assert.equal(two.code, 'not-clean-yet');
  assert.match(two.data.why.join(' '), /interrupted/);
  assert.match(two.data.why.join(' '), /older than the last change/);
  for (const w of two.data.why) assert.ok(!/Sam|DESKTOP/.test(w));
});

test('job states: clean, reopen, note sent, closed; a job whose note was sent cannot reopen', async (t) => {
  const j = await newJob(t);
  await j.store.saveScan(j.jobId, [], { finishedUtc: '2026-12-20T10:20:00Z' });
  assert.equal((await j.store.markClean(j.jobId, { counts: TILES({ 'needs-decision': 1 }), couldNotCheckAccepted: true, confirmed: true })).code, 'not-clean-yet');
  assert.equal((await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: false })).code, 'not-clean-yet');
  const c = await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true });
  assert.equal(c.ok, true, c.error);
  assert.equal(c.data.job.state, 'clean');
  assert.equal((await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true })).code, 'cannot-move');
  const back = await j.store.reopenJob(j.jobId);
  assert.equal(back.data.job.state, 'open');
  assert.equal(back.data.job.cleanUtc, null);
  assert.equal((await j.store.markNotePosted(j.jobId)).code, 'cannot-move');
  await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true });
  const sent = await j.store.markNotePosted(j.jobId);
  assert.equal(sent.ok, true);
  assert.equal((await j.store.markNotePosted(j.jobId)).code, 'note-already-sent');
  assert.equal((await j.store.reopenJob(j.jobId)).code, 'note-already-sent');
  const closed = await j.store.closeJob(j.jobId);
  assert.equal(closed.data.job.closedAs, 'clean');
  assert.equal(closed.data.job.purgeAfterUtc, A.purgeAfter(closed.data.job.closedUtc));
  assert.equal((await j.store.closeJob(j.jobId)).code, 'job-closed');
  assert.equal((await j.store.saveScan(j.jobId, [])).code, 'job-closed');
  assert.equal((await j.store.appendJournal(j.jobId, decision(j.jobId, 1))).code, 'job-closed');
  assert.equal((await j.store.reopenJob(j.jobId)).code, 'job-closed');
});

// ---- the "data on this stick" screen, removal and retention ----------------------------------------

test('listJobs gives no account or computer name; removeJob takes only closed jobs and never follows a link', async (t) => {
  const j = await newJob(t);
  const list = await j.store.listJobs();
  assert.equal(list.ok, true);
  assert.equal(list.data.jobs.length, 1);
  const text = JSON.stringify(list.data);
  for (const s of [NAME, PC, SID, 'sam']) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), s);
  assert.equal(list.data.jobs[0].ticketNumber, 48213);
  assert.ok(list.data.jobs[0].sizeBytes > 0);

  assert.equal((await j.store.removeJob(j.jobId)).code, 'job-not-closed');
  // Something outside the stick that a link inside the job folder points at.
  const outside = path.join(j.roots.base, 'keep-me');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'do not delete');
  fs.symlinkSync(outside, path.join(j.dir, 'report', 'link-out'), 'dir');
  fs.symlinkSync(path.join(outside, 'precious.txt'), path.join(j.dir, 'report', 'file-link'));
  await j.store.closeJob(j.jobId);
  const r = await j.store.removeJob(j.jobId);
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.existsSync(j.dir), false);
  assert.equal(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8'), 'do not delete');
  assert.equal((await j.store.removeJob(j.jobId)).code, 'job-not-found');
  assert.equal((await j.store.removeJob('../x')).code, 'bad-input');
});

test('removeJob: a damaged job only when the technician has said yes', async (t) => {
  const j = await newJob(t);
  fs.writeFileSync(path.join(j.dir, 'job.json'), '{}');
  assert.equal((await j.store.removeJob(j.jobId)).code, 'job-damaged');
  assert.equal((await j.store.removeJob(j.jobId, { allowDamaged: true })).ok, true);
  assert.equal(fs.existsSync(j.dir), false);
});

test('retention: a closed job is kept to the millisecond of its date and deleted after; open, clean and damaged jobs are kept', async (t) => {
  const roots = tempRoots();
  t.after(roots.cleanup);
  const c = clock('2026-12-20T10:00:00.000Z');
  const { store } = makeStore(roots, { clock: c });
  const mk = async (name, sid) => (await store.createJob(jobInput({ computerName: name, profileSid: sid }))).data.job.jobId;
  const closed = await mk('PC-A', 'S-1-5-21-1-1-1-1001');
  const open = await mk('PC-B', 'S-1-5-21-2-2-2-1001');
  const clean = await mk('PC-C', 'S-1-5-21-3-3-3-1001');
  const damaged = await mk('PC-D', 'S-1-5-21-4-4-4-1001');
  await store.saveScan(clean, [], { finishedUtc: '2026-12-20T10:00:00Z' });
  c.add(60000);
  assert.equal((await store.markClean(clean, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true })).ok, true);
  const closedAt = (await store.closeJob(closed)).data.job.closedUtc;
  fs.writeFileSync(path.join(jobDirOf(roots, damaged), 'job.json'), 'x');
  const due = Date.parse(closedAt) + A.JOB_FOLDER.retentionDaysAfterClose * 86400000;

  c.set(new Date(due).toISOString());                       // exactly on the date: kept
  let p = await store.pruneJobs();
  assert.deepEqual(p.data, { removed: 0, keptOpen: 1, keptClean: 1, keptClosed: 1, unreadable: 1, failed: 0 });
  assert.ok(fs.existsSync(jobDirOf(roots, closed)));

  c.set(new Date(due + 1).toISOString());                   // one millisecond after: deleted
  p = await store.pruneJobs();
  assert.equal(p.data.removed, 1);
  assert.equal(fs.existsSync(jobDirOf(roots, closed)), false);

  c.set('2030-01-01T00:00:00Z');                            // years later: never the others
  p = await store.pruneJobs();
  assert.deepEqual(p.data, { removed: 0, keptOpen: 1, keptClean: 1, keptClosed: 0, unreadable: 1, failed: 0 });
  for (const id of [open, clean, damaged]) assert.ok(fs.existsSync(jobDirOf(roots, id)), id);
});

// ---- privacy and errors ---------------------------------------------------------------------------

test('errors are fixed sentences: no fs message, path or account name ever comes back', async (t) => {
  for (const [code, text] of Object.entries(J.ERRORS)) {
    assert.ok(!/[A-Za-z]:\\|\/|Sam|Carter|DESKTOP/.test(text.replace('and/or', '')), code);
    assert.match(text, /\.$/, code);
  }
  let deny = false;
  const ffs = faultyFs({ readFile: (p) => { if (deny && path.basename(p) === 'job.json') throw Object.assign(new Error('EACCES: permission denied, open \'C:\\Users\\Sam Carter\\x\''), { code: 'EACCES' }); } });
  const j = await newJob(t, { opts: { fs: ffs } });
  deny = true;
  const r = await j.store.openJob(j.jobId);
  assert.equal(r.code, 'access-denied');
  assert.equal(r.error, J.ERRORS['access-denied']);
  assert.ok(!JSON.stringify(r).includes('Sam'));
});

test('nothing is logged', async (t) => {
  const calls = [];
  const saved = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { saved[k] = console[k]; console[k] = (...a) => calls.push(a); }
  try {
    const j = await newJob(t);
    pcFile(j.roots, LOG, 'line\n');
    await j.store.saveScan(j.jobId, [SYNCRO_CHECK(CANARY_SUBDOMAIN)]);
    await j.store.copyEvidence(j.jobId, [logRow()]);
    await j.store.appendJournal(j.jobId, decision(j.jobId, 1));
    await j.store.openJob('scam-20991231T000000Z-00000000');
    await j.store.listJobs();
    await j.store.pruneJobs();
  } finally {
    for (const k of Object.keys(saved)) console[k] = saved[k];
  }
  assert.deepEqual(calls, []);
});

test('codeForFsError looks only at the code', () => {
  assert.equal(J.codeForFsError({ code: 'ENOSPC' }), 'stick-full');
  assert.equal(J.codeForFsError({ code: 'EROFS' }), 'write-protected');
  assert.equal(J.codeForFsError({ code: 'EPERM' }), 'access-denied');
  assert.equal(J.codeForFsError({ code: 'ENOENT' }), 'stick-gone');
  assert.equal(J.codeForFsError({ code: 'ENOENT' }, 'job-not-found'), 'job-not-found');
  assert.equal(J.codeForFsError({ message: 'C:\\Users\\Sam' }), 'stick-error');
  assert.equal(J.codeForFsError(null), 'stick-error');
});
