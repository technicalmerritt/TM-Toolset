'use strict';
// Drive Health: a low figure always says why. Made-up drives only.
//   node --test test/drives/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const V = require('../../src/renderer/drive-verdict.js');

const nvme = (nv, extra) => Object.assign({ model: 'Test NVMe', serial: 'S1', busType: 'NVMe', health: 'Healthy',
  nvme: Object.assign({ criticalWarning: 0, percentageUsed: 9, availableSpare: 100, spareThreshold: 10, mediaErrors: 0, temperatureC: 30 }, nv) }, extra);
const ata = (attrs, extra) => Object.assign({ model: 'Test SATA', serial: 'S2', busType: 'SATA', health: 'Healthy', wearPct: 0,
  smartAttributes: Object.entries(attrs).map(([id, raw]) => ({ id: Number(id), raw, value: 100, worst: 100, threshold: 5 })) }, extra);
const why = (d) => V.smartReasons(d);

test('the drive\'s own reliability warning is Failing, a fault, and explained first', () => {
  const d = nvme({ criticalWarning: 4, mediaErrors: 3 });
  assert.equal(V.smart(d).pct, 35);
  const r = why(d);
  assert.equal(r.fault, true);
  assert.match(r.reasons[0], /no longer reliable/);
  assert.match(r.reasons[1], /3 media errors/);
});

test('every kind of critical warning has its own line, unknown bits included', () => {
  for (const [bit, re] of [[1, /Spare space/], [4, /no longer reliable/], [8, /read-only/], [16, /power-loss/], [32, /0x20/], [64, /0x40/]]) {
    const d = nvme({ criticalWarning: bit });
    assert.equal(V.smart(d).label, 'Failing', 'bit ' + bit);
    assert.equal(why(d).fault, true);
    assert.match(why(d).reasons[0], re);
  }
});

test('too hot is Caution, not a failing drive', () => {
  const d = nvme({ criticalWarning: 2 });
  assert.equal(V.smart(d).label, 'Caution');
  assert.equal(why(d).fault, false);
  assert.match(why(d).reasons[0], /temperature/);
  assert.equal(V.smart(nvme({ criticalWarning: 6 })).pct, 35, 'with another warning it is still Failing');
});

test('SATA: each kind of error is explained and counted', () => {
  assert.match(why(ata({ 197: 1 })).reasons[0], /^1 sector is waiting/);
  assert.match(why(ata({ 197: 1200 })).reasons[0], /^1,200 sectors are waiting/);
  assert.match(why(ata({ 198: 2 })).reasons[0], /2 errors it could not correct/);
  assert.match(why(ata({ 5: 4 })).reasons[0], /4 bad sectors/);
  assert.equal(why(ata({ 199: 9 })).fault, false, 'cable errors are not a drive fault');
});

test('worn but not faulty: explained, and still allowed a life estimate', () => {
  const r = why(nvme({ percentageUsed: 40 }));
  assert.equal(r.fault, false);
  assert.match(r.reasons.join(' '), /40% of the drive’s rated life is used/);
});

test('low spare space above the drive\'s own limit is Caution, never Healthy and never Failing by itself', () => {
  for (const [spare, pct] of [[84, 84], [60, 60], [29, 55]]) {
    const d = nvme({ availableSpare: spare, percentageUsed: 2 });
    assert.equal(V.smart(d).pct, pct);
    assert.equal(V.smart(d).label, 'Caution');
    assert.match(why(d).reasons[0], new RegExp('down to ' + spare + '%'));
  }
  assert.equal(V.smart(nvme({ availableSpare: 10 })).pct, 20, 'at the limit it is Failing');
  assert.equal(V.smart(nvme({ availableSpare: 97, percentageUsed: 0 })).pct, 100);
});

test('a healthy drive has nothing to explain', () => {
  assert.deepEqual(why(nvme({})), { reasons: [], fault: false });
  assert.deepEqual(why(ata({ 5: 0, 197: 0 })), { reasons: [], fault: false });
  assert.doesNotThrow(() => { why(null); why({}); why({ smartAttributes: [null] }); });
});

test('no drive below Healthy is ever left without a reason', () => {
  const drives = [];
  for (const cw of [0, 1, 2, 4, 8, 16, 32]) for (const used of [0, 9, 16, 60, 110]) for (const spare of [100, 60, 10, 0]) for (const e of [0, 1, 5, 900]) for (const health of ['Healthy', 'Warning'])
    drives.push(nvme({ criticalWarning: cw, percentageUsed: used, availableSpare: spare, mediaErrors: e }, { health }));
  for (const id of [5, 187, 197, 198, 199]) for (const n of [1, 3, 50]) for (const wearPct of [0, 9, 30]) drives.push(ata({ [id]: n }, { wearPct }));
  let low = 0;
  for (const d of drives) {
    const s = V.smart(d);
    if (s.pct == null || s.pct >= 85) continue;
    low++;
    assert.ok(why(d).reasons.length, 'no reason for ' + s.pct + '%: ' + JSON.stringify(d.nvme || d.smartAttributes) + ' wear ' + d.wearPct);
  }
  assert.ok(low > 500);
});

test('reliability degraded matches Hard Disk Sentinel at 35%, whatever the media error count', () => {
  for (const mediaErrors of [0, 1, 3, 35, 100000]) {
    const d = nvme({ criticalWarning: 4, percentageUsed: 9, mediaErrors });
    assert.equal(V.smart(d).pct, 35, String(mediaErrors));
    assert.equal(V.smart(d).label, 'Failing');
    assert.equal(V.smartReasons(d).fault, true);
  }
  // A worse reading still wins, and the more serious warnings stay lower.
  assert.equal(V.smart(nvme({ criticalWarning: 4, percentageUsed: 80 })).pct, 20);
  assert.equal(V.smart(nvme({ criticalWarning: 5, availableSpare: 5 })).pct, 20);
  for (const cw of [1, 8, 12, 16]) assert.equal(V.smart(nvme({ criticalWarning: cw })).pct, 25, String(cw));
});
