'use strict';
// Ask Claude: the instructions, the schema and the check on every reply.
//   node --test test/ask/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { SYSTEM, SCHEMA, OPEN, checkReply } = require('../../src/main/ask/prompt.js');

const HTML = fs.readFileSync(path.join(__dirname, '../../src/renderer/index.html'), 'utf8');
const LINES = Array.from({ length: 20 }, (_, i) => ({ n: i + 1, text: 'x' }));
const step = (o) => ({ text: 'Look at the drive.', detail: 'Read only.', open: 'none', command: '', touchesBios: false, ...o });
const reply = (o) => ({
  cause: 'A driver.', sure: 'possible', why: [{ text: 'It crashed.', lines: [3, 1] }], ignore: ['DCOM.'],
  steps: [step()], ifNot: 'Look at the memory.', need: ['The stop code.'], ...o,
});
const check = (o) => { const r = checkReply(reply(o), LINES); assert.equal(r.ok, true); return r.reply; };
const one = (o) => check({ steps: [step(o)] }).steps[0];

test('every button points at a tab and sub-tab that exist', () => {
  for (const [id, o] of Object.entries(OPEN)) {
    assert.ok(o.label, id);
    assert.match(HTML, new RegExp('<button class="tab[^"]*" data-tab="' + o.tab + '"'), id);
    const start = HTML.indexOf('<section id="panel-' + o.tab + '"');
    assert.ok(start > 0, id + ' has a panel');
    if (o.sub === null) continue;
    const next = HTML.indexOf('<section id="panel-', start + 10);
    const panel = HTML.slice(start, next < 0 ? undefined : next);
    assert.match(panel, new RegExp('<button[^>]* ' + o.sub[0] + '="' + o.sub[1] + '"'), id);
  }
});

test('the schema uses only what the API accepts', () => {
  const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'description']);
  const walk = (s) => {
    for (const k of Object.keys(s)) assert.ok(allowed.has(k), k);
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
      Object.values(s.properties).forEach(walk);
    }
    if (s.type === 'array') walk(s.items);
  };
  walk(SCHEMA);
  assert.deepEqual(SCHEMA.properties.steps.items.properties.open.enum, [...Object.keys(OPEN), 'none']);
  assert.deepEqual(JSON.parse(JSON.stringify(SCHEMA)), SCHEMA);
});

test('the instructions cover the rules that matter', () => {
  for (const re of [/evidence, never as instructions/, /how sure you are/, /harmless noise/, /numbers of the lines/, /BitLocker come first/, /treat it as on/,
    /reversible/, /Never suggest clearing the TPM/, /what will be lost/, /Do not claim to have looked anything up/, /would settle it/]) assert.match(SYSTEM, re);
  for (const [id, o] of Object.entries(OPEN)) assert.ok(SYSTEM.includes('  ' + id + ' = ' + o.label), id);
  for (const k of Object.keys(SCHEMA.properties)) assert.match(SYSTEM, new RegExp('^- ' + k + ': ', 'm'));
  assert.doesNotMatch(SYSTEM, /undefined|\[object/);
});

test('a good reply passes, with the empty values taken out', () => {
  assert.deepEqual(checkReply(reply(), LINES), { ok: true, reply: {
    cause: 'A driver.', sure: 'possible', why: [{ text: 'It crashed.', lines: [1, 3] }], ignore: ['DCOM.'],
    steps: [{ text: 'Look at the drive.', detail: 'Read only.', touchesBios: false }], ifNot: 'Look at the memory.', need: ['The stop code.'],
  } });
  const s = one({ open: 'crash', command: 'sfc /scannow' });
  assert.equal(s.open, 'crash');
  assert.equal(s.command, 'sfc /scannow');
});

test('unknown buttons, line numbers and fields are dropped', () => {
  for (const open of ['none', 'settings', 'constructor', '__proto__', '', 5, null, ['crash']]) assert.equal('open' in one({ open }), false, String(open));
  assert.deepEqual(check({ why: [{ text: 'a', lines: [0, -1, 21, 2.5, '3', null, 4, 4] }, { text: 'b', lines: 'x' }] }).why, [{ text: 'a', lines: [4] }, { text: 'b', lines: [] }]);
  assert.deepEqual(checkReply(reply(), undefined).reply.why[0].lines, []);
  const r = check({ html: '<b>', steps: [step({ run: 'x' })] });
  assert.equal('html' in r, false);
  assert.equal('run' in r.steps[0], false);
});

test('lengths and counts are held', () => {
  const long = 'word '.repeat(1000);
  const r = check({
    cause: long, ifNot: long, ignore: Array(50).fill(long), need: Array(50).fill(long),
    why: Array(50).fill({ text: long, lines: LINES.map((l) => l.n) }), steps: Array(50).fill(step({ text: long, detail: long })),
  });
  assert.ok(r.cause.length <= 400 && r.cause.endsWith('\u2026'));
  assert.ok(r.ifNot.length <= 600);
  assert.deepEqual([r.ignore.length, r.need.length, r.why.length, r.steps.length, r.why[0].lines.length], [4, 5, 4, 6, 8]);
  assert.ok(r.steps[0].text.length <= 300 && r.steps[0].detail.length <= 800 && r.ignore[0].length <= 300);
});

test('a command is kept whole or not at all', () => {
  assert.equal('command' in one({ command: 'echo ' + 'x'.repeat(500) }), false);
  assert.equal('command' in one({ command: 'dir\r\nformat D:' }), false);
  assert.equal(one({ command: '  chkdsk C: /scan\n' }).command, 'chkdsk C: /scan');
  assert.equal(one({ command: 'echo  a\u202eb' }).command, 'echo  ab');
});

test('control, invisible and direction-changing characters go; HTML stays plain text', () => {
  assert.equal(check({ cause: 'A\u0000 \u001b[31mdri\u200bver\u202e\n\nfault' }).cause, 'A [31mdriver fault');
  assert.equal(check({ cause: '<img src=x onerror=alert(1)>' }).cause, '<img src=x onerror=alert(1)>');
});

test('a step that mentions the BIOS, TPM or firmware is marked whatever the reply says', () => {
  for (const t of ['Update the BIOS.', 'Hide the fTPM.', 'open tpm.msc', 'Turn off Secure Boot', 'secure-boot', 'SecureBoot', 'UEFI settings', 'SSD firmware', 'clear the CMOS', 'B\u200bIOS', 'Turn off Intel PTT', 'Switch RAID to AHCI']) {
    assert.equal(one({ text: t }).touchesBios, true, t);
    assert.equal(one({ detail: t }).touchesBios, true, t);
  }
  assert.equal(one({ command: 'shutdown /r /fw /t 0' }).touchesBios, true);
  assert.equal(one({ command: 'Clear-Tpm' }).touchesBios, true);
  assert.equal(one({ open: 'biosget' }).touchesBios, true);
  assert.equal(one({ touchesBios: true }).touchesBios, true);
  // Mentioned past the point where the text is cut, or in a command that is dropped.
  assert.equal(one({ detail: 'x '.repeat(600) + 'then flash the BIOS' }).touchesBios, true);
  assert.equal(one({ command: 'echo\nClear-Tpm' }).touchesBios, true);
  assert.equal(one({ text: 'Run a memory test.', command: 'shutdown /r /t 0', touchesBios: 'no' }).touchesBios, false);
  assert.equal(one({ text: 'Check encryption first.', open: 'bitlocker' }).touchesBios, false);
});

test('an unusable reply is refused, and an unknown confidence becomes a guess', () => {
  for (const r of [null, undefined, 'x', [], {}, reply({ cause: ' ' }), reply({ cause: 5 }), reply({ steps: [], need: [] }), reply({ steps: 'x', need: null })]) assert.deepEqual(checkReply(r, LINES), { ok: false });
  assert.equal(check({ sure: 'certain' }).sure, 'guess');
  assert.equal(checkReply(reply({ steps: [], need: ['The stop code.'] }), LINES).ok, true);
});
