'use strict';
// What Claude has cost this stick this month (claude-usage.json, beside
// tools.json). Its own file, because a counter in tools.json would make every
// boot stick look out of date.
//
// Before a request goes out, reserve() sets aside the most it could cost and
// refuses if that would pass the monthly limit. settle() swaps that for the
// real cost once Claude has said what was used. If no answer came, nothing is
// called and the money stays set aside, because it may still be charged.
// release() is only for a request that was certainly not charged for.
//
// This counts one stick only. The spend limit in the Claude Console is the
// real stop. A file that cannot be read or written refuses the request.
//
// It can also be passed: until Claude has given the date, a PC whose clock is
// months fast counts towards the wrong month, and nothing on the PC can prove it.
// Settings says so (limitNote in ask:status).
//
// Money is kept in whole millionths of a dollar. Nothing here names a customer
// or a question.

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = 'claude-usage.json';
const PRICE = Object.freeze({ input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 });   // dollars per million tokens = millionths per token
const DEFAULT_LIMIT_USD = 10;
const KEEP_MONTHS = 13;
// Added to a request's own bytes: what the API adds around the messages (the
// instructions for a structured answer, say).
const OVERHEAD_TOKENS = 1000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

// The most a request can cost: every byte a token of its own (a token is never
// less than a byte), all of it written to the cache, and a full-length answer.
// extraTokens: earlier answers sent back, whose hidden part may not show in the bytes.
function worstUsd(bytes, maxTokens, extraTokens) {
  return ((bytes + OVERHEAD_TOKENS + (extraTokens || 0)) * PRICE.cacheWrite + maxTokens * PRICE.output) / 1e6;
}
// The real cost, or null when the answer's numbers cannot be used.
function costOf(usage) {
  if (!isObj(usage)) return null;
  const input = count(usage.input_tokens); const output = count(usage.output_tokens);
  const write = usage.cache_creation_input_tokens == null ? 0 : count(usage.cache_creation_input_tokens);
  const read = usage.cache_read_input_tokens == null ? 0 : count(usage.cache_read_input_tokens);
  if (input === null || output === null || write === null || read === null) return null;
  return Math.ceil(input * PRICE.input + write * PRICE.cacheWrite + read * PRICE.cacheRead + output * PRICE.output) / 1e6;
}
const micro = (usd) => Math.ceil(usd * 1e6 - 1e-6);

/**
 * @param {object} o
 * @param {string|Function} o.dir      the data folder, or a function returning it
 * @param {Function} [o.now]           () => ms, this PC's clock
 * @param {Function} [o.uptime]        () => ms that only ever goes up
 */
function create(o) {
  const dir = () => (typeof o.dir === 'function' ? o.dir() : o.dir);
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const uptime = typeof o.uptime === 'function' ? o.uptime : () => Math.round(process.uptime() * 1000);
  const file = () => path.join(dir(), FILE);
  let seen = null;   // { api, up }: the API's own time, and our uptime when it was read
  let chain = Promise.resolve();
  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.then(() => {}, () => {}); return run; };

  // Refused like any other, but only deleting the file puts it right, so it has its own code.
  const damaged = () => Object.assign(new Error('not a usage file'), { code: 'damaged' });
  async function read() {
    let raw;
    try { raw = await fsp.readFile(file(), 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return { version: 1, lastApi: null, months: {} }; throw e; }
    let d;
    try { d = JSON.parse(raw); } catch { throw damaged(); }
    if (!isObj(d) || !isObj(d.months)) throw damaged();
    for (const k of Object.keys(d.months)) {
      const m = d.months[k];
      if (!/^\d{4}-\d{2}$/.test(k) || !isObj(m) || count(m.spent) === null || count(m.requests) === null || !isObj(m.open)
        || Object.values(m.open).some((v) => count(v) === null)) throw damaged();
    }
    return { version: 1, lastApi: Number.isFinite(d.lastApi) ? d.lastApi : null, months: d.months };
  }
  async function write(d) {
    const keep = Object.keys(d.months).sort().slice(-KEEP_MONTHS);
    d.months = Object.fromEntries(keep.map((k) => [k, d.months[k]]));
    const f = file();
    const tmp = f + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try { await fsp.writeFile(tmp, JSON.stringify(d), 'utf8'); await fsp.rename(tmp, f); }
    catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } throw e; }
  }

  // A customer PC's clock may be wrong, so Claude's own time is used once an
  // answer has given it, and the clock is never believed when it is earlier
  // than the last time Claude gave.
  function timeNow(d) {
    if (seen) return seen.api + Math.max(0, uptime() - seen.up);
    const t = now();
    return d.lastApi && !(t >= d.lastApi) ? d.lastApi : t;
  }
  const bucket = (d, k) => { if (!isObj(d.months[k])) d.months[k] = { spent: 0, requests: 0, open: {} }; return d.months[k]; };
  const total = (m) => (m ? m.spent + Object.values(m.open).reduce((a, b) => a + b, 0) : 0);
  // Claude has said what the time is: anything filed under a later month was
  // filed by a clock that was wrong, so it belongs to this one.
  function noteDate(d, date) {
    if (!Number.isFinite(date)) return;
    seen = { api: date, up: uptime() };
    d.lastApi = Math.max(d.lastApi || 0, date);
    const real = monthOf(date);
    for (const k of Object.keys(d.months)) {
      if (k <= real) continue;
      const from = d.months[k]; const to = bucket(d, real);
      to.spent += from.spent; to.requests += from.requests; Object.assign(to.open, from.open);
      delete d.months[k];
    }
  }

  const reserve = (usd, limitUsd) => serial(async () => {
    const want = micro(usd);
    if (!(want > 0)) return { ok: false, code: 'usage' };
    let d;
    try { d = await read(); } catch (e) { return { ok: false, code: e && e.code === 'damaged' ? 'damaged' : 'usage' }; }
    const k = monthOf(timeNow(d));
    const m = bucket(d, k);
    if (total(m) + want > micro(Number.isFinite(limitUsd) ? limitUsd : DEFAULT_LIMIT_USD)) return { ok: false, code: 'limit' };
    const id = crypto.randomBytes(8).toString('hex');
    m.open[id] = want;
    m.requests += 1;
    try { await write(d); } catch { return { ok: false, code: 'usage' }; }
    return { ok: true, id };
  });

  // Put the real cost in place of what was set aside. Returns what is now
  // counted for the request, in dollars.
  const settle = (id, usage, date) => serial(async () => {
    const d = await read();
    const k = Object.keys(d.months).find((x) => Object.prototype.hasOwnProperty.call(d.months[x].open, id));
    if (!k) return { ok: false };
    const m = d.months[k];
    const cost = costOf(usage);
    const held = m.open[id];
    if (cost !== null) {
      delete m.open[id];
      // The month it was charged in is the one Claude's clock gives.
      const real = Number.isFinite(date) ? monthOf(date) : k;
      const to = bucket(d, real);
      to.spent += micro(cost);
      if (to !== m) { m.requests -= 1; to.requests += 1; }
    }
    noteDate(d, date);
    await write(d);
    return { ok: true, usd: cost !== null ? cost : held / 1e6, exact: cost !== null };
  });

  const release = (id, date) => serial(async () => {
    const d = await read();
    for (const m of Object.values(d.months)) if (Object.prototype.hasOwnProperty.call(m.open, id)) { delete m.open[id]; m.requests = Math.max(0, m.requests - 1); }
    noteDate(d, date);
    await write(d);
    return { ok: true };
  });

  // { ok, month, usd, requests }: what is counted so far this month.
  const month = () => serial(async () => {
    let d;
    try { d = await read(); } catch { return { ok: false, code: 'usage' }; }
    const k = monthOf(timeNow(d));
    const m = d.months[k];
    return { ok: true, month: k, usd: total(m) / 1e6, requests: m ? m.requests : 0 };
  });

  return { reserve, settle, release, month };
}

module.exports = { create, worstUsd, costOf, FILE, PRICE, DEFAULT_LIMIT_USD };
