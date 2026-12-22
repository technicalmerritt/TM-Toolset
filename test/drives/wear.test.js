'use strict';
// SATA SSD wear: read only where the make's meaning is known. Made-up drives only.
//   node --test test/drives/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const V = require('../../src/renderer/drive-verdict.js');

const drive = (model, attrs, extra) => Object.assign({ model, serial: 'S1', busType: 'SATA', mediaType: 'SSD', spindleSpeed: 0, health: 'Healthy', wearPct: 0,
  smartSource: 'ata-passthrough',
  smartAttributes: Object.entries(attrs).map(([id, [value, raw]]) => ({ id: Number(id), value, raw, worst: value, threshold: null })) }, extra);

// Published smartctl readings (linuxhw/SMART, smartmontools tickets): model, firmware,
// attribute, value, raw, and the % used the drive itself reports. No serial numbers.
const REAL = [
  ['Samsung SSD 870 EVO 2TB', 'SVT03B6Q', 177, 77, 407, 23],
  ['Samsung SSD 860 EVO 250GB', 'RVT04B6Q', 177, 85, 266, 15],
  ['CT500MX500SSD1', 'M3CR023', 202, 71, 29, 29],
  ['CT500MX500SSD1', 'M3CR023', 202, 252, 104, 100], // past its rated life: the value wraps round
  ['KINGSTON SUV400S37240G', '', 231, 44, 56, 56],
  ['KINGSTON SKC600512G', 'S4800105', 231, 88, 88, 12],
  ['KINGSTON SA400S37240G', 'SBFKB1E1', 231, 25, 75, 24],
  ['KINGSTON SA400S37240G', 'SBFKB1E1', 231, 100, 84, 15],
  ['KINGSTON SA400S37480G', 'SBFKB1D1', 231, 1, 99, 0], // nearly new: reading the value would condemn it
  ['PNY CS900 120GB SSD', 'CS900113', 231, 100, 83, 16],
  ['Patriot Burst 120GB', 'SBFM11.1', 231, 100, 21, 78],
  ['SK hynix SC311 SATA 128GB', '70000P10', 177, 87, 201, 13],
  ['INTEL SSDSC2BW120A4', 'DC32', 233, 58, 0, 41],
  ['WDC  WDS100T2B0A-00SM50', '401000WD', 230, 42, 0x2a2b1b5a2a2b, 27],
  ['WDC WDS100T2B0A-00SM50', 'X61130WD', 230, 100, 0x232c28502850, 40],
  ['Seagate BarraCuda 120 SSD ZA500CM10003', 'STES1020', 231, 100, 84, null], // firmware not in the list
  ['TOSHIBA KSG60ZMV256G M.2 2280 256GB', 'ABDA', 173, 184, 0, 17],
];
test('published readings from real drives come out right', () => {
  for (const [model, firmware, id, value, raw, used] of REAL) {
    const w = V.ssdWear(drive(model, { [id]: [value, raw] }, { firmware }));
    if (used == null) { assert.equal(w.sure, false, model + ' ' + firmware); continue; }
    assert.ok(Math.abs(w.used - used) <= 2, model + ' ' + firmware + ': read ' + w.used + ', drive says ' + used);
    assert.equal(w.from, 'drive');
    if (w.used > 15) assert.match(V.smartReasons(drive(model, { [id]: [value, raw] }, { firmware })).reasons.join(' '), /rated life/);
  }
});

test('models that can read too healthy say at least', () => {
  for (const [model, firmware, id, value, raw] of [['CT120BX500SSD1', 'M6CR013', 202, 73, 73], ['KINGSTON SA400S37240G', 'S1Z40102', 231, 60, 60]]) {
    const d = drive(model, { [id]: [value, raw] }, { firmware });
    assert.equal(V.ssdWear(d).atLeast, true, model);
    assert.match(V.smartReasons(d).reasons.join(' '), /At least \d+% of the drive’s rated life/);
    assert.equal(V.ssdWear(drive(model, { [id]: [100, 100] }, { firmware })).sure, false, 'at least 0% says nothing');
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
  assert.equal(V.ssdWear(drive('KINGSTON SA400S37240G', { 231: [0, 0] }, { firmware: 'SBFK62C3' })).sure, false, '0 is not filled in');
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

// ---- Found in review ----
const at = (id, value, raw, threshold, worst = value) => ({ id, value, raw, threshold, worst });
const withAttrs = (model, list, extra) => Object.assign(drive(model, {}, extra), { smartAttributes: list });

test('a life-left reading of plain 0 is never Healthy, and says why', () => {
  for (const [model, id, extra] of [['Samsung SSD 860 EVO 500GB', 177], ['INTEL SSDSC2BW240A4', 233], ['KINGSTON SA400S37240G', 231, { firmware: 'S3E00100' }]]) {
    for (const wearPct of [0, null]) {
      const d = drive(model, { [id]: [0, 0] }, Object.assign({ wearPct }, extra));
      assert.equal(V.smart(d).label, 'Caution', model);
      assert.match(V.smartReasons(d).reasons.join(' '), /reading is 0/);
      assert.equal(V.smartReasons(d).fault, false);
    }
  }
});

test('a Crucial at 0 with 100 used beside it is used up, not unclear', () => {
  const w = V.ssdWear(drive('CT1000BX500SSD1', { 202: [0, 100] }, { firmware: 'M6CR030' }));
  assert.equal(w.used, 100);
  assert.equal(w.zero, undefined);
  const k = V.ssdWear(drive('KINGSTON SUV400S37120G', { 231: [0, 104] }));
  assert.deepEqual([k.used, k.zero], [100, undefined], 'and a Kingston UV400');
});

test('light wear does not push a drive capped at Caution into Failing', () => {
  for (const v of [100, 98, 97, 90]) assert.equal(V.smart(withAttrs('Samsung SSD 860 EVO 500GB', [at(177, v, 1, null), at(190, 40, 60, 45)])).pct, 56, String(v));
});

test('worn out is not a fault, even when the reading reaches its own limit', () => {
  const r = V.smartReasons(withAttrs('CT500MX500SSD1', [at(202, 0, 103, 1)]));
  assert.equal(r.fault, false);
  assert.deepEqual(r.reasons.length, 1);
  assert.match(r.reasons[0], /all of its rated life/);
});

test('a known SSD keeps its wear when Windows calls it a hard disk', () => {
  assert.equal(V.smart(drive('Samsung SSD 860 EVO 500GB', { 177: [60, 1] }, { mediaType: 'HDD', wearPct: 40 })).pct, 60);
});

test('a hard disk in a dock is not called an SSD', () => {
  const d = withAttrs('WDC WD10SPZX-00Z10T0 USB Device', [at(3, 180, 1500, 21), at(9, 90, 9000, null)], { busType: 'USB', mediaType: 'Unspecified', spindleSpeed: 4294967295 });
  assert.equal(V.isSsd(d), false);
  assert.equal(V.ssdWear(d), null);
  assert.equal(V.isSsd({ model: 'ACME SSD 240GB', mediaType: 'Unspecified' }), true);
  assert.equal(V.isSsd({ model: 'ACME 240GB', mediaType: 'Unspecified' }), null);
});

test('wear that is the main reason for Caution is named', () => {
  const d = withAttrs('CT500MX500SSD1', [at(202, 86, 14, 1), at(199, 100, 2, null)]);
  assert.equal(V.smart(d).label, 'Caution');
  assert.match(V.smartReasons(d).reasons.join(' '), /14% of the drive’s rated life/);
});

test('a bare 0% from Windows and nothing else is Unknown, not 100%', () => {
  const d = drive('ACME SSD 240GB', {}, { smartSource: 'reliability-counter', temperatureC: null, powerOnHours: null, smartAttributes: [] });
  assert.equal(V.smart(d).pct, null);
  assert.equal(V.smart(Object.assign({}, d, { wearPct: 20 })).pct, 80);
});

test('a Kingston A400 that has not filled its reading in is not marked down', () => {
  for (const value of [0, 100]) {
    const d = withAttrs('KINGSTON SA400S37240G', [at(231, value, 0, 10)], { firmware: 'SBFK62C3' });
    assert.equal(V.smart(d).label, 'Healthy', String(value));
    assert.equal(V.smartReasons(d).fault, false);
    assert.equal(V.ssdWear(d).sure, false, 'and its life left is not known');
  }
});

test('a Kingston A400 on the reversed firmware reads the right way round', () => {
  // 68 published drives on 03070009: value is life left, raw is life used.
  for (const [value, raw, used] of [[99, 1, 1], [100, 0, 0], [81, 19, 19]]) {
    assert.equal(V.ssdWear(drive('KINGSTON SA400S37240G', { 231: [value, raw] }, { firmware: '03070009' })).used, used);
    // Firmware not known: the two numbers disagree, so it is not read at all.
    assert.equal(V.ssdWear(drive('KINGSTON SA400S37240G', { 231: [value, raw] }, { firmware: '' })).sure, false);
  }
});

test('Kingston Savage and KC400 keep their life left in the raw number', () => {
  assert.equal(V.ssdWear(drive('KINGSTON SHSS37A120G', { 231: [100, 78] }, { firmware: 'SAFM02.H' })).used, 22);
  assert.equal(V.ssdWear(drive('KINGSTON SKC400S37256G', { 231: [100, 90] }, { firmware: 'SAFM001B' })).used, 10);
  assert.equal(V.ssdWear(drive('KINGSTON SHSS37A120G', { 231: [100, 172] }, { firmware: 'SAFM00.r' })).sure, false);
});

test('a WD past its rated life is used up, not unclear', () => {
  const d = drive('WDC WDS240G2G0A-00JH30', { 230: [100, 134232307431957] }, { firmware: 'UF400400' });
  assert.deepEqual([V.ssdWear(d).used, V.ssdWear(d).zero], [100, undefined]);
  assert.equal(V.smart(d).label, 'Failing');
});

test('a drive Windows warns about is never Unknown', () => {
  for (const health of ['Warning', 'Unhealthy']) for (const mediaType of ['SSD', 'HDD']) {
    const d = drive('ACME 480GB', {}, { health, mediaType, smartSource: 'reliability-counter', temperatureC: null, powerOnHours: null, smartAttributes: [] });
    assert.equal(V.smart(d).pct, 40);
    assert.match(V.smartReasons(d).reasons.join(' '), new RegExp(health));
  }
});

test('a 0 from the drive never hides what Windows says', () => {
  const at100 = drive('Samsung SSD 860 EVO 500GB', { 177: [0, 2000] }, { wearPct: 100 });
  assert.deepEqual([V.ssdWear(at100).used, V.ssdWear(at100).zero, V.ssdWear(at100).sure], [100, undefined, true]);
  const at60 = V.ssdWear(drive('Samsung SSD 860 EVO 500GB', { 177: [0, 2000] }, { wearPct: 60 }));
  assert.deepEqual([at60.used, at60.zero, at60.sure], [60, true, true]);
});

test('wear is named beside a small fault when both count', () => {
  const d = withAttrs('CT500MX500SSD1', [at(202, 86, 14, 1), at(5, 100, 1, null)]);
  const r = V.smartReasons(d).reasons;
  assert.match(r[0], /bad sector/);
  assert.match(r.join(' '), /14% of the drive’s rated life/);
});

test('SSDs are known by name even when Windows has them wrong', () => {
  for (const m of ['CT256MX100SSD1', 'INTEL SSDSC2KW240H6']) {
    assert.equal(V.isSsd({ model: m, mediaType: 'Unspecified' }), true, m);
    assert.equal(V.smart(drive(m, { 9: [90, 20000] }, { mediaType: 'HDD', wearPct: 60 })).pct, 40, m);
  }
  assert.equal(V.smart(drive('ADATA SU650', { 9: [90, 20000] }, { mediaType: 'HDD', wearPct: 60 })).pct, 40);
  assert.equal(V.ssdWear(drive('ST1000DM010-2EP102', {}, { mediaType: 'HDD', spindleSpeed: 7200, wearPct: 50 })), null);
});
