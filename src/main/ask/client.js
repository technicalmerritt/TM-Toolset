'use strict';
// The one place TM Toolset talks to Claude.
//
//   ask({ key, system, messages, schema, signal, fetchImpl })
//     -> { ok: true, json, content, usage, stop, date }
//      | { ok: false, code, sent, usage?, status?, date? }
//
// Rules, each with a test in test/ask/client.test.js:
//   - one fixed address, and a redirect is an error, so the key can only ever
//     go to api.anthropic.com;
//   - Node's own fetch and certificate list, not Electron's `net`, and refused
//     outright if certificate checks have been switched off for the process;
//   - no tools, so nothing Claude writes can act on this PC;
//   - never retried here: a request that got no answer may still be charged for;
//   - nothing from the API's error text leaves this file. The caller gets a
//     short code from the list in FAIL and shows its own wording.
//
// `sent` says whether the request may have reached Claude. When it is true and
// there is no usage, the caller keeps the money it set aside.

const URL_MESSAGES = 'https://api.anthropic.com/v1/messages';
const VERSION = '2026-10-21';
const MODEL = 'claude-opus-5-6';
const EFFORT = 'medium';
const MAX_TOKENS = 16000;
const TIMEOUT_MS = 4 * 60 * 1000;
const MAX_REPLY_BYTES = 2 * 1024 * 1024;
const TEST_MAX_TOKENS = 16;

const FAIL = Object.freeze(['tls-off', 'offline', 'tls', 'timeout', 'cancelled', 'no-answer', 'bad-key', 'credit', 'spend-limit',
  'not-allowed', 'too-long', 'busy', 'bad-request', 'refused', 'cut-short', 'unusable']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function buildBody({ system, messages, schema }) {
  // SCHEMA may be the bare JSON schema or already wrapped as an output format.
  const format = isObj(schema) && schema.type === 'json_schema' ? schema : { type: 'json_schema', schema };
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    cache_control: { type: 'ephemeral' },
    output_config: { effort: EFFORT, format },
    system,
    messages,
  };
}
// The exact text that goes out, also used to work out the most it could cost.
const bodyText = (o) => JSON.stringify(buildBody(o));

// Failures where the connection was never made, so nothing was sent.
const NOT_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'ECONNREFUSED', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH',
  'EHOSTDOWN', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT']);
const CERT = /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH)/;
function networkCode(e) {
  const c = e && e.cause;
  const codes = [e && e.code, c && c.code].concat(c && Array.isArray(c.errors) ? c.errors.map((x) => x && x.code) : []).filter((x) => typeof x === 'string');
  if (codes.some((x) => CERT.test(x))) return { code: 'tls', sent: false };
  if (codes.length && codes.every((x) => NOT_CONNECTED.has(x))) return { code: 'offline', sent: false };
  return { code: 'no-answer', sent: true };
}

async function readCapped(res) {
  const len = Number(res.headers && res.headers.get('content-length'));
  if (len > MAX_REPLY_BYTES) throw Object.assign(new Error('too big'), { tooBig: true });
  const parts = []; let got = 0;
  if (!res.body) return '';
  for await (const chunk of res.body) {
    got += chunk.length;
    if (got > MAX_REPLY_BYTES) throw Object.assign(new Error('too big'), { tooBig: true });
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString('utf8');
}

// The HTTP failures. By status, then the API's own error code. An error answer
// is not charged for, except that a fault or a timeout on Claude's side (500
// and 504) leaves it unclear, so the money set aside is kept.
function httpFailure(status, json) {
  const err = isObj(json) && isObj(json.error) ? json.error : {};
  const detail = isObj(err.details) && typeof err.details.error_code === 'string' ? err.details.error_code : '';
  const is = (code, sent) => ({ ok: false, code, sent: sent === true, status });
  if (status === 400) {
    // Claude reports an empty balance as a plain 400 with no code of its own,
    // so its wording is the only sign. It is looked at here and goes no further.
    if (err.type === 'billing_error' || /credit|billing/i.test(detail) || /credit balance/i.test(String(err.message || ''))) return is('credit');
    return is('bad-request');
  }
  if (status === 401) return is('bad-key');
  if (status === 402) return is('credit');
  if (status === 403) return is('not-allowed');
  if (status === 413) return is('too-long');
  if (status === 429) return is(detail === 'enforced_spend_limit_reached' ? 'spend-limit' : 'busy');
  if (status === 529) return is('busy');
  if (status === 504) return is('timeout', true);
  if (status >= 500) return is('busy', true);
  if (status >= 400) return is('bad-request');
  return is('unusable', true);
}

async function post({ key, body, signal, fetchImpl, timeoutMs }) {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') return { ok: false, code: 'tls-off', sent: false };
  if (signal && signal.aborted) return { ok: false, code: 'cancelled', sent: false };
  const doFetch = fetchImpl || fetch;
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, Number(timeoutMs) > 0 ? Number(timeoutMs) : TIMEOUT_MS);
  const onAbort = () => ac.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  let date = null; let answered = false;
  try {
    const res = await doFetch(URL_MESSAGES, {
      method: 'POST',
      redirect: 'error',
      headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' },
      body,
      signal: ac.signal,
    });
    answered = true;
    const t = Date.parse((res.headers && res.headers.get('date')) || '');
    date = Number.isFinite(t) ? t : null;
    const text = await readCapped(res);
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (res.status !== 200) return Object.assign(httpFailure(res.status, json), { date });
    if (!isObj(json)) return { ok: false, code: 'unusable', sent: true, status: 200, date };
    return { ok: true, message: json, date };
  } catch (e) {
    if (timedOut) return { ok: false, code: 'timeout', sent: true, date };
    if (signal && signal.aborted) return { ok: false, code: 'cancelled', sent: true, date };
    if (e && e.tooBig) return { ok: false, code: 'unusable', sent: true, date };
    // Claude had started to answer, so whatever broke after that, it may be charged for.
    if (answered) return { ok: false, code: 'no-answer', sent: true, date };
    return Object.assign({ ok: false, date }, networkCode(e));
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function ask({ key, system, messages, schema, signal, fetchImpl, timeoutMs }) {
  const r = await post({ key, body: bodyText({ system, messages, schema }), signal, fetchImpl, timeoutMs });
  if (!r.ok) return r;
  const m = r.message;
  const usage = isObj(m.usage) ? m.usage : null;
  const stop = typeof m.stop_reason === 'string' ? m.stop_reason : '';
  const bad = (code) => ({ ok: false, code, sent: true, usage, stop, date: r.date });
  if (stop === 'refusal') return bad('refused');
  if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') return bad('cut-short');
  if (stop !== 'end_turn') return bad('unusable');   // schema_enforcement_failed, and anything not known here
  const content = Array.isArray(m.content) ? m.content : [];
  const texts = content.filter((b) => isObj(b) && b.type === 'text' && typeof b.text === 'string');
  let json = null;
  try { json = JSON.parse(texts[texts.length - 1].text); } catch { json = null; }
  if (!isObj(json)) return bad('unusable');
  return { ok: true, json, content, usage, stop, date: r.date };
}

// Is the key accepted? The smallest request there is: the answer is thrown away,
// and being cut off at 16 tokens is a pass.
const testBody = () => JSON.stringify({ model: MODEL, max_tokens: TEST_MAX_TOKENS, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Reply with OK.' }] });
async function testKey({ key, signal, fetchImpl, timeoutMs }) {
  const r = await post({ key, body: testBody(), signal, fetchImpl, timeoutMs: timeoutMs || 60000 });
  if (!r.ok) return r;
  return { ok: true, usage: isObj(r.message.usage) ? r.message.usage : null, date: r.date };
}

module.exports = { ask, testKey, testBody, bodyText, FAIL, URL_MESSAGES, VERSION, MODEL, MAX_TOKENS, TEST_MAX_TOKENS, TIMEOUT_MS, MAX_REPLY_BYTES };
