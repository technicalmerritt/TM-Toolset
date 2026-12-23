'use strict';
// Questions for Claude saved on the stick (claude-questions.json in the data
// folder), so one written on a PC with no internet can be sent from the bench.
//
// Only text that has already been scrubbed and shown in the preview is kept,
// with Claude's answer as text. The key is never in it. Everything here is
// removed after 30 days, by this file and by "Data on this stick"
// (stickdata.js), which shares the queue below so neither can undo the other.
//
// Nothing here logs.

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = 'claude-questions.json';
const KEEP_DAYS = 30;
const MAX_ITEMS = 50;
const MAX_ITEM_CHARS = 400000;
const DAY = 86400000;
const CLOCK_FLOOR = Date.UTC(2026, 0, 1);   // an earlier clock is not trusted to age anything (as stickdata.js)
const ID_RE = /^[0-9a-f]{16}$/;

// When an entry was saved, as far as can be known at time t. A customer's PC
// with a flat clock battery can date one 2016 or 2090: one from before this app
// or from the future counts as saved now, so its 30 days start here. When this
// PC's own clock is the wrong one, the date is left alone.
const datedAt = (at, t) => (t >= CLOCK_FLOOR && !(at >= CLOCK_FLOOR && at <= t) ? t : at);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

let chain = Promise.resolve();
function serial(fn) { const run = chain.then(fn, fn); chain = run.then(() => undefined, () => undefined); return run; }

const goodItem = (x) => isObj(x) && ID_RE.test(String(x.id)) && Number.isFinite(x.savedAt) && Array.isArray(x.turns) && x.turns.length > 0
  && x.turns.every((t) => isObj(t) && typeof t.text === 'string' && typeof t.question === 'string');

function create(o) {
  const dir = () => (typeof o.dir === 'function' ? o.dir() : o.dir);
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const file = () => path.join(dir(), FILE);

  // Missing is empty. Damaged throws, so it is never overwritten with nothing.
  // The code tells it apart from a stick that cannot be written to.
  const unread = () => Object.assign(new Error('the questions file could not be read'), { code: 'unread' });
  async function read() {
    let raw;
    try { raw = await fsp.readFile(file(), 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return []; throw unread(); }
    let d;
    try { d = JSON.parse(raw); } catch { throw unread(); }
    if (!isObj(d) || !Array.isArray(d.items)) throw unread();
    return d.items.filter(goodItem);
  }
  async function write(items) {
    const f = file();
    const tmp = f + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try { await fsp.writeFile(tmp, JSON.stringify({ version: 1, items }), 'utf8'); await fsp.rename(tmp, f); }
    catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } throw e; }
  }
  // What is still inside its 30 days; the file is rewritten when some are not,
  // or when a date was wrong.
  async function current() {
    const all = await read();
    const t = now();
    if (!(t >= CLOCK_FLOOR)) return all;
    let wrong = false;
    for (const x of all) { const at = datedAt(x.savedAt, t); if (at !== x.savedAt) { x.savedAt = at; wrong = true; } }
    const kept = all.filter((x) => x.savedAt >= t - KEEP_DAYS * DAY);
    if (wrong || kept.length !== all.length) { try { await write(kept); } catch { /* a stick that is full or read-only can still be read; tried again next time */ } }
    return kept;
  }

  // item: { where, title, bitlocker, notice, turns: [{ text, question, lines, answer? }] }.
  const save = (item) => serial(async () => {
    const x = { id: crypto.randomBytes(8).toString('hex'), savedAt: now(), where: item.where === 'other' ? 'other' : 'this', title: String(item.title || '').slice(0, 120), bitlocker: String(item.bitlocker || 'unknown').slice(0, 20), notice: String(item.notice || '').slice(0, 400), turns: item.turns };
    if (!goodItem(x) || JSON.stringify(x).length > MAX_ITEM_CHARS) return { ok: false, code: 'too-long' };
    const items = await current();
    if (items.length >= MAX_ITEMS) return { ok: false, code: 'saved-full' };
    items.push(x);
    await write(items);
    return { ok: true, id: x.id, savedAt: x.savedAt };
  });
  const list = () => serial(async () => (await current())
    .map((x) => ({ id: x.id, savedAt: new Date(x.savedAt).toISOString(), title: x.title, where: x.where, answered: x.turns.every((t) => isObj(t.answer)), question: x.turns[0].question.slice(0, 200) }))
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1)));
  const open = (id) => serial(async () => (await current()).find((x) => x.id === id) || null);
  const remove = (id) => serial(async () => {
    const items = await current();
    const kept = items.filter((x) => x.id !== id);
    if (kept.length === items.length) return false;
    await write(kept);
    return true;
  });
  return { save, list, open, remove };
}

module.exports = { create, serial, datedAt, FILE, KEEP_DAYS, ID_RE };
