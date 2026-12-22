'use strict';

// Repair Windows files (Stage 3): the main-process sentences in rules.js
// (availability, the ISO choice, the question, main's dialog, the result card
// and the ticket note), checked against the approved sample (21 Dec) and the
// design (sections 4.3, 4.4, 5.1, 5.4). TEST CODE, never shipped.
//
// Run: node --test test/repair-files/rules-main.test.js
// All data is made up. NOTHING HERE HAS RUN ON WINDOWS.

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('./main-fixtures.js');

const { rules, record, library, isoEntry, checkResult, benchPlan, clone } = F;
const CUST = { family: 11, name: '26H2', build: 26300, ubr: 7000, arch: 'x64', edition: 'Professional', lang: '0809' };

test('isoFamily: the 24H2 line takes one set of repair files, others stand alone', () => {
  assert.equal(rules.isoFamily(26100), 26100);
  assert.equal(rules.isoFamily(26200), 26100);
  assert.equal(rules.isoFamily(26300), 26100);
  assert.equal(rules.isoFamily(22631), 22621);
  assert.equal(rules.isoFamily(19045), 19041);
  assert.equal(rules.isoFamily(27000), 27000);
  assert.equal(rules.isoFamily('nonsense'), 0);
});

test('isoWords and langOf', () => {
  assert.equal(rules.isoWords({ build: 26300 }), 'Windows 11 26H2');
  assert.equal(rules.isoWords({ build: 19045 }), 'Windows 10 22H2');
  assert.equal(rules.isoWords({ build: 27123 }), 'Windows 11 build 27123');
  assert.equal(rules.langOf('0809'), 'en-GB');
  assert.equal(rules.langOf('0409'), 'en-US');
  assert.equal(rules.langOf('0407'), '');
});

test('matchIso: exact build first, then the nearest update level, then verified', () => {
  const lib = library([
    isoEntry({ file: 'b.iso', info: { build: 26100, ubr: 7000 } }),
    isoEntry({ file: 'c.iso', info: { build: 26300, ubr: 6000 } }),
    isoEntry({ file: 'd.iso', info: { build: 26300, ubr: 7200 }, verified: false }),
    isoEntry({ file: 'e.iso', info: { build: 26300, ubr: 6800 } }),
  ]);
  const m = rules.matchIso(lib, CUST);
  assert.equal(m.file, 'd.iso', 'exact build beats 26100; 200 away beats 1000 away; on a tie the higher update level wins before verified');
  // a tie on distance: the higher update level wins
  const tie = rules.matchIso(library([isoEntry({ file: 'lo.iso', info: { ubr: 6900 } }), isoEntry({ file: 'hi.iso', info: { ubr: 7100 } })]), CUST);
  assert.equal(tie.file, 'hi.iso');
  // a tie on everything: verified wins, then the file name
  const v = rules.matchIso(library([isoEntry({ file: 'a.iso', verified: false }), isoEntry({ file: 'z.iso' })]), CUST);
  assert.equal(v.file, 'z.iso');
  const exact = rules.matchIso(library([isoEntry()]), CUST);
  assert.equal(exact.sameLevel, true);
  assert.equal(exact.sameLang, true);
  assert.equal(exact.path, F.ISO_DIR + '\\' + F.ISO_FILE, 'the path stays in main');
});

test('matchIso: refuses the wrong processor, family, edition, image file or a changed file', () => {
  const none = (e) => rules.matchIso(library([isoEntry(e)]), CUST);
  assert.equal(none({ info: { arch: 'arm64' } }), null);
  assert.equal(none({ info: { build: 22631 } }), null);
  assert.equal(none({ info: { editions: ['Home'] } }), null);
  assert.equal(none({ info: { imageFile: 'install.swm' } }), null);
  assert.equal(none({ size: -1 }), null);
  assert.equal(rules.matchIso(library([Object.assign(isoEntry(), { info: null })]), CUST), null, 'listEntries drops info when the size changed');
  assert.equal(rules.matchIso({ ok: false }, CUST), null);
  assert.equal(rules.matchIso(library(), null), null);
  // an edition list that is missing does not refuse (the engine checks the image after mounting)
  assert.ok(none({ info: { editions: [] } }));
  // a different language is a warning, not a refusal
  assert.equal(none({ info: { lang: 'en-US' } }).sameLang, false);
});

test('filesAvailability: every refusal, in the design order', () => {
  const lib = library();
  const code = (over, l) => rules.filesAvailability(record(over), l || lib).code;
  const sys = (f) => Object.assign(rules.cleanFacts(checkResult().facts), f);
  assert.equal(code({}), '');
  assert.equal(code({ stopped: true }), 'check-incomplete');
  assert.equal(code({ sys: null }), 'check-incomplete');
  assert.equal(code({ sys: sys({ budget: 'out' }) }), 'check-incomplete');
  assert.equal(code({ versions: { bench: null, customer: null } }), 'check-incomplete');
  assert.equal(code({ mode: 'rescue' }), 'files-bench-only');
  assert.equal(code({ sys: sys({ conversion: 'busy' }) }), 'bitlocker-busy');
  assert.equal(code({ sys: sys({ conversion: 'unknown' }) }), 'bitlocker-busy');
  assert.equal(code({ health: 'failing' }), 'drive-failing');
  assert.equal(code({ versions: { bench: Object.assign({}, CUST, { arch: 'arm64' }), customer: CUST } }), 'arch-unsupported');
  assert.equal(code({ gate: 'older' }), 'older-windows');
  assert.equal(code({ gate: 'behind' }), 'behind-updates');
  assert.equal(code({ gate: 'too-old' }), 'win-too-old');
  assert.equal(code({ gate: 'unknown' }), 'version-unknown');
  assert.equal(code({ gate: 'banana' }), 'version-unknown');
  assert.equal(code({ sys: sys({ hibernated: 'yes' }) }), 'hibernated');
  assert.equal(code({ sys: sys({ hibernated: 'unknown' }) }), 'hibernate-unsure');
  assert.equal(code({ sys: sys({ dirty: 'yes' }) }), 'dirty-volume');
  assert.equal(code({ sys: sys({ freeGB: 3 }) }), 'low-space-disk');
  assert.equal(code({ sys: sys({ benchFreeGB: 2 }) }), 'low-space-bench');
  assert.equal(code({ sys: sys({ freeGB: -1, benchFreeGB: -1 }) }), '', 'a size not read does not refuse (the engine checks again)');
  assert.equal(code({ sys: sys({ dism: false }) }), 'no-dism');
  assert.equal(code({ sys: sys({ sfc: false }) }), 'no-sfc');
  assert.equal(code({}, library([])), 'no-iso');
  assert.equal(code({}, library([isoEntry({ path: 'E:\\Installers\\' + F.ISO_FILE })])), 'iso-on-target', 'the ISO on the customer\'s own Windows drive');
  // order: the first that applies
  assert.equal(code({ stopped: true, mode: 'rescue', health: 'failing' }), 'check-incomplete');
  assert.equal(code({ mode: 'rescue', health: 'failing' }), 'files-bench-only');
  assert.equal(code({ health: 'failing', gate: 'older' }), 'drive-failing');
  assert.equal(code({ gate: 'older', sys: sys({ hibernated: 'yes' }) }), 'older-windows');
});

test('filesMessage: fill-ins and fallbacks, never a raw code', () => {
  const rec = record();
  assert.equal(rules.filesMessage('no-iso', rec), 'There is no matching Windows ISO in the installer library. It needs Windows 11 26H2, 64-bit. Add one on the Boot drive tab, then check again.');
  assert.match(rules.filesMessage('no-source-edition', rec), /Pro/);
  assert.doesNotMatch(rules.filesMessage('no-source-edition', rec), /\{edition\}/);
  assert.equal(rules.filesMessage('something-new', rec), rules.MESSAGES['files-failed']);
  assert.equal(rules.filesMessage('engine-error', rec), rules.MESSAGES['files-failed']);
  assert.equal(rules.filesMessage('older-windows', rec), 'This PC\'s Windows is older than the customer\'s. Update this PC first.');
  assert.match(rules.filesMessage('files-lost', rec), /may have been changed/);
  for (const c of rules.FILES_REFUSALS.concat(['no-check', 'other-job', 'no-powershell', 'no-dialog', 'timeout', 'files-lost', 'check-incomplete'])) {
    const m = rules.filesMessage(c, rec);
    assert.ok(m && !/[{}]/.test(m), c + ' has a full sentence');
  }
});

test('the check card: fileRepair and Try next (sample 6a, 6b, 6c)', () => {
  const plan = benchPlan();
  const rec = record({}, plan);
  const pc = (data, av, extra) => rules.publicCheck(data, plan, Object.assign({ now: F.NOW, files: av }, extra || {}));
  // available
  const av = rules.filesAvailability(rec, library());
  let p = pc(checkResult(), av);
  assert.equal(p.fileRepair.shown, true);
  assert.equal(p.fileRepair.available, true);
  assert.equal(p.fileRepair.source, 'Windows 11 26H2');
  assert.equal(p.fileRepair.why, '');
  assert.equal(p.fileRepair.note, '');
  const step = p.next.find((s) => s.text === 'Repair Windows files');
  assert.deepEqual(step, { text: 'Repair Windows files', small: 'Use the button below. It changes the customer\'s disk, so take the image first.' });
  assert.ok(!JSON.stringify(p.fileRepair).includes(F.ISO_FILE), 'never the ISO file name');
  assert.ok(!JSON.stringify(p).includes(':\\'), 'never a path');
  // older bench PC (6b)
  const older = rules.filesAvailability(record({ gate: 'older' }, plan), library());
  p = pc(checkResult({ gate: 'older' }), older);
  assert.equal(p.fileRepair.available, false);
  assert.equal(p.fileRepair.why, 'older-windows');
  assert.equal(p.fileRepair.note, 'Not available. This PC\'s Windows is older than the customer\'s. Update this PC first.');
  assert.equal(p.fileRepair.ask, null);
  // no ISO (6c)
  const noIso = rules.filesAvailability(rec, library([]));
  p = pc(checkResult(), noIso);
  assert.equal(p.fileRepair.why, 'no-iso');
  const isoStep = p.next.find((s) => /ISO/.test(s.text));
  assert.equal(isoStep.text, 'Add a matching Windows ISO to the installer library, then repair Windows files');
  assert.match(isoStep.small, /^It needs Windows 11 26H2/);
  // no availability worked out (switched off): today's card, no button
  p = pc(checkResult(), undefined);
  assert.equal(p.fileRepair.shown, false);
  assert.ok(!p.next.some((s) => s.text === 'Repair Windows files'));
  // closing line once a repair has run on this disk
  assert.equal(pc(checkResult(), av).noteLines.closing, 'Nothing was changed on the disk.');
  assert.equal(pc(checkResult(), av, { repaired: true }).noteLines.closing, 'The check itself changed nothing. A Windows file repair was run on this disk earlier: see its own note.');
});

test('the question (sample frame 1)', () => {
  const rec = record();
  const av = rules.filesAvailability(rec, library([isoEntry({ info: { ubr: 6000 } })]));
  const a = rules.filesAsk(rec, av);
  assert.equal(a.title, 'Repair Windows files?');
  assert.equal(a.message, 'This runs Windows\' own file repair against Windows 11 26H2 on E: (Samsung SSD 870 EVO 500 GB, in the USB caddy). First DISM mends the store of Windows parts, then SFC puts back damaged system files. It changes the customer\'s disk and can take an hour.');
  assert.equal(a.isoLine, 'Repair files come from a matching Windows ISO in the installer library. Found: Windows 11 26H2.');
  assert.equal(a.warn, 'This ISO isn\'t at the same update level as the customer\'s Windows, so Windows may say it couldn\'t find the repair files.');
  assert.equal(a.tick, 'I have an image or a copy of the customer\'s data.');
  assert.equal(a.tickSmall, 'That is the only undo.');
  assert.equal(a.ok, 'Repair Windows files');
  assert.equal(a.bitlocker, '');
  // same level: no warning; a different language: its own warning
  assert.equal(rules.filesAsk(rec, rules.filesAvailability(rec, library())).warn, '');
  assert.match(rules.filesAsk(rec, rules.filesAvailability(rec, library([isoEntry({ info: { lang: 'en-US' } })]))).warn, /same language/);
  assert.ok(rules.filesAsk(record({ bitlocker: true }), av).bitlocker.length > 0);
});

test('main\'s own dialog (design 5.4)', () => {
  const c = rules.filesConfirm(record());
  assert.equal(c.message, 'Repair Windows files on disk 2?');
  assert.equal(c.detail.split('\n')[0], 'Samsung SSD 870 EVO, 500 GB');
  assert.equal(c.detail.split('\n')[1], 'Windows 11 26H2 on E:');
  assert.match(c.detail, /keep this PC on mains power/);
  assert.equal(c.ok, 'Repair Windows files');
  assert.equal(c.tick, 'I have an image or a copy of the customer\'s data');
});

const cleanRun = (over) => rules.cleanFilesResult(F.filesResult(over));
const av0 = () => rules.filesAvailability(record(), library());

test('result card 1 and the ticket note (sample frames 3 and 5)', () => {
  const r = rules.publicFiles(cleanRun(), record(), av0());
  assert.equal(r.card.headline, 'Windows file repair ran to the end');
  assert.equal(r.card.tone, 'ok');
  assert.equal(r.card.sub, 'Files on the customer\'s disk may have been changed. This doesn\'t show that the PC will start: put the drive back and start it to find out.');
  assert.deepEqual(r.card.rows.map((x) => [x.name, x.text, x.pill[0]]), [
    ['DISM, 31 min', 'Windows found 14 damaged parts and repaired all of them.', 'Repaired'],
    ['SFC, 12 min', 'Windows found damaged system files and repaired them.', 'Repaired'],
  ]);
  assert.equal(r.card.isoLine, 'Repair files came from a Windows 11 26H2 ISO.');
  assert.equal(r.card.next, 'put the drive back in the PC and start it.');
  assert.equal(r.card.again, true);
  assert.deepEqual(r.noteLines, {
    opening: 'Ran Windows\' own file repair against Windows 11 26H2 on a Samsung SSD 870 EVO 500 GB, on the bench with the drive connected to a bench PC.',
    rows: [
      { label: 'DISM', text: 'Windows found 14 damaged parts and repaired all of them.' },
      { label: 'SFC', text: 'Windows found damaged system files and repaired them.' },
    ],
    closing: 'Repair files came from a Windows 11 26H2 ISO. Files on the disk may have been changed. The PC has not been started yet, so this doesn\'t show it will start.',
  });
  assert.equal(r.wrote, true);
});

test('result card 2: no repair files, a different update level', () => {
  const r = rules.publicFiles(cleanRun({
    dism: { ran: true, exit: '800F081F', outcome: 'no-source', found: -1, fixed: -1, mins: 18 },
    sfc: { ran: true, exit: '00000000', outcome: 'unfixed', cannot: 3, repaired: 0, mins: 11 },
    iso: { build: 26300, ubr: 6000, lang: 'en-GB', sameLevel: false },
  }), record(), av0());
  assert.equal(r.card.headline, 'Windows file repair ran to the end');
  assert.equal(r.card.tone, 'warn');
  assert.deepEqual(r.card.rows.map((x) => [x.name, x.text, x.small, x.pill[0]]), [
    ['DISM, 18 min', 'Windows couldn\'t find the repair files it needed in the ISO.', 'This is common when the ISO isn\'t at the same update level or language as the customer\'s Windows.', 'No repair files'],
    ['SFC, 11 min', 'Windows found damaged system files and couldn\'t repair 3 of them.', '', 'Not repaired'],
  ]);
  assert.equal(r.card.isoLine, 'Repair files came from a Windows 11 26H2 ISO, at a different update level from the customer\'s Windows.');
  assert.equal(r.card.next, 'for a better match, add an ISO made for the same Windows update level, then check and repair again.');
  assert.equal(r.card.again, false);
});

test('result card 3: stopped after DISM', () => {
  const r = rules.publicFiles(cleanRun({
    ok: true, stage: 'dism', stopped: true,
    dism: { ran: true, exit: '00000000', outcome: 'clean', found: 0, fixed: 0, mins: 26 },
    sfc: { ran: false, exit: '', outcome: 'stopped', cannot: -1, repaired: -1, mins: 0 },
  }), record(), av0());
  assert.equal(r.card.headline, 'Windows file repair was stopped after the first step');
  assert.deepEqual(r.card.rows.map((x) => [x.name, x.text, x.pill[0]]), [
    ['DISM, 26 min', 'Windows found no damage in its store of parts.', 'No damage'],
    ['SFC', 'Not run, because you stopped it after DISM.', 'Not run'],
  ]);
  assert.equal(r.card.next, '');
  assert.equal(r.stopped, true);
  assert.match(r.noteLines.opening, / It was stopped after the first step\.$/);
});

test('result card 4: timed out (and main\'s own "lost track" card)', () => {
  const r = rules.publicFiles(cleanRun({
    ok: false, code: 'timeout', stage: 'dism',
    dism: { ran: true, exit: '', outcome: 'timeout', found: -1, fixed: -1, mins: 180 },
    sfc: { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: 0 },
  }), record(), av0());
  assert.equal(r.card.headline, 'Windows file repair did not finish');
  assert.deepEqual(r.card.rows.map((x) => [x.name, x.text, x.pill[0]]), [
    ['DISM, 180 min', 'It was still running after 3 hours and was stopped. The state of Windows on the disk is not known.', 'Timed out'],
    ['SFC', 'Not run, because of how the first step ended.', 'Not run'],
  ]);
  assert.equal(r.card.next, 'press Look again, then Check this Windows, before trying anything else on this disk.');
  assert.equal(r.card.again, false);
  assert.match(r.noteLines.opening, / It did not finish\.$/);
  // main's card when the engine was lost during SFC
  const e = rules.publicFiles(null, record(), av0(), { ended: 'sfc', dismMins: 30, sfcMins: 4 });
  assert.equal(e.card.headline, 'Windows file repair did not finish');
  assert.equal(e.card.rows[0].pill[0], 'Finished');
  assert.equal(e.card.rows[1].text, 'TM Toolset lost track of it before it finished. The state of Windows on the disk is not known.');
  assert.equal(e.card.rows[1].name, 'SFC, 4 min');
  assert.equal(e.card.isoLine, 'Repair files came from a Windows 11 26H2 ISO.');
  assert.equal(e.card.next, 'press Look again, then Check this Windows, before trying anything else on this disk.');
});

test('DISM partly, SFC pending, drive errors', () => {
  const card = (d, s) => rules.publicFiles(cleanRun({ dism: Object.assign({ ran: true, exit: '00000000', found: -1, fixed: -1, mins: 5 }, d), sfc: Object.assign({ ran: true, exit: '00000000', cannot: -1, repaired: -1, mins: 5 }, s || { outcome: 'clean' }) }), record(), av0()).card;
  assert.equal(card({ outcome: 'partly', found: 5, fixed: 2 }).rows[0].text, 'Windows found 5 damaged parts and repaired 2.');
  assert.equal(card({ outcome: 'partly', found: 1, fixed: 0 }).rows[0].text, 'Windows found 1 damaged part and couldn\'t repair it.');
  assert.equal(card({ outcome: 'repaired', found: 1, fixed: 1 }).rows[0].text, 'Windows found 1 damaged part and repaired it.');
  assert.equal(card({ outcome: 'io-error' }).next, 'check the drive\'s health on the Drives tab before anything else on this disk.');
  const p = card({ outcome: 'clean' }, { outcome: 'pending' });
  assert.match(p.next, /^if an update was part-way through/);
  assert.equal(p.rows[1].pill[0], 'Update pending');
});

test('no page or note string says "fixed"; tails are cleaned of paths', () => {
  const outs = [];
  for (const d of rules.DISM_OUTCOMES) for (const s of rules.SFC_OUTCOMES) {
    outs.push(rules.publicFiles(cleanRun({ dism: { ran: true, outcome: d, found: 3, fixed: 1, mins: 2 }, sfc: { ran: true, outcome: s, cannot: 2, repaired: 1, mins: 2 } }), record(), av0()));
  }
  outs.push(rules.publicFiles(null, record(), av0(), { ended: 'dism' }));
  for (const o of outs) {
    const words = JSON.stringify([o.card, o.noteLines]);
    assert.doesNotMatch(words, /\bfixed\b/i);
    assert.doesNotMatch(JSON.stringify(o.noteLines), /\[path\]|restore operation|Windows Resource Protection/);
  }
  const t = rules.publicFiles(cleanRun(), record(), av0()).tail;
  assert.doesNotMatch(t.dism + t.sfc, /[A-Za-z]:\\|\\\\/);
  assert.match(t.dism, /The restore operation completed successfully\./);
});

test('LOG_KEYS carry the Stage 3 codes and counts only', () => {
  const s = rules.logDetail({ mode: 'bench', disk: 2, stage: 'done', dism: 'repaired', sfc: 'fixed', found: 14, fixed: 14, cannot: 0, repaired: 5, iso: 26300, level: true, mins: 43, ms: 2580000, path: 'D:\\x.iso', tail: 'The restore operation' });
  assert.equal(s, 'mode bench, disk 2, stage done, dism repaired, sfc fixed, found 14, fixed 14, cannot 0, repaired 5, iso 26300, level yes, mins 43, ms 2580000');
  assert.equal(rules.logDetail({ code: 'D:\\TM-Tools\\x.iso' }), '');
});

test('cleanVersion keeps only known values', () => {
  const v = rules.cleanVersion({ family: 99, name: '<b>', build: 26300, ubr: 'x', arch: 'mips', edition: 'Pro fessional', lang: '0809' });
  assert.deepEqual(v, { family: 0, name: '', build: 26300, ubr: -1, arch: '', edition: '', lang: '0809' });
  assert.equal(rules.cleanVersion(null), null);
  void clone;
});
