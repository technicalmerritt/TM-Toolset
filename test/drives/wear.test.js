'use strict';
// SATA SSD wear: read only where the make's meaning is known. Made-up drives only.
//   node --test test/drives/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const V = require('../../src/renderer/drive-verdict.js');

const drive = (model, attrs, extra) => Object.assign({ model, serial: 'S1', busType: 'SATA', mediaType: 'SSD', spindleSpeed: 0, health: 'Healthy', wearPct: 0,
  smartSource: 'ata-passthrough',
  smartAttributes: Object.entries(attrs).map(([id, [value, raw]]) => ({ id: Number(id), value, raw, worst: value, threshold: null })) }, extra);

test('the drive\'s own life left is used when Windows says 0', () => {
  for (const [model, attrs, used] of [
    ['CT500MX500SSD1', { 202: [70, 30] }, 30],
    ['Samsung SSD 860 EVO 500GB', { 177: [62, 700] }, 38],
    ['SAMSUNG MZ7LN256HMJP-000L7', { 177: [80, 200] }, 20],
    ['INTEL SSDSC2BW240A4', { 233: [55, 0] }, 45],
  ]) {
    const d = drive(model, attrs);
    assert.deepEqual(V.ssdWear(d), { used, from: 'drive', sure: true }, model);
    assert.equal(V.smart(d).pct, 100 - used, model);
    assert.match(V.smartReasons(d).reasons.join(' '), new RegExp(used + '% of the drive’s rated life'));
  }
});

test('the same number on a make that is not listed is never read as wear', () => {
  for (const [model, attrs] of [['ATP I-Temp SATA III 2.5 inch SSD', { 231: [38, 38] }], ['ACME SSD 240GB', { 177: [40, 1], 202: [40, 60], 231: [40, 0], 233: [40, 0] }], ['', { 231: [40, 0] }]]) {
    const w = V.ssdWear(drive(model, attrs));
    assert.equal(w.used, 0);
    assert.equal(w.sure, false, 'a bare 0 from Windows is not proof');
    assert.equal(V.ssdWear(drive(model, attrs, { wearPct: null })), null);
  }
});

test('a hard disk never has wear, whatever it reports', () => {
  const d = drive('ACME HDD 1TB', { 231: [35, 35], 177: [50, 0] }, { mediaType: 'HDD', spindleSpeed: 7200, wearPct: 0 });
  assert.equal(V.ssdWear(d), null);
  assert.equal(V.smart(d).pct, 100);
  assert.equal(V.ssdWear(drive('ACME 1TB', {}, { mediaType: 'Unspecified', spindleSpeed: 5400 })), null);
});

test('the worse of the two readings wins', () => {
  assert.equal(V.ssdWear(drive('Samsung SSD 860 EVO 500GB', { 177: [90, 1] }, { wearPct: 25 })).used, 25);
  assert.equal(V.ssdWear(drive('Samsung SSD 860 EVO 500GB', { 177: [60, 1] }, { wearPct: 25 })).used, 40);
  assert.deepEqual(V.ssdWear(drive('ACME SSD', {}, { wearPct: 25 })), { used: 25, from: 'windows', sure: true });
});

test('odd readings are ignored, not believed', () => {
  assert.equal(V.ssdWear(drive('CT500MX500SSD1', { 202: [70, 5] })).sure, false, 'the two figures disagree');
  assert.equal(V.ssdWear(drive('CT500MX500SSD1', { 202: [0, 120] })).used, 100, 'past its rated life');
  for (const v of [0, 101, 200, 253, null, '50']) assert.equal(V.ssdWear(drive('Samsung SSD 860 EVO 500GB', { 177: [v, 1] })).sure, false, String(v));
  assert.doesNotThrow(() => { V.ssdWear(null); V.ssdWear({}); V.ssdWear({ smartAttributes: [null], model: 5 }); });
});

test('all of the rated life used is said plainly, and is not called a fault', () => {
  const r = V.smartReasons(drive('CT500MX500SSD1', { 202: [0, 130] }));
  assert.match(r.reasons[0], /all of its rated life/);
  assert.equal(r.fault, false);
});

test('NVMe drives are unchanged', () => {
  const d = { model: 'X', busType: 'NVMe', health: 'Healthy', nvme: { percentageUsed: 40, availableSpare: 100, spareThreshold: 10, criticalWarning: 0, mediaErrors: 0 } };
  assert.equal(V.smart(d).pct, 60);
  assert.deepEqual(V.ssdWear(d), { used: 40, from: 'drive', sure: true });
});
