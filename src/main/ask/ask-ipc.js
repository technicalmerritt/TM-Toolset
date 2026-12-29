'use strict';
// Ask Claude: the ask:* channels (window.askClaude in preload.js).
//
// How a question goes: the page sends what was typed and which results to add
// (their names only: "events", "crash", "performance"). Main reads this PC,
// takes its own copy of those results (pages.js, and the header monitor's
// readings for Performance), builds and scrubs the text (bundles.js, scrub.js)
// and keeps it under an id. The page shows it. Only that id comes back to send it,
// so what is sent is what was shown. One request at a time, never repeated by
// itself, and refused while a scam job is open.
//
// Claude has no tools here. A reply is checked (prompt.js), kept in memory and
// shown as text: nothing in this file runs a command, opens a page or changes a
// setting because of what a reply says.
//
// The log gets token counts, cost and a short code. Never the key, the question,
// the answer or anything from the API's error text.

const path = require('node:path');
const { makeStore } = require('../bootrepair/rules');
const defaultClient = require('./client');
const usageLib = require('./usage');
const savedLib = require('./saved');
const travel = require('./travel');
const { tidy } = require('./scrub');
const { WHY } = require('../scam/syncro-gate');

const PREVIEW_MS = 30 * 60 * 1000;
const FACTS_MS = 60 * 1000;
const MAX_CONV_BYTES = 40 * 1024;
const MAX_FOLLOW_UPS = 5;
const MAX_CONVS = 5;          // kept in memory; the oldest goes first
const MAX_FIXED = 1000;
// What the page may ask to add. It sends these names and nothing else.
const PAGES = ['events', 'crash', 'performance'];

const MSG = {
  offline: 'No internet on this PC. Nothing was sent. Save the question to the stick and open it on the bench PC.',
  tls: 'A secure connection to Claude could not be made, so nothing was sent. Check this PC\'s date and time, and any antivirus that inspects web traffic, then try again.',
  key: 'Claude did not accept the key. Check it in Settings.',
  nokey: 'There is no Claude key on this stick. Nothing was sent. Add one in Settings.',
  keyformat: 'That is not a Claude API key, so it was not saved. Copy it again from the Claude Console: it starts with sk-ant-. An Admin key will not work here.',
  notallowed: 'Claude refused this key\'s request. Nothing was answered. Check in the Claude Console that the key and its workspace can use Claude Opus 5.6.',
  limit: 'There is not enough of this month\'s Claude limit left. Nothing was sent. Raise it in Settings, or wait until next month.',
  spend: 'The spend limit set in the Claude Console is reached. Raise it there, or wait until next month. Your question is still here.',
  credit: 'Claude credit has run out. Add credit in the Claude Console, then try again. Your question is still here.',
  usage: 'This month\'s Claude cost could not be read or saved on the stick, so nothing was sent. Check the stick is not full or write-protected, then try again.',
  usageDamaged: 'The file that counts this month\'s Claude cost is damaged. Nothing was sent. Delete ' + usageLib.FILE + ' in the TM-Toolset-Data folder, then try again. The count then starts again from $0, so check the real total in the Claude Console.',
  busy: 'Claude is busy. Your question is still here. Try again in a minute.',
  sending: 'A question is already on its way. Wait for the answer, or cancel it.',
  timeout: 'No answer arrived. You may still be charged. Your question is still here.',
  cancelled: 'Cancelled. Nothing was sent. Your question is still here.',
  cancelledSent: 'Cancelled. You may still be charged. Your question is still here.',
  declined: 'Claude would not answer this one. Reword the question, or carry on without it.',
  cut: 'The answer was incomplete, so it is not shown. You may still be charged. Try again.',
  request: 'Claude could not take this request, so there is no answer. Check for a TM Toolset update. Your question is still here.',
  long: 'That is too much for one conversation. Leave a page out, shorten the question, or start a new one.',
  scam: 'Ask Claude is off while a scam job is open on this PC. Finish the job or mark the PC clean in Scam recovery, then try again.',
  scamUnknown: 'Ask Claude is off because TM Toolset could not check for an open scam job on this PC. Open Scam recovery to see why.',
  expired: 'What was going to be sent is out of date. Check what will be sent again.',
  ended: 'That conversation is closed. Ask a new question.',
  followUps: 'That is the most follow-ups for one question (' + MAX_FOLLOW_UPS + '). Start a new question.',
  facts: 'This PC\'s details could not be read, so people\'s names could not be taken out. Nothing was sent. Try again, or choose "A different PC" and type what you know.',
  winpe: 'This is TM Rescue, so the customer\'s Windows is not running and cannot be read. Choose "A different PC" and type its make and model.',
  page: 'That page has not been read yet. Open it, let it finish, then ask again.',
  performance: 'There are no performance readings to send yet. Check the PC monitor is switched on in Settings, keep TM Toolset on screen for 30 seconds, then ask again.',
  performanceRescue: 'This is TM Rescue, so the customer\'s Windows is not running and there are no performance readings for it.',
  savedPage: 'Results from this PC cannot be added to a question opened from the stick, because it may be about another PC. Start a new question to add them.',
  question: 'Type what the PC is doing and what you have tried.',
  questionLong: 'The question is too long. Keep it under 4,000 characters.',
  otherModel: 'Type the make or model of the other PC.',
  private: 'A private detail is still in the text, so it cannot be sent. Take out any names, keys, passwords or addresses and try again.',
  savedPrivate: 'A private detail is in that saved question, so it was not opened. The file on the stick may have been changed. Delete it and ask again.',
  build: 'What to send could not be put together, so nothing was sent. Close Ask Claude, open it again and try again.',
  tlsoff: 'Security checks for web connections are switched off on this PC (NODE_TLS_REJECT_UNAUTHORIZED), so nothing was sent.',
  singleKey: 'This is the single-file copy of TM Toolset, which unpacks onto the PC it is run on, so the key was not saved. Use the copy on your stick.',
  singleQ: 'This is the single-file copy of TM Toolset, which unpacks onto the PC it is run on, so the question was not saved. Use the copy on your stick.',
  fallbackKey: 'TM Toolset cannot write to its own folder, so the key would have been saved on this PC. It was not saved. Check the stick is not full or write-protected, then restart TM Toolset.',
  fallbackQ: 'TM Toolset cannot write to its own folder, so the question would have been saved on this PC. It was not saved. Check the stick is not full or write-protected, then restart TM Toolset.',
  unsaved: 'The question could not be saved. Check the stick is not full or write-protected, then try again.',
  savedFull: 'There are too many saved questions on this stick. Delete some, then try again.',
  savedLong: 'That conversation is too long to save.',
  savedRead: 'The saved questions could not be read. The file on the stick may be damaged. You can delete it in Settings, under Data on this stick.',
  savedDelete: 'The saved question could not be deleted. Check the stick is not full or write-protected, then try again.',
  savedGone: 'That saved question is no longer on the stick. They are deleted after 30 days.',
  limitNote: 'This limit counts this stick only, and it goes by the PC\'s clock until Claude answers, so a PC with the wrong date can go over it. The spend limit in the Claude Console is the one that always stops spending.',
  settings: 'The setting could not be saved. Check the stick is not full or write-protected, then try again.',
  limitValue: 'Type a limit from $1 to $100 a month.',
  removeFailed: 'The key could not be removed. Check the stick is not write-protected and try again. To stop the key working straight away, delete it in the Claude Console.',
  leftover: 'The key was removed from your settings, but an old copy of the settings file could not be deleted and may still hold it. Restart TM Toolset and press Remove again. To be safe, delete the key in the Claude Console.',
  noSyncro: 'Configure Syncro in the Settings tab first.',
  note: 'The note was not saved to the ticket. Try again.',
  unexpected: 'Ask Claude hit a problem it did not expect. Close it, open it again and try again.',
};

// client.js code -> [the code the page gets, message]
const FROM_CLIENT = {
  offline: ['offline', MSG.offline], tls: ['offline', MSG.tls], 'tls-off': ['tls-off', MSG.tlsoff],
  timeout: ['timeout', MSG.timeout], 'no-answer': ['timeout', MSG.timeout],
  'bad-key': ['key', MSG.key], 'not-allowed': ['key', MSG.notallowed], credit: ['credit', MSG.credit], 'spend-limit': ['limit', MSG.spend],
  'too-long': ['too-long', MSG.long], busy: ['busy', MSG.busy], 'bad-request': ['request', MSG.request],
  refused: ['declined', MSG.declined], 'cut-short': ['cut', MSG.cut], unusable: ['cut', MSG.cut],
};
// bundles.compose code -> [code, message]
const FROM_COMPOSE = {
  question: ['question', MSG.question], 'question-long': ['question', MSG.questionLong], 'other-model': ['question', MSG.otherModel],
  private: ['private', MSG.private],
};

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const bytes = (s) => Buffer.byteLength(s, 'utf8');
const good = (data) => ({ ok: true, data });
const bad = (code, error, more) => Object.assign({ ok: false, code, error }, more);

// The text shown and sent, cut at its own headings: put back together with
// blank lines it is the same text, character for character.
function sectionsOf(text) {
  return text.split('\n\n').map((b) => { const i = b.indexOf('\n'); return i < 0 ? { title: '', text: b } : { title: b.slice(0, i), text: b.slice(i + 1) }; });
}
// The numbered lines of a saved text, read back out of it, with the question in
// it. null unless every line is a numbered one or one of our own headings, with
// nothing in it the page would not show: all of it is sent, so all of it counts.
function linesOf(text, headings) {
  const lines = []; let question = '';
  const left = new Set(Object.values(headings));
  for (const [i, block] of text.split('\n\n').entries()) {
    const [title, ...rows] = block.split('\n');
    if (!left.delete(title) || !rows.length || (i === 0) !== (title === headings.question)) return null;
    for (const l of rows) {
      const m = /^L(\d{1,5}): (.*)$/.exec(l);
      if (!m || tidy(m[2]).replace(/\s+/g, ' ').trim() !== m[2]) return null;
      lines.push({ n: Number(m[1]), text: m[2] });
    }
    if (i === 0) question = lines.map((l) => l.text).join('\n');
  }
  return { lines, question };
}
// The same reply with `fn` run over each piece of text in it.
const eachText = (v, fn) => (typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map((x) => eachText(x, fn)) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, eachText(x, fn)])) : v);

function register(ipcMain, d) {
  const client = d.client || defaultClient;
  const bundles = d.bundles || require('./bundles');
  const prompt = d.prompt || require('./prompt');
  const makeScrubber = d.makeScrubber || require('./scrub').makeScrubber;
  const usage = d.usage || usageLib.create({ dir: d.getDataDir, now: d.now });
  const saved = d.saved || savedLib.create({ dir: d.getDataDir, now: d.now });
  const pages = d.pages;
  const log = (action, status, detail) => { try { d.tmLog('claude', action, status, detail || ''); } catch { /* never block */ } };

  // Previews: { state: 'ready'|'sending'|'used', convId, at, where, text, ... }
  const previews = makeStore(PREVIEW_MS, d.now);
  const convs = new Map();   // id -> { where, fromStick, turns, messages, lines, scrub, bitlocker, followUps, bytes, outTokens }
  const newId = () => require('node:crypto').randomBytes(16).toString('hex');
  let current = null;        // the request on its way: { ac, convId }

  // Every handler answers in plain words, whatever goes wrong inside it.
  const safe = (fn) => async (_evt, args) => {
    try { return await fn(isObj(args) ? args : {}); }
    catch { log('request', 'failed', 'unexpected'); return bad('failed', MSG.unexpected); }
  };

  // null = go ahead. Fails closed, with its own words (the gate's talk about Syncro).
  async function scamRefusal() {
    let g;
    try { g = await d.scamGate(); } catch { g = { ok: false }; }
    if (g === null) return null;
    return isObj(g) && g.why === WHY['pc-open'] ? bad('scam', MSG.scam) : bad('scam-unknown', MSG.scamUnknown);
  }
  const storageProblem = () => travel.storageProblem({ dataDir: d.getDataDir(), execPath: d.execPath, env: d.env || process.env });
  // An installed copy could be on a customer's PC, where what is saved would
  // stay. Asked once each time the app is run. true = go ahead.
  let ownPc = false;
  async function isOwnPc(what, button) {
    if (ownPc || d.isPackaged !== true || d.isWinPE === true || !travel.onSystemDrive(d.execPath, d.env || process.env)) return true;
    ownPc = await d.askDestructive('Is this your own PC?', 'TM Toolset is running from this PC, not from a stick. ' + what + ' Only carry on if this PC belongs to the shop.', button) === true;
    return ownPc;
  }
  const month = async () => { const m = await usage.month(); return m.ok ? m.usd : null; };
  // The header monitor's readings: main's own copy, asked for afresh each time.
  // null when the monitor is off, has under 30 seconds of readings, or this is
  // TM Rescue. Nothing from it is logged or kept, except inside a preview.
  function performanceNow() {
    if (d.isWinPE === true || typeof d.performance !== 'function') return null;
    let snap = null;
    try { snap = d.performance(); } catch { snap = null; }
    return bundles.performanceUsable(snap) ? snap : null;
  }

  // ---- Settings -------------------------------------------------------------
  ipcMain.handle('ask:status', safe(async () => {
    const pub = await d.settings.getClaudePublic();
    const blocked = await scamRefusal();
    let savedCount = null;
    try { savedCount = (await saved.list()).length; } catch { /* damaged: the list says so */ }
    // Performance: when it was read and a few words on it, or null with the reason beside it.
    const performance = bundles.performanceSummary(performanceNow());
    return good({
      hasKey: pub.hasKey === true, limitUsd: pub.limitUsd, limitNote: MSG.limitNote, usedUsd: await month(), canSave: !storageProblem(),
      blocked: blocked ? blocked.code : null, blockedWhy: blocked ? blocked.error : '', isRescue: d.isWinPE === true,
      sending: !!current, pages: Object.assign({}, pages.summary(), { performance }),
      performanceWhy: performance ? '' : d.isWinPE === true ? MSG.performanceRescue : MSG.performance,
      savedCount, instructions: prompt.SYSTEM,
    });
  }));

  ipcMain.handle('ask:saveKey', safe(async (a) => {
    const p = storageProblem();
    if (p) return bad('unsaved', p === 'single-file' ? MSG.singleKey : MSG.fallbackKey);
    const key = str(a.key, 300).trim();
    if (!d.settings.claudeKeyOk(key)) return bad('key-format', MSG.keyformat);
    if (!(await isOwnPc('The key would be saved on this PC, and anyone who uses it could spend your Claude credit.', 'Yes, save the key here'))) return bad('cancelled', 'Cancelled. The key was not saved.', { cancelled: true });
    let pub;
    try { pub = await d.settings.saveClaude({ key }); } catch { log('save key', 'failed'); return bad('unsaved', MSG.settings); }
    log('save key', 'done');
    return good(pub);
  }));

  ipcMain.handle('ask:removeKey', safe(async () => {
    if (current) current.ac.abort();
    let r;
    try { r = await d.settings.removeClaude(); } catch { log('remove key', 'failed'); return bad('unsaved', MSG.removeFailed); }
    log('remove key', r.leftover ? 'part done' : 'done', r.leftover ? r.leftover + ' old copies left' : '');
    if (r.leftover) return bad('leftover', MSG.leftover);
    return good({ hasKey: r.hasKey === true, limitUsd: r.limitUsd });
  }));

  ipcMain.handle('ask:setLimit', safe(async (a) => {
    if (d.settings.claudeLimit(a.limitUsd) === null) return bad('limit-value', MSG.limitValue);
    try { const pub = await d.settings.saveClaude({ limitUsd: a.limitUsd }); log('set limit', 'done', '$' + pub.limitUsd); return good(pub); }
    catch { return bad('unsaved', MSG.settings); }
  }));

  // One request, with the money set aside first. `run` makes the call. Returns
  // the client's answer with costUsd, or a refusal for the page. The caller has
  // already set `current`.
  async function paid({ bodyBytes, maxTokens, extraTokens, limitUsd, run, action }) {
    const signal = current.ac.signal;
    const held = await usage.reserve(usageLib.worstUsd(bodyBytes, maxTokens, extraTokens), limitUsd);
    if (!held.ok) { log(action, 'refused', held.code); return bad(held.code === 'limit' ? 'limit' : 'usage', held.code === 'limit' ? MSG.limit : held.code === 'damaged' ? MSG.usageDamaged : MSG.usage, { sent: false }); }
    let r;
    try { r = await run(signal); } catch { r = { ok: false, code: 'no-answer', sent: true }; }
    const cost = usageLib.costOf(r.usage);
    // Counted straight away. If the stick cannot be written now, what was set
    // aside stays counted, which is never too little.
    try {
      if (cost !== null) await usage.settle(held.id, r.usage, r.date);
      else if (!r.ok && r.sent === false) await usage.release(held.id, r.date);
    } catch { log(action, 'cost not saved'); }
    const u = r.usage || {};
    log(action, r.ok ? 'done' : 'failed', (r.ok ? '' : r.code + (r.status ? ' ' + r.status : '') + ', ')
      + client.MODEL + (cost !== null ? ', in ' + ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)) + ', out ' + u.output_tokens + ', $' + cost.toFixed(4) : ''));
    if (r.ok) return Object.assign(r, { costUsd: cost });
    if (r.code === 'cancelled') return bad('cancelled', r.sent ? MSG.cancelledSent : MSG.cancelled, { sent: r.sent !== false, costUsd: cost });
    const [code, text] = FROM_CLIENT[r.code] || ['cut', MSG.cut];
    return bad(code, text, { sent: r.sent !== false, costUsd: cost });
  }

  ipcMain.handle('ask:testKey', safe(async () => {
    if (current) return bad('sending', MSG.sending);
    current = { ac: new AbortController(), convId: null };
    try {
      const refused = await scamRefusal(); if (refused) return refused;
      const { key, limitUsd } = await d.settings.getClaudeForApi();
      if (!key) return bad('key', MSG.nokey);
      const r = await paid({ bodyBytes: bytes(client.testBody()), maxTokens: client.TEST_MAX_TOKENS, limitUsd, action: 'test key', run: (signal) => client.testKey({ key, signal, fetchImpl: d.fetchImpl }) });
      if (!r.ok) return bad(r.code, r.error);
      return good({ accepted: true, costUsd: r.costUsd, usedUsd: await month() });
    } finally { current = null; }
  }));

  // ---- Preview --------------------------------------------------------------
  // This PC's facts and the names to take out. null when they cannot be read.
  async function readFacts() {
    try {
      const f = await d.runPowerShellScript({ scriptPath: path.join(__dirname, 'facts.ps1'), scriptArgs: [], timeoutMs: FACTS_MS });
      return isObj(f) && f.ok === true && isObj(f.private) ? f : null;
    } catch { return null; }
  }
  // Were the names all read, in the form they should be? "complete" alone is not
  // believed: a name that did not come through would not be taken out.
  const namesRead = (p) => p.complete === true && typeof p.pcName === 'string' && !!p.pcName.trim()
    && [p.accounts, p.domains, p.serials, p.macs].every(Array.isArray) && p.accounts.length > 0;
  // Names that could not be read do not stop the question (Safe Mode can hide some),
  // but the preview has to say what to look for.
  const UNREAD = { people: 'people\'s full names', domain: 'the work network name', serials: 'serial numbers' };
  const noticeFor = (p) => {
    const list = (Array.isArray(p.unread) ? p.unread : p.unread ? [p.unread] : []).map((k) => UNREAD[k] || 'some names');
    if (!list.length) return '';
    return 'Windows could not tell the app ' + list.join(' or ') + ', so those may not have been taken out. Read the text below closely before you send it.';
  };
  // For a question typed about another PC only the typed words are sent, so the
  // patterns alone will do when this PC's own names cannot be read.
  const scrubberFor = (f) => makeScrubber(f ? { pcName: f.private.pcName, accounts: f.private.accounts, domains: f.private.domains, serials: f.private.serials, macs: f.private.macs } : {});
  const BL = ['on', 'suspended', 'off'];

  function keepPreview(p) {
    const previewId = previews.put(Object.assign({ state: 'ready' }, p));
    return { previewId, text: p.text, sections: sectionsOf(p.text), bitlocker: p.bitlocker, where: p.where, notice: p.notice || '' };
  }

  ipcMain.handle('ask:preview', safe(async (a) => {
    const refused = await scamRefusal(); if (refused) return refused;
    const wanted = Array.isArray(a.pages) ? PAGES.filter((p) => a.pages.includes(p)) : [];
    const conv = a.convId ? convs.get(String(a.convId)) : null;
    if (a.convId && !conv) return bad('expired', MSG.ended);
    if (conv && conv.followUps >= MAX_FOLLOW_UPS) return bad('follow-ups', MSG.followUps);
    if (conv && conv.fromStick && wanted.length) return bad('page', MSG.savedPage);
    const where = conv ? conv.where : a.where === 'other' ? 'other' : 'this';
    if (!conv && where === 'this' && d.isWinPE === true) return bad('facts', MSG.winpe);

    const results = {};
    if (where === 'this') {
      for (const p of wanted) {
        if (p === 'performance') {
          const snap = performanceNow();
          if (!snap || !bundles.performanceSummary(snap)) return bad('page', d.isWinPE === true ? MSG.performanceRescue : MSG.performance);
          results[p] = snap;
          continue;
        }
        const k = pages.get(p); if (!k) return bad('page', MSG.page); results[p] = k.data;
      }
    }
    let facts = null; let scrub; let bitlocker; let notice = '';
    if (conv) { scrub = conv.scrub; bitlocker = conv.bitlocker; notice = conv.notice || ''; } else {
      const f = await readFacts();
      if (where === 'this') {
        if (!f || !namesRead(f.private)) { log('preview', 'refused', 'facts'); return bad('facts', MSG.facts); }
        // Only the facts go on; the private part stops here.
        facts = Object.assign({}, f); delete facts.private;
        notice = noticeFor(f.private);
        bitlocker = BL.includes(f.bitlocker) ? f.bitlocker : 'unknown';
      } else bitlocker = 'unknown';
      scrub = scrubberFor(f);
    }
    const other = isObj(a.other) ? { make: str(a.other.make, 80), model: str(a.other.model, 80) } : {};
    const c = bundles.compose({ where, facts, other, question: str(a.question, 4001), pages: results, scrub, startAt: conv ? conv.lines.length + 1 : 1, followUp: !!conv });
    if (!c || c.ok !== true) { const [code, text] = FROM_COMPOSE[c && c.code] || ['build', MSG.build]; return bad(code, text); }
    if (bytes(c.text) + (conv ? conv.bytes : 0) > MAX_CONV_BYTES) return bad('too-long', MSG.long);
    return good(keepPreview({ convId: conv ? String(a.convId) : null, turn: conv ? conv.turns.length : 0, where, text: c.text, lines: c.lines, question: c.question, scrub, bitlocker, notice, fromStick: false }));
  }));

  // ---- Send -----------------------------------------------------------------
  ipcMain.handle('ask:send', safe(async (a) => {
    // Set before anything is waited for, so a second click cannot get past here.
    if (current) return bad('sending', MSG.sending);
    const p = previews.peek(a.previewId);
    if (!p || p.state !== 'ready') return bad('expired', MSG.expired);
    const conv = p.convId ? convs.get(p.convId) : null;
    if (p.convId && (!conv || conv.turns.length !== p.turn)) return bad('expired', conv ? MSG.expired : MSG.ended);
    const me = { ac: new AbortController(), convId: p.convId };
    current = me;
    p.state = 'sending';
    let sent = false;
    try {
      const refused = await scamRefusal(); if (refused) return refused;
      const { key, limitUsd } = await d.settings.getClaudeForApi();
      if (!key) return bad('key', MSG.nokey);
      if (me.ac.signal.aborted) return bad('cancelled', MSG.cancelled);
      // Earlier messages go back exactly as they were, Claude's own included.
      const messages = (conv ? conv.messages : []).concat([{ role: 'user', content: p.text }]);
      const req = { system: prompt.SYSTEM, messages, schema: prompt.SCHEMA };
      const r = await paid({
        bodyBytes: bytes(client.bodyText(req)), maxTokens: client.MAX_TOKENS, extraTokens: conv ? conv.outTokens : 0, limitUsd, action: 'ask',
        run: (signal) => client.ask(Object.assign({ key, signal, fetchImpl: d.fetchImpl }, req)),
      });
      sent = r.ok || r.sent;
      const money = { costUsd: typeof r.costUsd === 'number' ? r.costUsd : null, usedUsd: await month(), limitUsd };
      if (!r.ok) return bad(r.code, r.error, money);
      const lines = (conv ? conv.lines : []).concat(p.lines);
      const checked = prompt.checkReply(r.json, lines);
      if (!checked || checked.ok !== true) { log('ask', 'failed', 'reply not usable'); return bad('cut', MSG.cut, money); }
      // Closed while the answer was on its way: do not bring it back.
      if (p.convId && !convs.has(p.convId)) return bad('expired', MSG.ended, money);

      let convId = p.convId; let c = conv;
      if (!c) {
        convId = newId();
        c = { where: p.where, fromStick: p.fromStick, turns: [], messages: [], lines: [], scrub: p.scrub, bitlocker: p.bitlocker, notice: p.notice, followUps: -1, bytes: 0, outTokens: 0 };
        convs.set(convId, c);
        while (convs.size > MAX_CONVS) convs.delete(convs.keys().next().value);
      }
      c.messages = messages.concat([{ role: 'assistant', content: r.content }]);
      c.turns.push({ text: p.text, question: p.question, reply: checked.reply });
      c.lines = lines; c.followUps += 1; c.bytes += bytes(p.text);
      c.outTokens += (r.usage && Number(r.usage.output_tokens)) || 0;
      return good(Object.assign({ convId, reply: checked.reply, bitlocker: c.bitlocker, followUpsLeft: MAX_FOLLOW_UPS - c.followUps, lines }, money));
    } finally {
      // Not sent: the same preview can be tried again or saved. Sent: it is used
      // up, and can only be saved.
      p.state = sent ? 'used' : 'ready';
      if (current === me) current = null;
    }
  }));

  ipcMain.handle('ask:cancel', safe(async () => { if (!current) return good({ cancelled: false }); current.ac.abort(); return good({ cancelled: true }); }));

  ipcMain.handle('ask:end', safe(async (a) => {
    const id = String(a.convId || '');
    if (current && id && current.convId === id) current.ac.abort();
    return good({ ended: convs.delete(id) });
  }));

  // ---- Saved questions ------------------------------------------------------
  ipcMain.handle('ask:save', safe(async (a) => {
    const p = storageProblem();
    if (p) return bad('unsaved', p === 'single-file' ? MSG.singleQ : MSG.fallbackQ);
    let item;
    // Only what the page showed is kept: the checked reply, not Claude's raw one.
    const kept = (c) => c.turns.map((t) => ({ text: t.text, question: t.question, answer: t.reply }));
    if (a.convId) {
      const c = convs.get(String(a.convId));
      if (!c) return bad('expired', MSG.ended);
      // Text only: Claude's hidden working stays in memory and is never saved.
      item = { where: c.where, bitlocker: c.bitlocker, notice: c.notice, turns: kept(c) };
    } else {
      const v = previews.peek(a.previewId);
      if (!v) return bad('expired', MSG.expired);
      const c = v.convId ? convs.get(v.convId) : null;
      item = { where: v.where, bitlocker: v.bitlocker, notice: v.notice, turns: (c ? kept(c) : []).concat([{ text: v.text, question: v.question }]) };
    }
    if (!(await isOwnPc('The question, with details of the PC it is about, would be saved on this PC for 30 days.', 'Yes, save the question here'))) return bad('cancelled', 'Cancelled. The question was not saved.', { cancelled: true });
    item.title = item.turns[0].question.split('\n')[0].slice(0, 120);
    let r;
    try { r = await saved.save(item); } catch (e) { log('save question', 'failed'); return bad('unsaved', e && e.code === 'unread' ? 'The question was not saved. ' + MSG.savedRead : MSG.unsaved); }
    if (!r.ok) return bad('unsaved', r.code === 'saved-full' ? MSG.savedFull : MSG.savedLong);
    log('save question', 'done');
    return good({ id: r.id, savedAt: new Date(r.savedAt).toISOString() });
  }));

  ipcMain.handle('ask:listSaved', safe(async () => {
    try { return good(await saved.list()); } catch { return bad('unsaved', MSG.savedRead); }
  }));

  // Brings a saved question back. The answered part becomes a conversation; a
  // question still waiting becomes a preview, sent exactly as it was saved.
  // The file could have been changed on another PC, so nothing in it is sent that
  // the page is not given: the text must be our own headings and numbered lines,
  // and only the checked reply goes on. Both are scrubbed by pattern alone. This
  // PC's own names are for what is typed next: a bench account called "tech"
  // must not lock a saved question that says "tech checked RAM".
  ipcMain.handle('ask:openSaved', safe(async (a) => {
    let x;
    try { x = await saved.open(String(a.id || '')); } catch { return bad('unsaved', MSG.savedRead); }
    if (!x) return bad('expired', MSG.savedGone);
    const refused = await scamRefusal(); if (refused) return refused;
    const scrub = scrubberFor(await readFacts());
    const byPattern = scrubberFor(null);
    const where = x.where === 'other' ? 'other' : 'this';
    const bitlocker = where === 'this' && BL.includes(x.bitlocker) ? x.bitlocker : 'unknown';
    const notice = str(x.notice, 400);
    const c = { where, fromStick: true, turns: [], messages: [], lines: [], scrub, bitlocker, notice, followUps: -1, bytes: 0, outTokens: 0 };
    let waiting = null;
    for (const t of x.turns) {
      if (waiting) return bad('unsaved', MSG.savedRead);
      const read = linesOf(t.text, bundles.HEADINGS);
      if (!read || read.lines.some((l, i) => l.n !== c.lines.length + 1 + i)) return bad('unsaved', MSG.savedRead);
      const { lines: own, question } = read;
      if (own.some((l) => byPattern.left(l.text).length)) return bad('private', MSG.savedPrivate);
      if (c.bytes + bytes(t.text) > MAX_CONV_BYTES || c.turns.length > MAX_FOLLOW_UPS) return bad('unsaved', MSG.savedRead);
      if (!isObj(t.answer)) { waiting = { text: t.text, question, own }; continue; }
      const lines = c.lines.concat(own);
      const k = prompt.checkReply(t.answer, lines);
      if (!k || k.ok !== true) return bad('unsaved', MSG.savedRead);
      const reply = eachText(k.reply, byPattern.clean);
      c.messages.push({ role: 'user', content: t.text }, { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(reply) }] });
      c.turns.push({ text: t.text, question, reply });
      c.lines = lines; c.followUps += 1; c.bytes += bytes(t.text);
    }
    if (waiting && c.followUps >= MAX_FOLLOW_UPS) return bad('unsaved', MSG.savedRead);
    let convId = null;
    if (c.turns.length) {
      convId = newId(); convs.set(convId, c);
      while (convs.size > MAX_CONVS) convs.delete(convs.keys().next().value);
    }
    const out = { id: x.id, savedAt: new Date(x.savedAt).toISOString(), title: x.title, where, bitlocker, convId, followUpsLeft: MAX_FOLLOW_UPS - Math.max(0, c.followUps), lines: c.lines, turns: c.turns.map((t) => ({ question: t.question, text: t.text, reply: t.reply })), preview: null };
    if (waiting) out.preview = keepPreview({ convId, turn: c.turns.length, where, text: waiting.text, lines: waiting.own, question: waiting.question, scrub, bitlocker, notice, fromStick: true });
    return good(out);
  }));

  ipcMain.handle('ask:deleteSaved', safe(async (a) => {
    try { return (await saved.remove(String(a.id || ''))) ? good({ removed: true }) : bad('expired', MSG.savedGone); }
    catch (e) { return bad('unsaved', e && e.code === 'unread' ? MSG.savedRead : MSG.savedDelete); }
  }));

  // ---- The ticket note ------------------------------------------------------
  // Built here from main's own copy of the question and reply, escaped, and
  // always private. The page asks the wrong-customer question before this.
  ipcMain.handle('ask:note', safe(async (a) => {
    const refused = await scamRefusal(); if (refused) return refused;
    const c = convs.get(String(a.convId || ''));
    if (!c || !c.turns.length) return bad('expired', MSG.ended);
    const { subdomain, token } = await d.settings.getForApi();
    if (!subdomain || !token) return bad('syncro', MSG.noSyncro);
    const body = d.syncro.buildClaudeNote({ problem: c.turns[0].question, fixed: str(a.whatFixed, MAX_FIXED), cause: c.turns[c.turns.length - 1].reply.cause }, await d.brandName());
    const r = await d.syncro.postComment({ subdomain, token, ticketId: a.ticketId, hidden: true, subject: 'Diagnosis notes', body });
    log('ticket note', r && r.ok ? 'done' : 'failed');
    if (!r || !r.ok) return bad('syncro', (r && r.message) || MSG.note);
    return good({ message: 'Private note saved to the ticket.' });
  }));
}

module.exports = { register, MSG, PAGES, MAX_CONV_BYTES, MAX_FOLLOW_UPS, sectionsOf, linesOf };
