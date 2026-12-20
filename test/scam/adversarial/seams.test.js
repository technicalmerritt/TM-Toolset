'use strict';

// Adversarial: do the pieces line up, and is the wording fit for a technician?

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers.js');
const { S, J, scan } = H;
const src = (name) => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'src', 'main', 'scam', name), 'utf8');

test('SEAM-P1 every row field judge.js reads off a row variable exists in the contract', () => {
  const known = new Set();
  for (const shape of Object.values(S.ROWS)) for (const k of Object.keys(shape.fields)) known.add(k);
  for (const k of ['utc', 'source', 'id', 'status', 'rows', 'coverageFrom', 'ms', 'error', 'truncated']) known.add(k);
  // Names read off a row variable (r.x, row.x, c.row.x) in the judgement.
  const text = src('judge.js');
  const read = new Set();
  for (const m of text.matchAll(/\b(?:r|row)\.([a-zA-Z]+)\b/g)) read.add(m[1]);
  const notRowFields = new Set(['length', 'map', 'filter', 'some', 'includes', 'push', 'slice', 'join', 'forEach', 'find', 'concat', 'sort', 'id', 'level', 'text', 'details', 'findingIds', 'ok', 'reason', 'resets', 'precision', 'trim', 'toLowerCase', 'replace', 'test', 'tool', 'finding', 'remoteControl', 'reasons', 'name', 'tier', 'kind', 'disguised', 'claimsToBe', 'note', 'local', 'state', 'match', 'checkId', 'key', 'what', 'extra', 'summary', 'counts', 'findings', 'reinstall', 'problems', 'sessions', 'timeline', 'newPrograms', 'context', 'syncro', 'facts']);
  const unknown = Array.from(read).filter((k) => !known.has(k) && !notRowFields.has(k));
  assert.deepEqual(unknown, [], 'read from a row but not a contract field (or add to the allow-list if it is not a row): ' + unknown.join(', '));
});

test('SEAM-P2 the engine never writes to the console and never names the shop subdomain field outside the contract', () => {
  for (const f of ['judge.js', 'owner.js', 'timeline.js', 'identify.js', 'schema.js']) assert.doesNotMatch(src(f), /console\.|process\.std(out|err)/, f);
  for (const f of ['judge.js', 'owner.js', 'timeline.js', 'identify.js']) assert.doesNotMatch(src(f), /shopSubdomain/, f + ' must not read the subdomain');
});

test('SEAM-P3 every check id has a title and a meaning for "empty", and every collector\'s checks are in CHECKS', () => {
  for (const id of S.CHECK_IDS) { assert.ok(S.CHECKS[id].title, id); assert.ok(S.CHECKS[id].emptyMeans, id); }
  for (const c of Object.values(S.COLLECTORS)) for (const id of c.checks) assert.ok(S.CHECKS[id], id);
});

test('SEAM-01 the reasons on a "clear" row are plain English, with no code names in them', () => {
  const r = scan({});
  const odd = [];
  for (const f of r.findings) for (const w of f.why) {
    if (/\b[A-Z]{3,}_[A-Z_]{2,}\b|\.pf\b|= skipped|not-applicable/.test(w)) odd.push(f.id + ': ' + w);
  }
  assert.deepEqual(odd, []);
});

test('SEAM-02 an error code\'s meaning matches the status it is used with', () => {
  // FAIL_CODES in the contract say which statuses a code belongs to; validateCheck should hold a check to it.
  const pairs = [['skipped', 'access-denied'], ['failed', 'not-applicable'], ['timedOut', 'not-applicable'], ['failed', 'budget'], ['skipped', 'script-timeout']];
  const accepted = pairs.filter(([status, error]) => S.validateCheck(H.bad('newprog.pca', status, error)).length === 0).map((p) => p.join('+'));
  assert.deepEqual(accepted, [], 'status+code pairs the contract accepts');
});

test('SEAM-P4 on a busy scan, the judgement reads no row field that the contract does not define', () => {
  const { d, proc, liveSvc, auto, pca, fw, pf, signed, LATER, INSIDE, DL, SID } = H;
  const unknown = new Set();
  const skip = new Set(['toJSON', 'then', 'constructor', 'hasOwnProperty', 'toString', 'valueOf']);
  const watch = (checkId, row) => {
    const shape = S.CHECKS[checkId].row;
    const fields = new Set(Object.keys(S.ROWS[shape].fields));
    return new Proxy(row, { get(t, k, rcv) { if (typeof k === 'string' && !fields.has(k) && !skip.has(k)) unknown.add(shape + '.' + k); return Reflect.get(t, k, rcv); } });
  };
  const all = {};
  for (const name of ['ours-plus-splashtop-sos.json', 'oem-tools-updated.json', 'supremo-old-install-log-inside.json', 'undated-download.json', 'msi-entry-resettable-dates.json']) {
    for (const [k, v] of Object.entries(H.loadFixture(name).rows)) all[k] = (all[k] || []).concat(v);
  }
  all['quick.processes'] = [proc(6000, 'AnyDesk.exe', DL + 'AnyDesk.exe', 1, SID, signed('AnyDesk Software GmbH', { product: 'AnyDesk' }), INSIDE)];
  all['quick.services'] = [liveSvc('AnyDesk', 'AnyDesk Service', 6001, 'C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe')];
  all['remote.autoruns'] = (all['remote.autoruns'] || []).concat([auto('scheduled-task', 'machine', '\\Updater', 'Updater', DL + 'upd.exe', [d(LATER, 'reg-key-lastwrite')])]);
  all['newprog.pca'] = [pca(DL + 'helper-tool.exe', [d(LATER, 'pca-last-launch')])];
  all['newprog.firewall'] = [fw('{A}', 'helper', DL + 'helper-tool.exe', [d(LATER, 'event-time')])];
  all['remote.prefetch'] = [pf('ANYDESK.EXE', '12345678', INSIDE, LATER)];
  const checks = H.checksFor(all).map((c) => Object.assign({}, c, { rows: c.rows.map((r) => watch(c.id, r)) }));
  const r = J.judgeScan({ checks, sinceUtc: H.SINCE, scanUtc: H.SCAN, host: H.HOST, syncroMatched: true, typedName: 'helper' });
  assert.ok(r.findings.some((f) => f.id === 'tool:anydesk'));
  assert.deepEqual(Array.from(unknown), []);
  H.tilesEqualRows(r, 'busy scan');
});
