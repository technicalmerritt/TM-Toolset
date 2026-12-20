'use strict';

// Every scam channel checks the type and length of what the page sends before
// anything else runs, and every handler answers { ok, data } or
// { ok: false, code, error } in plain words, even when something throws.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

const JOB = 'scam-20261220T104000Z-0000000a';
const FID = 'tool:supremo';
const LONG = (n) => 'x'.repeat(n);

// channel -> inputs that must be refused with code 'bad-input' before the engine is asked.
const BAD = {
  'scam:matchTool': [{}, { text: 5 }, { text: LONG(61) }],
  'scam:createJob': [{}, { profileKey: 'not-a-sid', sinceUtc: H.SINCE }, { profileKey: H.SID, sinceUtc: 'yesterday' },
    { profileKey: H.SID, sinceUtc: '2027-06-01T00:00:00Z' }, { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '12a' },
    { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '1234567890' }, { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '0' }],
  'scam:quickCheck': [{ jobId: 'job-1' }, { jobId: JOB, toolName: 5 }, { jobId: JOB, toolName: LONG(61) }, { profileKey: 'S-1-1-0' }],
  'scam:fullScan': [{}, { jobId: '../x' }, { jobId: JOB, toolName: LONG(61) }, { jobId: JOB, workPc: 'yes' }],
  'scam:checkAgain': [{}, { jobId: 7 }, { jobId: JOB, workPc: 1 }],
  'scam:results': [{}, { jobId: 'scam-1' }],
  // Added with scam:saveAnswers (wiring review M2).
  'scam:saveAnswers': [{}, { jobId: 'x' }, { jobId: JOB, typeId: 'Bad Type' }, { jobId: JOB, connectHow: 'carrier pigeon' }, { jobId: JOB, answers: 'all of them' }],
  'scam:closeJob': [{}, { jobId: JOB + 'x' }],
  'scam:listActions': [{ jobId: JOB }, { jobId: JOB, findingId: 'nope' }, { jobId: JOB, findingId: 'tool:' + LONG(301) }, { findingId: FID }],
  'scam:prepareAction': [{ jobId: JOB, findingId: FID }, { jobId: JOB, findingId: FID, actionId: 'format-disk' },
    { jobId: JOB, findingId: FID, actionId: 'leave', reason: 'x' }, { jobId: JOB, findingId: FID, actionId: 'stop-process', reason: LONG(301) }],
  'scam:runAction': [{ jobId: JOB, findingId: FID }, { jobId: JOB, findingId: FID, actionId: 'rm -rf' }, { jobId: JOB, findingId: FID, actionId: 'leave', reason: 5 },
    { jobId: JOB, findingId: FID, actionId: 'leave', reason: LONG(301) }, { jobId: 'x', findingId: FID, actionId: 'leave', reason: 'ok' }],
  'scam:putBack': [{ jobId: JOB }, { jobId: JOB, entrySeq: 0 }, { jobId: JOB, entrySeq: 1.5 }, { jobId: JOB, entrySeq: '1' }, { jobId: JOB, entrySeq: 1, reason: LONG(301) }],
  'scam:markClean': [{}, { jobId: 'x' }],
  'scam:reportData': [{}, { jobId: JOB, typeId: 'Bad Type' }, { jobId: JOB, customerName: 5 }],
  'scam:reportPdf': [{}, { jobId: JOB, typeId: '<x>' }],
  'scam:openReport': [{}, { jobId: 'C:\\x' }],
  'scam:openJobFolder': [{}, { jobId: '..' }],
  'scam:notePreview': [{}, { jobId: 1 }],
  'scam:sendNote': [{}, { jobId: null }],
  'scamLib:type': [{}, { typeId: 'A B' }, { typeId: LONG(65) }],
  'scamLib:advice': [{}, { typeId: '../x' }],
  'scamLib:search': [{}, { text: 3 }, { text: LONG(81) }],
  'scamCases:add': [{}, { typeId: 'x y' }, { typeId: 'microsoft-cold-call', tags: [] }, { typeId: 'microsoft-cold-call', tags: { a: 5 } },
    { typeId: 'microsoft-cold-call', lossBand: 'Lots!' }, { typeId: 'microsoft-cold-call', tags: Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['k' + i, 'v'])) }],
  'scamCases:addSuggestion': [{}, { text: '' }, { text: '   ' }, { text: LONG(401) }, { text: 9 }],
};

test('every channel the plan names is registered, once, and nothing else', () => {
  const t = H.setup();
  try {
    const want = ['scam:status', 'scam:profiles', 'scam:toolList', 'scam:matchTool', 'scam:createJob', 'scam:quickCheck', 'scam:fullScan',
      'scam:checkAgain', 'scam:results', 'scam:listJobs', 'scam:closeJob', 'scam:listActions', 'scam:prepareAction', 'scam:runAction',
      'scam:putBack', 'scam:markClean', 'scam:reportData', 'scam:reportPdf', 'scam:openReport', 'scam:openJobFolder', 'scam:notePreview',
      'scam:sendNote', 'scamLib:meta', 'scamLib:type', 'scamLib:advice', 'scamLib:search', 'scamLib:caseTags', 'scamLib:safePhrase',
      'scamLib:topTen', 'scamLib:contacts', 'scamLib:printCards', 'scamLib:printTopTen', 'scamCases:add', 'scamCases:addSuggestion', 'scamCases:stats',
      // Not in the first plan: added for wiring review M2, so the set-up answers are kept with the job and come back on resume.
      'scam:saveAnswers'];
    assert.deepEqual([...t.ipc.handlers.keys()].sort(), want.slice().sort());
  } finally { t.cleanup(); }
});

test('bad input is refused with bad-input before the engine is asked', async () => {
  const eng = H.stubEngine();
  const t = H.setup({ engine: eng });
  try {
    for (const [ch, list] of Object.entries(BAD)) {
      for (const args of list) {
        const r = await t.call(ch, args);
        assert.equal(r.ok, false, ch + ' ' + JSON.stringify(args));
        assert.equal(r.code, 'bad-input', ch + ' ' + JSON.stringify(args) + ' -> ' + JSON.stringify(r));
        assert.equal(typeof r.error, 'string');
        assert.ok(r.error.length > 20 && !/undefined|TypeError|\bat\s+\S+\.js/.test(r.error), ch + ': plain words');
      }
    }
    assert.deepEqual(eng.seen, [], 'the engine was never asked');
    assert.equal(t.asked.length, 0, 'no confirm dialog');
    assert.deepEqual(t.calls, [], 'no script ran');
  } finally { t.cleanup(); }
});

test('arguments that are not a plain object are treated as empty, never trusted', async () => {
  const eng = H.stubEngine();
  const t = H.setup({ engine: eng });
  try {
    for (const args of [null, undefined, 'scam-20261220T104000Z-0000000a', 42, ['x'], true]) {
      for (const ch of ['scam:results', 'scam:fullScan', 'scam:runAction', 'scam:putBack', 'scam:sendNote', 'scamLib:type', 'scamCases:add']) {
        const r = await t.call(ch, args);
        assert.equal(r.ok, false, ch);
        assert.equal(r.code, 'bad-input', ch);
      }
    }
    assert.deepEqual(eng.seen, []);
  } finally { t.cleanup(); }
});

test('a request with extra keys reaches the engine with exactly the four allowed keys', async () => {
  let got = null;
  const eng = H.stubEngine({ runAction: (req) => { got = req; return { ok: true, data: {} }; } });
  const t = H.setup({ engine: eng });
  try {
    const r = await t.call('scam:runAction', { jobId: JOB, findingId: FID, actionId: 'leave', reason: '  The customer uses it for work.  ', target: { path: 'C:\\Windows' }, protect: {} });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(Object.keys(got).sort(), ['actionId', 'findingId', 'jobId', 'reason']);
    assert.equal(got.reason, 'The customer uses it for work.');
  } finally { t.cleanup(); }
});

test('leave needs a reason; undo-leave does not', async () => {
  const eng = H.stubEngine();
  const t = H.setup({ engine: eng });
  try {
    for (const reason of [undefined, '', '   ']) {
      const r = await t.call('scam:runAction', { jobId: JOB, findingId: FID, actionId: 'leave', reason });
      assert.equal(r.ok, false);
      assert.equal(r.code, 'bad-input');
      assert.match(r.error, /Say why/);
    }
    assert.deepEqual(eng.seen, []);
    const u = await t.call('scam:runAction', { jobId: JOB, findingId: FID, actionId: 'undo-leave' });
    assert.equal(u.ok, true);
    // 'results' first: every job channel now checks the job is this PC's (wiring review, FAULT 3).
    assert.deepEqual(eng.seen, ['results', 'runAction']);
  } finally { t.cleanup(); }
});

test('a throw anywhere becomes one plain sentence, and the log gets no message', async () => {
  const boom = () => { const e = new Error('ENOENT C:\\Users\\Sam Carter\\secret ' + H.TOKEN); e.code = 'ENOENT'; throw e; };
  const eng = H.stubEngine({ results: boom, listJobs: boom, syncroNotePreview: boom });
  const t = H.setup({ engine: eng });
  try {
    for (const [ch, args] of [['scam:results', { jobId: JOB }], ['scam:listJobs', {}], ['scam:notePreview', { jobId: JOB }]]) {
      const r = await t.call(ch, args);
      assert.deepEqual(Object.keys(r).sort(), ['code', 'error', 'ok']);
      assert.equal(r.code, 'failed');
      assert.match(r.error, /nothing was changed\. Restart TM Toolset and try again\.$/);
      assert.ok(!r.error.includes('Sam') && !r.error.includes(H.TOKEN));
    }
    const all = t.logs.join('\n');
    assert.ok(!all.includes('Sam Carter') && !all.includes(H.TOKEN) && !all.includes('secret'), all);
    assert.match(all, /ENOENT/);
  } finally { t.cleanup(); }
});

test("the engine's code and why are passed on as they are", async () => {
  const eng = H.stubEngine({ markClean: { ok: false, code: 'still-open-rows', error: 'Two rows still need a decision.', why: ['tool:supremo'] } });
  const t = H.setup({ engine: eng });
  try {
    const r = await t.call('scam:markClean', { jobId: JOB, couldNotCheckAccepted: 'yes', confirmed: 1 });
    assert.deepEqual(r, { ok: false, code: 'still-open-rows', error: 'Two rows still need a decision.', why: ['tool:supremo'] });
  } finally { t.cleanup(); }
});

test('markClean only passes true when the page sent true', async () => {
  let got = null;
  const eng = H.stubEngine({ markClean: (a) => { got = a; return { ok: true, data: {} }; } });
  const t = H.setup({ engine: eng });
  try {
    await t.call('scam:markClean', { jobId: JOB, couldNotCheckAccepted: 'true', confirmed: 1 });
    assert.deepEqual(got, { jobId: JOB, couldNotCheckAccepted: false, confirmed: false });
    await t.call('scam:markClean', { jobId: JOB, couldNotCheckAccepted: true, confirmed: true });
    assert.deepEqual(got, { jobId: JOB, couldNotCheckAccepted: true, confirmed: true });
  } finally { t.cleanup(); }
});

test('without Windows PowerShell every check says so plainly and nothing runs', async () => {
  const eng = H.stubEngine();
  const t = H.setup({ engine: eng, psAvailable: () => false, flags: { FIXES_ENABLED: true } });
  try {
    for (const [ch, args] of [['scam:profiles', {}], ['scam:quickCheck', {}], ['scam:fullScan', { jobId: JOB }], ['scam:checkAgain', { jobId: JOB }],
      ['scam:runAction', { jobId: JOB, findingId: FID, actionId: 'stop-process' }], ['scam:putBack', { jobId: JOB, entrySeq: 1 }]]) {
      const r = await t.call(ch, args);
      assert.equal(r.code, 'no-powershell', ch);
      assert.match(r.error, /^Windows PowerShell could not be found on this computer, so nothing was checked or changed\./);
    }
    assert.deepEqual(eng.seen, []);
    assert.deepEqual(t.calls, []);
    const s = await t.call('scam:status');
    assert.equal(s.ok, true);
    assert.equal(s.data.powershell, false);
  } finally { t.cleanup(); }
});

test('the real check for PowerShell: a path that does not exist means no PowerShell', async () => {
  const ipc = H.fakeIpc();
  H.IPC.register(ipc, { getDataDir: () => '/nonexistent', powershellPath: () => '/nonexistent/powershell.exe', tmLog: () => {} });
  const r = await ipc.handlers.get('scam:profiles')({ sender: H.fakeSender() }, {});
  assert.equal(r.code, 'no-powershell');
  const s = await ipc.handlers.get('scam:status')({ sender: H.fakeSender() }, {});
  assert.equal(s.data.powershell, false);
});

test('one scan or fix at a time', async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const eng = H.stubEngine({
    results: { ok: true, data: { job: { jobId: JOB, profileSid: H.SID, state: 'open' } } },
    fullScan: async () => { await gate; return { ok: true, data: {} }; },
  });
  const t = H.setup({ engine: eng });
  try {
    const first = t.call('scam:fullScan', { jobId: JOB });
    await new Promise((r) => setTimeout(r, 20));
    const second = await t.call('scam:checkAgain', { jobId: JOB });
    assert.equal(second.code, 'busy');
    const leave = await t.call('scam:runAction', { jobId: JOB, findingId: FID, actionId: 'leave', reason: 'work' });
    assert.equal(leave.code, 'busy');
    assert.equal(t.w.isBusy(), true);
    release();
    assert.equal((await first).ok, true);
    assert.equal(t.w.isBusy(), false);
  } finally { t.cleanup(); }
});

test('status: fixes off, the five check groups and by-hand steps for every action', async () => {
  const t = H.setup();
  try {
    const s = await t.call('scam:status');
    assert.equal(s.ok, true);
    assert.equal(s.data.fixesEnabled, false);
    assert.deepEqual(Object.keys(s.data.checkGroups).sort(), H.S.CHECK_GROUPS ? Object.keys(H.S.CHECK_GROUPS).sort() : []);
    for (const id of H.A.ACTION_IDS.concat(['put-back'])) {
      assert.ok(Array.isArray(s.data.byHand[id]) && s.data.byHand[id].length >= 2, id);
    }
  } finally { t.cleanup(); }
});

test('profiles: the account list never carries a folder path', async () => {
  const t = H.setup();
  try {
    const r = await t.call('scam:profiles');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.profiles, [{ key: H.SID, name: 'Sam Carter', lastUseUtc: '2026-12-19T09:00:00Z', likely: true }]);
    assert.ok(!JSON.stringify(r).includes('C:\\\\Users'));
  } finally { t.cleanup(); }
});

test('profiles: bad rows from the script are dropped', async () => {
  const ipc = H.fakeIpc();
  H.IPC.register(ipc, {
    getDataDir: () => '/nonexistent', tmLog: () => {}, psAvailable: () => true,
    readProfiles: async () => ({ profiles: [
      { sid: 'S-1-5-18', name: 'SYSTEM', path: 'C:\\Windows\\system32\\config\\systemprofile' },
      { sid: H.SID, name: 'Sam', path: '\\\\server\\share\\Sam' },
      { sid: H.SID, name: '', path: 'C:\\Users\\Sam' },
      { sid: 'S-1-5-21-1-2-3-1002', name: 'Alex Rowan', path: 'C:\\Users\\Alex Rowan', lastUseUtc: 'soon' },
    ] }),
  });
  const r = await ipc.handlers.get('scam:profiles')({ sender: H.fakeSender() }, {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.profiles, [{ key: 'S-1-5-21-1-2-3-1002', name: 'Alex Rowan', lastUseUtc: null, likely: true }]);
});

test('toolList and matchTool: public list data only', async () => {
  const t = H.setup();
  try {
    const l = await t.call('scam:toolList');
    assert.equal(l.ok, true);
    assert.equal(l.data.total, 280);
    assert.equal(l.data.remoteControl, 180);
    const m = await t.call('scam:matchTool', { text: 'any desk' });
    assert.equal(m.ok, true);
    assert.equal(m.data.matched, true);
    assert.deepEqual(Object.keys(m.data.best).sort(), ['id', 'kind', 'name', 'publisher', 'remoteControl']);
    assert.equal(m.data.best.id, 'anydesk');
    assert.match(m.data.best.publisher, /AnyDesk/);
    const none = await t.call('scam:matchTool', { text: 'qqqqzzzz' });
    assert.equal(none.data.matched, false);
  } finally { t.cleanup(); }
});
