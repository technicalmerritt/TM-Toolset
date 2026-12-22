'use strict';

// The Syncro gate: while a scam job is open on this PC, every other Syncro
// write in the app is refused in main with one plain message, and nothing is
// posted. The scam tab's own counts-only note goes through
// engine.sendSyncroNote (syncro-gate.mayPostForJob): hidden, once, and only
// after the job is marked clean.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

const MSG = 'A scam recovery job is open on this PC. Syncro posting is off until the PC is marked clean in Scam recovery.';

// A Syncro module stand-in that records every call and answers ok.
function recordingSyncro() {
  const calls = [];
  const target = {
    // The real module's pure helpers (they send nothing).
    cleanId: (v) => (/^\d{1,12}$/.test(String(v)) ? String(v) : ''),
    syncroHost: (sub) => sub + '.syncromsp.com',
    subdomainProblem: () => '',
    normalizeBase: (v) => v,
    lookupTicket: async () => { calls.push('lookupTicket'); return { ok: true, ticket: { id: 777, number: 48213, customer_id: 5 } }; },
  };
  const proxy = new Proxy(target, {
    get(o, k) {
      if (k in o) return o[k];
      if (typeof k !== 'string') return undefined;
      return async () => { calls.push(k); return { ok: true, data: {}, statuses: ['New'] }; };
    },
  });
  return { syncro: proxy, calls };
}

test('gateForPc: allowed is null; anything else is the one refusal', async () => {
  for (const [answer, want] of [
    [{ ok: true, data: { allowed: true, why: null } }, null],
    [{ ok: true, data: { allowed: false, why: 'scam-open' } }, 'refuse'],
    [{ ok: true, data: { allowed: false } }, 'refuse'],
    [{ ok: false, code: 'failed', error: 'x' }, 'refuse'],
    [() => { throw new Error('disk'); }, 'refuse'],
    [{ ok: true, data: { allowed: 'yes' } }, 'refuse'],
  ]) {
    let asked = null;
    const eng = H.stubEngine({ syncroGateForPc: (pc) => { asked = pc; return typeof answer === 'function' ? answer() : answer; } });
    const t = H.setup({ engine: eng });
    try {
      const r = await t.w.gateForPc();
      assert.deepEqual(asked, { computerName: H.PC });
      if (want === null) assert.equal(r, null);
      else {
        assert.equal(r.ok, false);
        assert.equal(r.code, 'scam-open');
        assert.equal(r.refused, true);
        assert.equal(r.error, MSG);
        assert.equal(r.message, MSG, 'the Syncro handlers read message');
      }
    } finally { t.cleanup(); }
  }
});

test('gateForPc({ quiet: true }): the same answer, with no "refused" line in the log', async () => {
  const eng = H.stubEngine({ syncroGateForPc: () => ({ ok: true, data: { allowed: false, why: 'scam-open' } }) });
  const t = H.setup({ engine: eng });
  try {
    const refused = () => t.logs.filter((l) => JSON.stringify(l).includes('syncro gate')).length;
    assert.equal((await t.w.gateForPc({ quiet: true })).message, MSG);
    assert.equal(refused(), 0);
    assert.equal((await t.w.gateForPc()).message, MSG);
    assert.equal(refused(), 1);
  } finally { t.cleanup(); }
});

test('gateForPc with the real store: no job allows; an open job on this PC refuses; a job on another PC does not', async (t0) => {
  let host = H.PC;
  const t = H.setup({ hostname: () => host });
  t0.after(t.cleanup);
  assert.equal(await t.w.gateForPc(), null, 'nothing on the stick yet');
  const created = await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE });
  assert.equal(created.ok, true);
  const r = await t.w.gateForPc();
  assert.equal(r && r.message, MSG);
  host = 'DESKTOP-OTHER1';
  assert.equal(await t.w.gateForPc(), null, 'a job for another PC does not block this one');
});

test('gateForPc fails closed on a damaged job', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const created = await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE });
  fs.writeFileSync(path.join(t.dir, 'scam', created.data.job.jobId, 'job.json'), '{ not json');
  const r = await t.w.gateForPc();
  assert.equal(r && r.message, MSG);
});

// Leave every open row with a reason, accept the gaps, mark clean (fixes are off, so this is the only way in 0.94.0).
async function cleanJob(t, jobId) {
  const res = await t.call('scam:results', { jobId });
  for (const f of res.data.results.findings.filter((x) => x.status === 'needs-decision')) {
    const r = await t.call('scam:runAction', { jobId, findingId: f.id, actionId: 'leave', reason: 'Checked with the customer.' });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const c = await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(c.ok, true, JSON.stringify(c));
}

test('the scam note: refused while open; once clean, one hidden counts-only note, and never twice', async (t0) => {
  const rec = recordingSyncro();
  const posted = [];
  rec.syncro.postComment = async (o) => { posted.push(o); return { ok: true }; };
  const t = H.setup({ syncro: rec.syncro });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);

  const early = await t.call('scam:sendNote', { jobId });
  assert.equal(early.ok, false);
  assert.equal(posted.length, 0);
  const prev = await t.call('scam:notePreview', { jobId });
  assert.equal(prev.ok, true);
  assert.equal(prev.data.allowed, false);

  // Other tabs stay shut while the job is open.
  assert.equal((await t.w.gateForPc()).message, MSG);

  await cleanJob(t, jobId);
  assert.equal(await t.w.gateForPc(), null, 'clean: other tabs may post again');
  const sent = await t.call('scam:sendNote', { jobId });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(posted.length, 1);
  const note = posted[0];
  assert.equal(note.hidden, true);
  assert.equal(note.ticketId, 777);
  assert.equal(note.subdomain, H.SUBDOMAIN);
  assert.equal(note.token, H.TOKEN);
  for (const bad of ['Sam', 'Carter', H.PC, 'Supremo', 'supremo', 'WinHelper', 'C:\\', H.SID]) {
    assert.ok(!(note.subject + note.body).includes(bad), 'the note holds ' + bad);
  }
  H.assertScreenSafe(assert, sent, 'sendNote', t);

  const twice = await t.call('scam:sendNote', { jobId });
  assert.equal(twice.ok, false);
  assert.equal(posted.length, 1, 'never a second note');
});

test('the scam note: no ticket, or no Syncro settings, says so and posts nothing', async (t0) => {
  const rec = recordingSyncro();
  const t = H.setup({ syncro: rec.syncro });
  t0.after(t.cleanup);
  const created = await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE });
  const r = await t.call('scam:sendNote', { jobId: created.data.job.jobId });
  assert.deepEqual(r, { ok: false, code: 'no-ticket', error: 'This job has no ticket number, so the note has nowhere to go. Add the note in Syncro by hand.' });
  assert.deepEqual(rec.calls, []);

  const t2 = H.setup({ syncro: rec.syncro, settings: { getForApi: async () => ({ subdomain: '', token: '' }) } });
  t0.after(t2.cleanup);
  const { jobId } = await H.jobWithScan(t2);
  await cleanJob(t2, jobId);
  const r2 = await t2.call('scam:sendNote', { jobId });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'no-syncro');
  assert.deepEqual(rec.calls, []);
});

// ---- every other Syncro write: refused in main, nothing posted ----

const REFUSE = async () => ({ ok: false, code: 'scam-open', refused: true, error: MSG, message: MSG });
const settings = { getForApi: async () => ({ subdomain: H.SUBDOMAIN, token: H.TOKEN }), get: async () => ({}), getPublic: async () => ({}) };

const MODULES = [
  ['syncro-ticket-ipc.js', (d) => d, [['syncro:setTicketStatus', { ticketId: '123', status: 'Resolved' }], ['syncro:timerStart', { ticketId: '123' }], ['syncro:timerStop', { ticketId: '123', minutes: 30 }]]],
  ['syncro-create-ipc.js', (d) => d, [['syncro:createTicket', { requestId: '0b5c9a7e-3d1f-4b2a-9c8d-1e2f3a4b5c6d', customerId: '5', subject: 'Scam check' }]]],
  ['syncro-asset-ipc.js', (d) => d, [['syncro:saveAsset', { ticketId: '123', serial: 'EX123456' }]]],
  [path.join('scanner', 'cards-ipc.js'), (d) => Object.assign(d, { scanner: { getLastResult: () => null } }), [['scan:cardNote', { which: 'win11', ticketId: '123' }]]],
  ['report-ipc.js', (d) => Object.assign(d, { getDataDir: () => '/nonexistent', readConfig: async () => ({}), getSyncro: async () => ({}) }), [['report:attachToTicket', { ticketNumber: '48213' }]]],
  [path.join('rescue', 'rescue-ipc.js'), (d) => Object.assign(d, { isWinPE: true, app: { isPackaged: false, getPath: () => '/nonexistent' }, shell: {}, env: {} }), [['rescue:upload', { id: 'x' }]]],
];

for (const [file, extra, channels] of MODULES) {
  test('the gate refuses first in ' + file.split(path.sep).join('/'), async () => {
    const rec = recordingSyncro();
    const ipc = H.fakeIpc();
    require(path.join(H.MAIN, file)).register(ipc, extra({ settings, syncro: rec.syncro, tmLog: () => {}, scamGate: REFUSE }));
    for (const [ch, args] of channels) {
      const fn = ipc.handlers.get(ch);
      assert.ok(fn, ch + ' is registered');
      const r = await fn({ sender: H.fakeSender() }, args);
      assert.equal(r.ok, false, ch);
      assert.equal(r.message, MSG, ch + ' -> ' + JSON.stringify(r));
      assert.equal(r.error, MSG, ch);
    }
    assert.deepEqual(rec.calls, [], 'nothing was sent to Syncro');
  });
}

test('without a scamGate the modules behave as before (the gate defaults to allow)', async () => {
  const rec = recordingSyncro();
  const ipc = H.fakeIpc();
  require(path.join(H.MAIN, 'syncro-ticket-ipc.js')).register(ipc, { settings, syncro: rec.syncro, tmLog: () => {} });
  const r = await ipc.handlers.get('syncro:timerStart')({ sender: H.fakeSender() }, { ticketId: '123' });
  assert.notEqual(r.message, MSG);
  assert.ok(rec.calls.length > 0, 'it went on to Syncro');
});

// main.js cannot be loaded without Electron, so its handlers are read as text.
test('main.js: each Syncro write asks the gate on its first line, and every module gets it', () => {
  const src = fs.readFileSync(path.join(H.MAIN, 'main.js'), 'utf8');
  const firstLines = (ch) => {
    const at = src.indexOf("ipcMain.handle('" + ch + "'");
    assert.ok(at > 0, ch);
    // The handler's first line and the next two (a comment may come first).
    let end = at;
    for (let i = 0; i < 3; i++) end = src.indexOf('\n', end) + 1;
    return src.slice(at, end);
  };
  for (const ch of ['syncro:postScan', 'syncro:postNote', 'syncro:upsertProduct', 'syncro:createAsset', 'agent:install']) {
    assert.match(firstLines(ch), /await scamGate\(\); if \(scamRefused\) return/, ch);
  }
  for (const ch of ['syncro:addTicketPart', 'syncro:createEstimate']) {
    assert.match(firstLines(ch), new RegExp("ipcMain\\.handle\\('" + ch + "', scamGated\\("), ch);
  }
  assert.match(src, /const scamGated = \(fn\) => async \(evt, args\) => \{ const r = await scamGate\(\); return r \|\| fn\(evt, args\); \};/);
  for (const mod of ['syncro-ticket-ipc', 'rescue/rescue-ipc', 'syncro-create-ipc', 'syncro-asset-ipc', 'scanner/cards-ipc', 'report-ipc']) {
    const at = src.indexOf("require('./" + mod + "').register(");
    assert.ok(at > 0, mod);
    const line = src.slice(at, src.indexOf(');', at));
    assert.match(line, /scamGate: scamGateDep/, mod);
  }
  // The scam handlers are registered before the first module that posts to Syncro.
  assert.ok(src.indexOf("require('./scam-ipc').register(") < src.indexOf("require('./syncro-thispc-ipc').register("));
  assert.match(src, /scamGate = sc\.gateForPc;/);
  // The stick data screen gets the job store.
  assert.match(src, /historySerial, scamStore: scamStoreHook \}\)/);
  // main.js never names the scan module (it goes through the engine).
  assert.ok(!/scam[\\/]scan/.test(src));
});
