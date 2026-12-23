'use strict';
// Recent Problems and Crash Analysis: the page code, against a very small stand-in
// for the browser, and the shortened copy that main gives the page. Made-up data only.
//   node --test test/diagnose/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '../../src');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

class Node {
  constructor(tag, text) { this.tag = tag; this.kids = []; this.on = {}; this.style = {}; this.className = ''; this.text = text || ''; this.disabled = false; }
  set innerHTML(v) { assert.equal(v, '', 'the page never puts text in as HTML'); this.kids = []; this.text = ''; }
  set textContent(v) { this.kids = []; this.text = String(v); }
  get textContent() { return this.text + this.kids.map((k) => k.textContent).join(''); }
  appendChild(k) { this.kids.push(k); return k; }
  append(...k) { this.kids.push(...k); }
  addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }
  click() { for (const f of this.on.click || []) f({}); }
  all(f, out = []) { for (const k of this.kids) { if (f(k)) out.push(k); k.all(f, out); } return out; }
}
const byClass = (n, c) => n.all((k) => (' ' + k.className + ' ').includes(' ' + c + ' '));

function load(scans) {
  const ids = {}; const posts = []; const ready = [];
  for (const i of ['dgPostBox', 'dgAuthResult', 'dgEventsResult', 'dgMemResult', 'dgAuthGo', 'dgEventsGo', 'dgEventsSyncro', 'toast']) ids[i] = new Node('div');
  ids.dgEventsSyncro.textContent = 'Send to Syncro';
  const document = {
    querySelector: (s) => ids[s.slice(1)] || null, querySelectorAll: () => [], getElementById: (i) => ids[i] || null,
    createElement: (t) => new Node(t), createTextNode: (t) => new Node('#text', t),
  };
  let calls = 0;
  const window = {
    addEventListener: (t, f) => { if (t === 'DOMContentLoaded') ready.push(f); },
    activeTicket: { get: () => ({ id: 7, number: 1234 }) },
    syncro: { postNote: async (a) => { posts.push(a); return { ok: true }; } },
    diag: { events: async () => { const s = scans[Math.min(calls++, scans.length - 1)]; if (s instanceof Error) throw s; return s; } },
  };
  const ctx = vm.createContext({ window, document, setTimeout: () => 0, clearTimeout() {}, console });
  for (const f of ['renderer/syncro-export.js', 'renderer/diagnose-ui.js', 'renderer/crash-ui.js']) vm.runInContext(read(f), ctx, { filename: f });
  for (const f of ready) f();
  return { ids, posts, window, calls: () => calls, out: ids.dgEventsResult, async scan() { ids.dgEventsGo.click(); await tick(); await tick(); }, async send() { ids.dgEventsSyncro.click(); for (let i = 0; i < 8; i++) await tick(); } };
}
const cat = (key, count, meaning, samples, from) => ({ key, count, latest: '2026-12-22 21:05', meaning, samples: samples || [], from });
const HP = { ok: true, days: 7, total: 486, cutOff: false, safeMode: 'minimal', sources: [], categories: [
  cat('safemode', 482, 'Normal in Safe Mode - These are not faults.', ['2026-12-22 21:05  DCOM got error "1084"'], ['Microsoft-Windows-DistributedCOM 10005']),
  cat('service', 1, 'Service failures - a Windows service crashed or would not start.', ['2026-12-22 09:00  The amdacpksd <b>service</b> failed'], ['Service Control Manager 7000']),
  cat('other', 3, 'Other critical/error events worth a glance.', ['2026-12-21 09:00  Something else']),
] };
const good = (d) => ({ ok: true, data: d });

test('the Safe Mode group is last, and is not counted as problems', async () => {
  const p = load([good(HP)]); await p.scan();
  assert.deepEqual(byClass(p.out, 'ev-title').map((n) => n.textContent), ['Service failures', 'Other errors', 'Normal in Safe Mode']);
  assert.match(p.out.textContent, /^4 problem events in the last 7 days, and 482 that are normal in Safe Mode:/);
  assert.match(p.out.textContent, /These are not faults\./);
  assert.ok(!p.out.textContent.includes('cut off'));
});

test('"other" has its own short heading, and its description shows once', async () => {
  const p = load([good(HP)]); await p.scan();
  assert.equal(p.out.textContent.split('Other critical/error events worth a glance.').length - 1, 1);
});

test('samples show the source and event ID when known, and old results still work', async () => {
  const p = load([good(HP)]); await p.scan();
  const pre = byClass(p.out, 'repairs-log').map((n) => n.textContent);
  assert.equal(pre[0], '2026-12-22 09:00  The amdacpksd <b>service</b> failed  [Service Control Manager 7000]');
  assert.equal(pre[1], '2026-12-21 09:00  Something else');
});

test('a cut-off list says so, on the page and in the note', async () => {
  const p = load([good(Object.assign({}, HP, { cutOff: true }))]); await p.scan();
  assert.match(p.out.textContent, /This list was cut off/);
  assert.match(p.out.textContent, /At least 4 problem events/);
  await p.send();
  assert.match(p.posts[0].body, /This list was cut off/);
});

test('an empty list is an all-clear only when it is whole', async () => {
  const none = { ok: true, days: 7, total: 0, cutOff: false, categories: [] };
  const a = load([good(none)]); await a.scan();
  assert.match(a.out.textContent, /No critical or error events were found in the last 7 days/);
  const b = load([good(Object.assign({}, none, { cutOff: true }))]); await b.scan();
  assert.ok(!/No critical/.test(b.out.textContent));
});

test('a cut-off list with no real problems is never a "none in the last 7 days"', async () => {
  const cut = { ok: true, days: 7, cutOff: true, categories: [] };
  const seen = async (d) => { const p = load([good(d)]); await p.scan(); await p.send(); return [p.out.textContent, p.posts[0].body]; };
  for (const t of await seen(cut)) {
    assert.match(t, /No problem events were found in the part of the log that was read\./);
    assert.ok(!/in the last 7 days/.test(t));
  }
  for (const t of await seen(Object.assign({}, cut, { categories: [cat('safemode', 1000, 'Normal in Safe Mode - x')] }))) {
    assert.match(t, /No problem events were found in the part of the log that was read, apart from at least 1000 that are normal in Safe Mode/);
    assert.ok(!/in the last 7 days/.test(t));
  }
});

test('too many Safe Mode errors to count adds "at least" to that count only', async () => {
  const p = load([good(Object.assign({}, HP, { noiseCut: true }))]); await p.scan(); await p.send();
  for (const t of [p.out.textContent, p.posts[0].body]) {
    assert.match(t, /(^|>)4 problem events in the last 7 days, and at least 482 that are normal in Safe Mode/);
    assert.ok(!/cut off|older problems/.test(t));
  }
});

test('only Safe Mode errors: says there were no problems', async () => {
  const p = load([good(Object.assign({}, HP, { categories: [cat('safemode', 1, 'Normal in Safe Mode - x')] }))]); await p.scan();
  assert.match(p.out.textContent, /^No problem events in the last 7 days, and 1 that is normal in Safe Mode:/);
});

test('Send to Syncro: a private, escaped note without the Safe Mode wording', async () => {
  const p = load([good(HP)]); await p.scan(); await p.send();
  assert.equal(p.posts.length, 1);
  const n = p.posts[0];
  assert.deepEqual([n.ticketId, n.subject, n.hidden], [7, 'TM Toolset — Recent Problems', true]);
  assert.match(n.body, /&lt;b&gt;service&lt;\/b&gt; failed {2}\[Service Control Manager 7000\]/);
  assert.match(n.body, /<strong>Normal in Safe Mode: 482<\/strong>/);
  assert.match(n.body, /Windows was in Safe Mode/);
  assert.ok(!n.body.includes('DCOM got error'));
  assert.equal(p.calls(), 1, 'the scan on screen is used, not run again');
});

test('Send to Syncro before a scan runs one scan and posts once, even on a double click', async () => {
  const p = load([good(HP)]);
  p.ids.dgEventsSyncro.click(); await p.send();
  assert.deepEqual([p.calls(), p.posts.length], [1, 1]);
});

test('a failed scan is never posted, and clears the earlier result', async () => {
  for (const bad of [{ ok: false, error: 'x' }, good({ ok: false, categories: [] }), new Error('gone')]) {
    const p = load([good(HP), bad, bad]); await p.scan(); await p.scan();
    assert.match(p.out.textContent, /Could not read the event logs/);
    await p.send();
    assert.equal(p.posts.length, 0);
  }
});

test('the button is on the page, with the same look as the Crash Analysis one', () => {
  const html = read('renderer/index.html');
  for (const id of ['crashSyncro', 'dgEventsSyncro']) assert.equal(html.split('<button id="' + id + '" class="btn btn--primary" type="button">Send to Syncro</button>').length, 2);
});

test('0xA5 is ACPI_BIOS_ERROR, with the safe steps first', () => {
  const c = load([good(HP)]).window.TMCrash.decode('0x000000A5');
  assert.equal(c.name, 'ACPI_BIOS_ERROR');
  const at = (re) => { const i = c.fixes.findIndex((f) => re.test(f)); assert.ok(i >= 0, String(re)); return i; };
  assert.deepEqual([at(/BitLocker recovery key/), at(/TPM Device to Hidden/), at(/SATA mode/), at(/graphics driver/), at(/installer USB/)], [0, 1, 2, 3, 4]);
  assert.match(c.fixes[1], /Do not choose Clear TPM/);
  assert.match(c.fixes[2], /boot mode \(UEFI or Legacy, and Secure Boot\) first/);
});

test('main shortens the text for the page and keeps the full result as it was', () => {
  const { forPage } = require('../../src/main/diagnose/events.js');
  const full = { ok: true, total: 2, sources: [{ provider: 'disk', id: 7, text: 'x'.repeat(2000) }, { provider: 'a', id: 1, text: 'x'.repeat(179) + '\ud83d\ude00' }, { id: 2 }] };
  const before = JSON.stringify(full);
  const page = forPage(full);
  assert.deepEqual(page.sources.map((s) => s.text.length), [180, 179, 0]);
  assert.deepEqual([page.ok, page.total, page.sources[0].provider], [true, 2, 'disk']);
  assert.equal(JSON.stringify(full), before);
  for (const odd of [null, undefined, { ok: false }, 'x']) assert.equal(forPage(odd), odd);
  assert.match(read('main/main.js'), /ipcMain\.handle\('diag:events'[\s\S]{0,500}diagEvents\.forPage\(full\)/);
});
