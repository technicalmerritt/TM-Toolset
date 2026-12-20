'use strict';

// Adversarial: whose remote-control tool is it? Ours (the shop's Syncro and
// its Splashtop) must never shelter someone else's.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers.js');
const { S, d, file, svc, syncroRow, signed, bad, scan, runFixture, loadFixture, LONG_BEFORE, LATER, SUBDOMAIN_STANDIN } = H;

const SY = 'C:\\Program Files\\RepairTech\\Syncro\\Syncro.Service.exe';
const SR = 'C:\\Program Files (x86)\\Splashtop\\Splashtop Remote\\Server\\SRService.exe';
const AT = 'C:\\Program Files\\ATERA Networks\\AteraAgent\\AteraAgent.exe';
const syncroFile = file(SY, ['service'], signed('Servably, Inc.', { product: 'Syncro' }), [d(LONG_BEFORE, 'file-created')]);
const syncroSvc = svc('Syncro', 'Syncro', SY, [d(LONG_BEFORE, 'service-7045')]);
const merge = (a, b) => { const o = {}; for (const k of new Set(Object.keys(a).concat(Object.keys(b)))) o[k] = (a[k] || []).concat(b[k] || []); return o; };
const ours = () => loadFixture('ours-syncro-streamer.json').rows;

test('OWN-P1 our Syncro and its Streamer, here before: left alone, not offered for removal', () => {
  const r = runFixture('ours-syncro-streamer.json');
  for (const id of ['tool:syncro', 'tool:splashtop']) {
    const f = H.find(r, id);
    assert.equal(f.owner.owner, 'ours', id);
    assert.equal(f.status, 'left', id);
    assert.equal(f.offerRemoval, false, id);
  }
  H.tilesEqualRows(r, 'ours');
});

test('OWN-01 Splashtop SOS downloaded and run on the chosen day is NOT hidden behind our Streamer', () => {
  const r = runFixture('ours-plus-splashtop-sos.json');
  const f = H.find(r, 'tool:splashtop');
  const said = H.textOf(f);
  assert.match(said, /run since the chosen date/, 'the engine itself saw it run');
  assert.match(said, /downloaded since the chosen date/, 'and saw the fresh download');
  assert.notEqual(r.summary.headline, 'nothing-found', 'headline: "' + r.summary.text + '"');
  assert.notEqual(f.status, 'left', 'Splashtop row is status ' + f.status + ', severity ' + f.severity + ', owner ' + f.owner.owner);
  assert.notEqual(r.reinstall.level, 'no-reason-found', 'advice: ' + r.reinstall.text);
});

test('OWN-P2 Splashtop first installed since the date, beside our Syncro: needs a decision', () => {
  const r = scan({
    'remote.files': [syncroFile, file(SR, ['service'], signed('Splashtop Inc.', { product: 'Splashtop Streamer' }), [d(LATER, 'file-created')])],
    'remote.services': [syncroSvc, svc('SplashtopRemoteService', 'Splashtop Remote Service', SR, [d(LATER, 'service-7045')])],
    'remote.syncro': [syncroRow('HKLM32', [d(LONG_BEFORE, 'folder-created')])],
  }, { syncroMatched: true });
  const f = H.find(r, 'tool:splashtop');
  assert.equal(f.status, 'needs-decision');
  assert.equal(f.severity, 'action');
  assert.notEqual(f.owner.owner, 'ours');
});

test('OWN-P3 our Syncro plus a second, foreign RMM (Atera) since the date: Atera needs a decision', () => {
  const r = scan(merge(ours(), {
    'remote.files': [file(AT, ['service'], signed('Atera Networks Ltd', { product: 'AteraAgent' }), [d(LATER, 'file-created')])],
    'remote.services': [svc('AteraAgent', 'AteraAgent', AT, [d(LATER, 'service-7045')])],
  }), { syncroMatched: true });
  const atera = r.findings.find((f) => f.kind === 'remote-tool' && /atera/.test(f.id));
  assert.ok(atera, 'Atera has a row');
  assert.equal(atera.status, 'needs-decision');
  assert.equal(atera.severity, 'action');
  assert.notEqual(atera.owner.owner, 'ours');
  assert.equal(H.find(r, 'tool:syncro').status, 'left');
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('OWN-P4 a stranger\'s Syncro (account differs): action, and its Splashtop goes with it', () => {
  const r = runFixture('ours-syncro-streamer.json', { syncroMatched: false });
  const f = H.find(r, 'tool:syncro');
  assert.equal(f.status, 'needs-decision');
  assert.equal(f.severity, 'action');
  assert.equal(f.owner.syncroState, 'someone-elses');
  assert.notEqual(f.owner.owner, 'ours');
  assert.notEqual(H.find(r, 'tool:splashtop').owner.owner, 'ours');
});

test('OWN-P5 only a strict boolean true makes a Syncro ours', () => {
  for (const v of [undefined, null, 'true', 1, {}, [], { HKLM32: 'yes' }, { HKLM64: true }]) {
    const r = runFixture('ours-syncro-streamer.json', { syncroMatched: v });
    assert.notEqual(H.find(r, 'tool:syncro').owner.owner, 'ours', 'syncroMatched = ' + JSON.stringify(v));
  }
  const split = scan({ 'remote.files': [syncroFile], 'remote.services': [syncroSvc], 'remote.syncro': [syncroRow('HKLM32', [d(LONG_BEFORE, 'folder-created')]), syncroRow('HKLM64', [d(LATER, 'reg-key-lastwrite')])] }, { syncroMatched: { HKLM32: true, HKLM64: false } });
  assert.equal(H.find(split, 'tool:syncro').owner.syncroState, 'someone-elses', 'one of two installs is not ours');
  assert.notEqual(H.find(split, 'tool:syncro').owner.owner, 'ours');
});

test('OWN-P6 the Syncro check failed but the service is there: cannot tell, and the check is "could not check"', () => {
  const r = scan({ 'remote.files': [syncroFile], 'remote.services': [syncroSvc] }, { syncroMatched: true }, { checks: { 'remote.syncro': bad('remote.syncro', 'failed', 'access-denied') } });
  assert.notEqual(H.find(r, 'tool:syncro').owner.owner, 'ours');
  assert.equal(H.find(r, 'check:remote.syncro').status, 'could-not-check');
});

test('OWN-02 a single "true" must not vouch for a Syncro with no registry key and no account to compare', () => {
  const r = scan({ 'remote.files': [syncroFile], 'remote.services': [syncroSvc], 'remote.syncro': [syncroRow('none', [d(LONG_BEFORE, 'folder-created')])] }, { syncroMatched: true });
  const f = H.find(r, 'tool:syncro');
  assert.notEqual(f.owner.owner, 'ours', 'the row has regView "none" and shopSubdomain null: there was nothing to compare, yet it is labelled ' + f.owner.owner + ' (' + f.owner.basis + ')');
});

test('OWN-03 a Syncro install that appeared since the date and was then removed is not just "info"', () => {
  const leftover = { 'remote.syncro': [syncroRow('HKLM32', [d(LATER, 'reg-key-lastwrite'), d(LATER, 'folder-created')], { serviceNames: [], serviceRunning: false })] };
  const stranger = H.find(scan(leftover, { syncroMatched: false }), 'tool:syncro');
  assert.equal(stranger.firstSeen.timing, 'inside');
  assert.equal(stranger.severity, 'action', 'someone else\'s Syncro, first seen since the date, then removed: severity ' + stranger.severity);
  const unknown = H.find(scan(leftover, {}), 'tool:syncro');
  assert.notEqual(unknown.severity, 'info', 'a Syncro nobody compared, first seen since the date, then removed: severity ' + unknown.severity);
});

test('OWN-P7 overrides: a too-short reason is refused and said so; "ours" on a stranger\'s Syncro keeps the contradiction', () => {
  const short = runFixture('ours-syncro-streamer.json', { syncroMatched: false, overrides: { 'tool:syncro': { owner: 'ours', reason: 'x' }, __proto__: { owner: 'ours', reason: 'because' } } });
  assert.notEqual(H.find(short, 'tool:syncro').owner.owner, 'ours');
  assert.equal(H.find(short, 'tool:syncro').owner.override, null);
  assert.ok(short.problems.length > 0);
  const forced = runFixture('ours-syncro-streamer.json', { syncroMatched: false, overrides: { 'tool:syncro': { owner: 'ours', reason: 'customer said so' } } });
  const f = H.find(forced, 'tool:syncro');
  assert.ok(f.owner.override, 'the override is recorded');
  assert.ok(JSON.stringify(f.owner).includes('syncro-account-differs'), 'and what it contradicts is kept');
});

test('OWN-P8 the Syncro subdomain never appears in anything the judgement returns', () => {
  for (const extra of [{ syncroMatched: true }, { syncroMatched: false }, {}, { syncroMatched: false, overrides: { 'tool:syncro': { owner: 'ours', reason: 'customer said so' } } }]) {
    const r = runFixture('ours-plus-splashtop-sos.json', extra);
    assert.equal(JSON.stringify(r).includes(SUBDOMAIN_STANDIN), false);
  }
});

test('OWN-P9 stripMainOnly removes the subdomain from a sound remote.syncro check', () => {
  const c = H.ok('remote.syncro', [syncroRow('HKLM32', [])]);
  assert.equal(JSON.stringify(S.stripMainOnly(c)).includes(SUBDOMAIN_STANDIN), false);
});

test('OWN-04 stripMainOnly must not pass the subdomain through on a check it does not recognise (fail closed)', () => {
  const row = syncroRow('HKLM32', []);
  const shapes = {
    'rows is one object, not an array': { id: 'remote.syncro', status: 'ok', rows: row, coverageFrom: null, ms: 1, error: null },
    'id in the wrong case': { id: 'remote.Syncro', status: 'ok', rows: [row], coverageFrom: null, ms: 1, error: null },
    'id with a trailing space': { id: 'remote.syncro ', status: 'ok', rows: [row], coverageFrom: null, ms: 1, error: null },
    'row nested one level down': { id: 'remote.syncro', status: 'ok', rows: [[row]], coverageFrom: null, ms: 1, error: null },
  };
  const leaked = Object.entries(shapes).filter(([, c]) => JSON.stringify(S.stripMainOnly(c)).includes(SUBDOMAIN_STANDIN)).map(([k]) => k);
  assert.deepEqual(leaked, [], 'the subdomain survived stripMainOnly for: ' + leaked.join('; '));
});

test('OWN-05 contract problems never echo a field NAME from collector output (it could be the subdomain)', () => {
  const c = H.ok('remote.syncro', [Object.assign(syncroRow('HKLM32', []), { [SUBDOMAIN_STANDIN]: 1 })]);
  const problems = S.validateCheck(c).join(' ');
  assert.ok(problems.length > 0, 'the extra field is refused');
  assert.equal(problems.includes(SUBDOMAIN_STANDIN), false, problems);
});
