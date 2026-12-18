'use strict';
// Storage drivers: downloads from the makers' own servers. Pure apart from the file it
// writes: `fetch` is passed in (main passes the real one, tests a fake).
//
// - https only, and only to the hosts in drivers.HOSTS (exact names)
// - redirects followed by hand (redirect: 'manual'), at most 5, every hop checked again
// - honest User-Agent, no cookies, no referrer
// - a size cap (and an exact size when the maker's list gives one), an idle timeout,
//   and Cancel through job.abort()
// - written under a working name and renamed only when whole, so a failed download
//   never leaves a file that looks finished
//
// Errors carry a code: EHOST (not an allowed https host), EREDIRECT, EHTTP (status in
// e.status), EBIG (over the cap), ESIZE (not the size the maker's list gives), EIDLE,
// EOFFLINE (the server couldn't be reached), ECANCELLED.

const fsp = require('node:fs/promises');
const D = require('./drivers');

const UA = 'TM-Toolset/1.0';
const MAX_HOPS = 5;

function nErr(code, msg, extra) {
  const e = new Error(msg);
  e.code = code;
  e.tmNet = true;
  if (extra) Object.assign(e, extra);
  return e;
}

// Host name only, for messages and logs (never a query string or path).
const hostOf = (u) => { try { return new URL(String(u)).hostname; } catch { return ''; } };

// Open the response for `url`, following up to five redirects by hand.
async function open(url, o) {
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  let next = String(url || '');
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!D.isHttpsAllowed(next)) throw nErr('EHOST', 'The download was refused because ' + (hostOf(next) || 'the link') + " isn't one of the makers' servers TM Toolset uses.");
    let res;
    try {
      res = await fetchImpl(next, {
        method: 'GET', redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { 'User-Agent': UA, Accept: '*/*' }, signal: o.signal,
      });
    } catch (e) {
      if (o.job && o.job.cancelled) throw nErr('ECANCELLED', 'Cancelled.');
      if (o.idle && o.idle.fired) throw nErr('EIDLE', hostOf(next) + ' stopped sending.');
      throw nErr('EOFFLINE', hostOf(next) + " couldn't be reached.", { cause: e });
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null;
      try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* nothing to drain */ }
      if (!loc) throw nErr('EHTTP', hostOf(next) + ' redirected nowhere.', { status: res.status });
      try { next = new URL(loc, next).href; } catch { throw nErr('EHOST', 'The download was redirected to a link that is not valid.'); }
      continue;
    }
    if (!res.ok) {
      try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* ignore */ }
      throw nErr('EHTTP', hostOf(next) + ' answered ' + res.status + '.', { status: res.status });
    }
    return res;
  }
  throw nErr('EREDIRECT', 'The download was redirected too many times.');
}

// Read the body chunk by chunk, calling sink(chunk) for each. Enforces the cap and the
// idle timeout; returns the byte count.
async function drain(res, o, sink) {
  const max = Number(o.maxBytes) || 0;
  const lenHdr = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
  const encoded = res.headers && typeof res.headers.get === 'function' && res.headers.get('content-encoding');
  const total = !encoded && lenHdr && /^\d+$/.test(lenHdr) ? Number(lenHdr) : 0;
  if (max && total > max) throw nErr('EBIG', hostOf(o.url) + ' offered a file larger than expected.');
  if (o.exactSize && total && total !== o.exactSize) throw nErr('ESIZE', hostOf(o.url) + " offered a file that isn't the size its list gives.");
  if (!res.body) throw nErr('EHTTP', hostOf(o.url) + ' sent nothing.');
  let got = 0;
  try {
    for await (const chunk of res.body) {
      o.kick();
      if (o.job && o.job.cancelled) throw nErr('ECANCELLED', 'Cancelled.');
      const buf = Buffer.from(chunk);
      got += buf.length;
      if (max && got > max) throw nErr('EBIG', hostOf(o.url) + ' sent a file larger than expected.');
      try { await sink(buf); } catch (de) { if (de && typeof de === 'object') de.tmDisk = true; throw de; }
      if (o.onBytes) { try { o.onBytes(got, o.exactSize || total || 0); } catch { /* progress is best-effort */ } }
    }
  } catch (e) {
    if (e && (e.tmNet || e.tmDisk)) throw e;                     // ours, or the disk (not the network)
    if (o.job && o.job.cancelled) throw nErr('ECANCELLED', 'Cancelled.');
    if (o.idle && o.idle.fired) throw nErr('EIDLE', hostOf(o.url) + ' stopped sending.');
    throw nErr('EOFFLINE', 'The connection to ' + hostOf(o.url) + ' was lost.', { cause: e });
  }
  if (o.job && o.job.cancelled) throw nErr('ECANCELLED', 'Cancelled.');
  if (o.exactSize && got !== o.exactSize) throw nErr('ESIZE', hostOf(o.url) + " sent a file that isn't the size its list gives.");
  if (total && got !== total) throw nErr('EOFFLINE', 'The connection to ' + hostOf(o.url) + ' was cut short.');
  return got;
}

// Shared set-up: abort controller wired to job.abort and the idle timer.
async function withRequest(url, opts, work) {
  const o = Object.assign({}, opts || {});
  const ac = new AbortController();
  const idle = { timer: null, fired: false };
  const idleMs = Number(o.idleMs) || D.LIMITS.idleMs;
  const kick = () => { clearTimeout(idle.timer); idle.timer = setTimeout(() => { idle.fired = true; ac.abort(); }, idleMs); };
  const job = o.job || null;
  if (job) {
    if (job.cancelled) throw nErr('ECANCELLED', 'Cancelled.');
    job.abort = () => ac.abort();
  }
  try {
    kick();
    const res = await open(url, Object.assign({}, o, { signal: ac.signal, idle }));
    return await work(res, Object.assign({}, o, { url, kick, idle }));
  } finally {
    clearTimeout(idle.timer);
    if (job) job.abort = null;
  }
}

// Download `url` to `dest`. opts: { maxBytes (required), exactSize, job, onBytes(got,total),
// fetchImpl, idleMs }. Returns { bytes }.
async function getFile(url, dest, opts) {
  const o = opts || {};
  if (!(Number(o.maxBytes) > 0)) throw nErr('EBIG', 'No size limit was given for the download.');
  const part = dest + '.part';
  await D.plainOrMissing(dest, false);
  await D.plainOrMissing(part, false);
  let fh = null;
  try {
    return await withRequest(url, o, async (res, oo) => {
      fh = await fsp.open(part, 'wx');
      const bytes = await drain(res, oo, (buf) => fh.write(buf));
      await fh.close(); fh = null;
      await fsp.rename(part, dest);
      return { bytes };
    });
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    await fsp.rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

// Fetch a small text file into memory. opts: { maxBytes (required), job, fetchImpl, idleMs }.
// Returns { buffer, text } (text decoded with xml-lite's BOM rules).
async function getText(url, opts) {
  const o = opts || {};
  if (!(Number(o.maxBytes) > 0)) throw nErr('EBIG', 'No size limit was given for the download.');
  return withRequest(url, o, async (res, oo) => {
    const parts = [];
    await drain(res, oo, (buf) => { parts.push(buf); });
    const buffer = Buffer.concat(parts);
    return { buffer, text: require('./xml-lite').decodeText(buffer) };
  });
}

module.exports = { UA, MAX_HOPS, getFile, getText, hostOf };
