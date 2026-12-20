'use strict';

// The report on the main side: the HTML pages (report-html.js), the hidden
// window that prints them (pdf.js, with a fake BrowserWindow), the channels
// that save and open the PDF, and the two handouts. Plus the by-hand steps.
//
// WHAT A PASS HERE DOES NOT SHOW: how the real printToPDF lays the pages out.
// That needs the app running (and a look at the PDF) on Windows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('./helpers');

const RH = require(path.join(H.SRC, 'report', 'report-html.js'));
const PDF = require(path.join(H.SRC, 'report', 'pdf.js'));
const BH = require(path.join(H.SRC, 'by-hand.js'));

const NASTY = '<img src=x onerror=alert(1)> & "quoted" \'single\'';

function assertSafePage(html, where) {
  assert.ok(html.startsWith(RH.PAGE_HEAD), where + ': starts with the fixed head and its CSP');
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">/);
  assert.ok(!/<script/i.test(html), where + ': no script');
  // Inside the tags themselves (escaped text that reads "onerror=" is only text).
  for (const tag of html.match(/<[a-z][^>]*>/gi) || []) assert.ok(!/\son[a-z]+\s*=/i.test(tag), where + ': an event handler in ' + tag);
  assert.ok(!/(?:src|href)\s*=\s*["']?(?:https?:|\/\/|file:)/i.test(html), where + ': no outside link or image');
  assert.ok(!/icon(-256)?\.png|icon\.ico/.test(html), where + ': never the app icon');
}

test('the report: three pages, escaped, no script, no outside links', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const rd = await t.call('scam:reportData', { jobId, typeId: 'fake-support-number', customerName: NASTY,
    answers: { pretendedToBe: 'device-maker', pretendedName: 'HP', channel: 'search-result', connected: 'yes', paymentMethod: 'debit-card', lossBand: 'under-100', seen: ['card-number'], phoneInvolved: false, workUse: false, amountPaid: 99 } });
  assert.equal(rd.ok, true, JSON.stringify(rd));
  assert.deepEqual(rd.data.problems.filter((p) => /^answers/.test(p.code || p)), [], 'every answer was understood: ' + JSON.stringify(rd.data.problems));

  const html = RH.buildHtml(rd.data, { branding: { name: RH.DEFAULT_BRAND, logo: '' }, safePhraseCards: true });
  assertSafePage(html, 'report');
  assert.equal((html.match(/<section class="page" data-page="\d">/g) || []).length, 3);
  for (const n of [1, 2, 3]) assert.ok(html.includes('data-page="' + n + '"'), 'page ' + n);
  assert.ok(!html.includes('data-page="4"'));
  assert.ok(!html.includes('<img src=x'), 'the customer name is escaped');
  if (html.includes('img src=x')) assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // The safe phrase cards are on page 3 when asked for, and not when not.
  assert.match(html, /Cut here/);
  const noCards = RH.buildHtml(rd.data, { branding: { name: RH.DEFAULT_BRAND, logo: '' }, safePhraseCards: false });
  assert.ok(!/Cut here/.test(noCards));
  // Nothing main-only on the page.
  for (const bad of [H.SUBDOMAIN, H.TOKEN, t.dir, 'E:\\TMToolset']) assert.ok(!html.includes(bad), bad);
});

test('large print and the logo: a bad logo falls back to the name; a data: image is used', () => {
  const data = { meta: { title: 'Scam check report', subtitle: 'x', largePrint: true, draft: false, draftWhy: [] }, page1: {}, page2: {}, page3: {} };
  const bad = RH.buildHtml(data, { branding: { name: 'Example Repairs Ltd', logo: 'https://example.com/logo.png' } });
  assertSafePage(bad, 'bad logo');
  assert.ok(bad.includes('Example Repairs Ltd'));
  assert.match(bad, /<body class="large"/);
  const logo = 'data:image/svg+xml;base64,PHN2Zy8+';
  const good = RH.buildHtml(data, { branding: { name: 'Example Repairs Ltd', logo } });
  assert.ok(good.includes('src="' + logo + '"'));
});

test('esc escapes all five characters', () => {
  assert.equal(RH.esc('<a href="x">\'&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(RH.esc(null), '');
  assert.equal(RH.esc(5), '5');
});

test('the handouts: cards and the ten habits are safe pages', () => {
  const SP = require(path.join(H.SRC, 'library', 'safe-phrase.js'));
  const sp = SP.buildSafePhrase({ include: true });
  const cards = RH.buildCardsHtml(sp, { branding: { name: RH.DEFAULT_BRAND, logo: '' } });
  assertSafePage(cards, 'cards');
  assert.match(cards, /Cut here/);
  const top = RH.buildTopTenHtml([{ rank: 1, habit: NASTY }], { branding: { name: RH.DEFAULT_BRAND, logo: '' } });
  assertSafePage(top, 'top ten');
  assert.ok(!top.includes('<img src=x'));
});

// ---- the hidden window ----

function fakeWindowClass(rec) {
  return class FakeWindow {
    constructor(opts) {
      rec.opts = opts;
      const handlers = {};
      this.webContents = {
        session: { webRequest: { onBeforeRequest: (filter, fn) => { rec.filter = fn; } } },
        on: (ev, fn) => { handlers[ev] = fn; },
        setWindowOpenHandler: (fn) => { rec.openHandler = fn; },
        printToPDF: async (o) => { rec.printOpts = o; return Buffer.from('%PDF-fake'); },
      };
      rec.handlers = handlers;
    }
    async loadFile(f) { rec.file = f; rec.html = fs.readFileSync(f, 'utf8'); if (rec.hang) await new Promise(() => {}); }
    destroy() { rec.destroyed = true; }
  };
}

test('printHtmlToPdf: a sandboxed window with no scripts, only the page and data: images, and the temp page is removed', async () => {
  const rec = {};
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-wire-pdf-'));
  try {
    const html = RH.PAGE_HEAD + '<title>x</title></head><body>Hello</body></html>';
    const buf = await PDF.printHtmlToPdf(html, { BrowserWindow: fakeWindowClass(rec), tmpDir });
    assert.equal(buf.toString(), '%PDF-fake');
    assert.equal(rec.opts.show, false);
    assert.equal(rec.opts.webPreferences.sandbox, true);
    assert.equal(rec.opts.webPreferences.contextIsolation, true);
    assert.equal(rec.opts.webPreferences.nodeIntegration, false);
    assert.equal(rec.opts.webPreferences.javascript, false);
    assert.equal(rec.html, html);
    assert.match(path.basename(rec.file), PDF.TMP_PAGE_RE);
    assert.deepEqual(rec.printOpts, { pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
    assert.equal(rec.destroyed, true);
    assert.equal(fs.existsSync(rec.file), false, 'the temp page is gone');
    // The request filter: the page and data: only.
    const ask = (url) => { let out; rec.filter({ url }, (r) => { out = r; }); return out.cancel; };
    assert.equal(ask('data:image/png;base64,AAAA'), false);
    assert.equal(ask(require('node:url').pathToFileURL(rec.file).href), false);
    assert.equal(ask('https://example.com/x.png'), true);
    assert.equal(ask('file:///C:/Windows/win.ini'), true);
    let prevented = false;
    rec.handlers['will-navigate']({ preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.deepEqual(rec.openHandler(), { action: 'deny' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('printHtmlToPdf refuses a page that is not ours, and gives up on a page that never loads', async () => {
  await assert.rejects(PDF.printHtmlToPdf('<html><script>x</script></html>', { BrowserWindow: fakeWindowClass({}) }), /bad-page/);
  await assert.rejects(PDF.printHtmlToPdf(RH.PAGE_HEAD + 'x'.repeat(9 * 1024 * 1024), { BrowserWindow: fakeWindowClass({}) }), /bad-page/);
  await assert.rejects(PDF.printHtmlToPdf(RH.PAGE_HEAD, {}), /no-window/);
  const rec = { hang: true };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-wire-pdf-'));
  try {
    await assert.rejects(PDF.printHtmlToPdf(RH.PAGE_HEAD, { BrowserWindow: fakeWindowClass(rec), tmpDir, timeoutMs: 30 }), /timeout/);
    assert.equal(rec.destroyed, true);
    assert.deepEqual(fs.readdirSync(tmpDir), []);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('sweepTmpPages removes only its own left-over pages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-wire-sweep-'));
  try {
    for (const n of ['tm-scam-0123456789ab.html', 'tm-scam-fedcba987654.html', 'tm-scam-x.html', 'other.html', 'tm-report-0123456789ab.html']) fs.writeFileSync(path.join(dir, n), 'x');
    assert.equal(await PDF.sweepTmpPages(dir), 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['other.html', 'tm-report-0123456789ab.html', 'tm-scam-x.html']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the channels ----

test('reportPdf saves in the job folder; openReport and openJobFolder open it without sending a path', async (t0) => {
  const opened = [];
  let html = '';
  const t = H.setup({ printToPdf: async (h) => { html = h; return Buffer.from('%PDF-1.4'); }, shell: { openPath: async (p) => { opened.push(p); return ''; } } });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const none = await t.call('scam:openReport', { jobId });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'not-found');
  assert.equal(opened.length, 0);

  const r = await t.call('scam:reportPdf', { jobId, customerName: 'Sam Carter', largePrint: true });
  assert.deepEqual(r, { ok: true, data: { saved: true, fileName: 'Scam check report.pdf', pages: 3, draft: r.data.draft } });
  assertSafePage(html, 'reportPdf page');
  assert.match(html, /<body class="large"/);
  assert.ok(html.includes('Technician: Alex Rowan'));
  const dir = path.join(t.dir, 'scam', jobId, 'report');
  assert.deepEqual(fs.readdirSync(dir), ['Scam check report.pdf'], 'no temp file left');

  const o = await t.call('scam:openReport', { jobId });
  assert.deepEqual(o, { ok: true, data: { opened: true } });
  assert.equal(opened[0], path.join(dir, 'Scam check report.pdf'));
  const f = await t.call('scam:openJobFolder', { jobId });
  assert.deepEqual(f, { ok: true, data: { opened: true } });
  assert.equal(opened[1], path.join(t.dir, 'scam', jobId));
});

test('reportPdf: a print failure and a stick that cannot be written to say so plainly', async (t0) => {
  const t = H.setup({ printToPdf: async () => { throw new Error('GPU process crashed at C:\\x'); } });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const r = await t.call('scam:reportPdf', { jobId });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'pdf-failed');
  assert.ok(!r.error.includes('C:\\'));
  // A file where the report folder should be: the PDF is made but cannot be saved.
  const dir = path.join(t.dir, 'scam', jobId, 'report');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, 'x');
  t.deps.printToPdf = async () => Buffer.from('%PDF');
  const r2 = await t.call('scam:reportPdf', { jobId });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'pdf-not-saved');
  assert.match(r2.error, /could not be saved on the USB stick/);
  assert.ok(!r2.error.includes(t.dir));
});

test('the handouts are saved where the technician picks; Cancel saves nothing', async (t0) => {
  const t = H.setup({ printToPdf: async () => Buffer.from('%PDF-hand') });
  t0.after(t.cleanup);
  const out = path.join(t.base, 'cards.pdf');
  let answer = { canceled: false, filePath: out };
  t.deps.dialog = { showSaveDialog: async () => answer };
  // The dialog dep is read when the handler runs.
  const ipc = H.fakeIpc();
  H.IPC.register(ipc, Object.assign({}, t.deps));
  const r = await ipc.handlers.get('scamLib:printCards')({ sender: H.fakeSender() }, {});
  assert.deepEqual(r, { ok: true, data: { saved: true } });
  assert.equal(fs.readFileSync(out, 'utf8'), '%PDF-hand');
  answer = { canceled: true };
  const c = await ipc.handlers.get('scamLib:printTopTen')({ sender: H.fakeSender() }, {});
  assert.equal(c.ok, false);
  assert.equal(c.cancelled, true);
  assert.equal(c.error, 'Cancelled. Nothing was saved.');
});

// ---- by hand ----

test('by-hand steps: two to five plain steps for every action and for put back', () => {
  const ids = H.A.ACTION_IDS.concat(['put-back']);
  assert.deepEqual(Object.keys(BH.BY_HAND).sort(), ids.slice().sort());
  for (const id of ids) {
    const s = BH.stepsFor(id);
    assert.ok(s.length >= 2 && s.length <= 5, id);
    for (const line of s) {
      assert.equal(typeof line, 'string');
      assert.ok(line.length > 10 && line.length < 400, id + ': ' + line);
      assert.ok(!/</.test(line), id + ': no markup');
    }
  }
  assert.deepEqual(BH.stepsFor('nope'), []);
  // A copy: the caller cannot change the table.
  const s = BH.stepsFor('stop-process');
  s.push('x');
  assert.notEqual(BH.stepsFor('stop-process').length, s.length);
});
