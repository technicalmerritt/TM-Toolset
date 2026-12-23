'use strict';
// The one place that talks to Claude (src/main/ask/client.js). A fake fetch,
// and one real local server for the redirect rule. Nothing goes online.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const C = require('../../src/main/ask/client.js');
const { KEY, REPLY, USAGE, message, answer, netError } = require('./helpers.js');

const SCHEMA = { type: 'object', properties: {}, additionalProperties: false };
const go = (fetchImpl, more) => C.ask(Object.assign({ key: KEY, system: 'S', messages: [{ role: 'user', content: 'Q' }], schema: SCHEMA, fetchImpl }, more));
const err = (status, error) => async () => answer({ type: 'error', error }, status);

test('the request: fixed address, headers, model and shape, and nothing else (invariants 5 and 8)', async () => {
  let seen;
  const r = await go(async (url, init) => { seen = { url, init }; return answer(message()); });
  assert.equal(r.ok, true);
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.redirect, 'error');
  assert.deepEqual(seen.init.headers, { 'x-api-key': KEY, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' });
  const b = JSON.parse(seen.init.body);
  assert.deepEqual(b, {
    model: 'claude-opus-5-6', max_tokens: 16000, cache_control: { type: 'ephemeral' },
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } }, system: 'S', messages: [{ role: 'user', content: 'Q' }],
  });
  assert.ok(!seen.init.body.includes(KEY));
  assert.deepEqual(Object.keys(JSON.parse(C.testBody())).sort(), ['max_tokens', 'messages', 'model', 'output_config']);
});

test('a real redirect fails and the second address is never asked (invariant 5)', async (t) => {
  let second = 0;
  const b = http.createServer((q, s) => { second += 1; s.end('{}'); });
  await new Promise((r) => b.listen(0, '127.0.0.1', r));
  const a = http.createServer((q, s) => { s.writeHead(307, { location: 'http://127.0.0.1:' + b.address().port + '/' }); s.end(); });
  await new Promise((r) => a.listen(0, '127.0.0.1', r));
  t.after(() => { a.close(); b.close(); });
  const r = await go((url, init) => fetch('http://127.0.0.1:' + a.address().port + '/', init));
  assert.equal(r.ok, false);
  assert.equal(second, 0);
});

test('the answer is the last text block, and the content comes back unchanged', async () => {
  const m = message(); m.content.splice(1, 0, { type: 'text', text: 'not json' });
  const r = await go(async () => answer(m));
  assert.deepEqual(r.json, REPLY);
  assert.deepEqual(r.content, m.content);
  assert.deepEqual(r.usage, USAGE);
});

test('only end_turn is read; every other ending has its own code and keeps its usage', async () => {
  for (const [stop, code] of [['refusal', 'refused'], ['max_tokens', 'cut-short'], ['schema_enforcement_failed', 'unusable'], ['tool_use', 'unusable'], [null, 'unusable']]) {
    const r = await go(async () => answer(message({ stop_reason: stop })));
    assert.deepEqual([r.ok, r.code, r.sent], [false, code, true], String(stop));
    assert.deepEqual(r.usage, USAGE);
    assert.equal(r.json, undefined);
  }
  for (const content of [[], [{ type: 'text', text: '{"cause":' }], [{ type: 'text', text: '[]' }], 'x']) assert.equal((await go(async () => answer(message({ content })))).code, 'unusable');
});

test('each HTTP failure has a short code, and none carries the API\'s words', async () => {
  const M = 'SECRET API WORDS ' + KEY;
  for (const [status, error, code, sent] of [
    [400, { type: 'invalid_request_error', message: 'Your credit balance is too low. ' + M }, 'credit', false],
    [400, { type: 'invalid_request_error', message: M }, 'bad-request', false],
    [401, { type: 'authentication_error', message: M }, 'bad-key', false], [402, { type: 'billing_error', message: M }, 'credit', false],
    [403, { type: 'permission_error', message: M }, 'not-allowed', false], [413, { type: 'request_too_large', message: M }, 'too-long', false],
    [429, { type: 'rate_limit_error', message: M }, 'busy', false],
    [429, { type: 'rate_limit_error', message: M, details: { error_code: 'enforced_spend_limit_reached' } }, 'spend-limit', false],
    [500, { type: 'api_error', message: M }, 'busy', true], [504, { type: 'timeout_error', message: M }, 'timeout', true], [529, { type: 'overloaded_error', message: M }, 'busy', false],
  ]) {
    const r = await go(err(status, error));
    assert.deepEqual([r.ok, r.code, r.sent], [false, code, sent], status + ' ' + code);
    assert.ok(C.FAIL.includes(r.code));
    assert.ok(!JSON.stringify(r).includes('SECRET'));
  }
  assert.equal((await go(async () => answer('<html>', 502))).code, 'busy');
});

test('offline is told apart from a lost answer', async () => {
  for (const c of ['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']) { const r = await go(async () => { throw netError(c); }); assert.deepEqual([r.code, r.sent], ['offline', false], c); }
  for (const c of ['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT']) { const r = await go(async () => { throw netError(c); }); assert.deepEqual([r.code, r.sent], ['no-answer', true], c); }
  assert.deepEqual([(await go(async () => { throw netError('CERT_HAS_EXPIRED'); })).code], ['tls']);
});

test('timeout, cancel, size limit, no retry, and certificate checks switched off', async () => {
  let n = 0;
  const hang = (url, init) => { n += 1; return new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason))); };
  assert.deepEqual([(await go(hang, { timeoutMs: 20 })).code, n], ['timeout', 1]);
  const ac = new AbortController(); setTimeout(() => ac.abort(), 10);
  assert.deepEqual([(await go(hang, { signal: ac.signal })).code, n], ['cancelled', 2]);
  assert.equal((await go(hang, { signal: ac.signal })).sent, false);
  assert.equal(n, 2);
  assert.equal((await go(async () => answer('x'.repeat(C.MAX_REPLY_BYTES + 1)))).code, 'unusable');
  assert.equal(C.TIMEOUT_MS, 240000);
  const was = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try { assert.equal((await go(async () => { n += 1; return answer(message()); })).code, 'tls-off'); } finally { if (was === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = was; }
  assert.equal(n, 2);
});

test('once Claude has started to answer, a broken connection never counts as "not sent"', async () => {
  for (const c of ['ENETDOWN', 'EHOSTUNREACH', 'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC', 'ECONNRESET']) {
    const broken = async () => ({ status: 200, headers: new Headers({ date: 'Wed, 23 Dec 2026 10:00:00 GMT' }), body: (async function* () { yield Buffer.from('{'); throw netError(c); })() });
    const r = await go(broken);
    assert.deepEqual([r.ok, r.code, r.sent, r.date], [false, 'no-answer', true, Date.UTC(2026, 11, 23, 10)], c);
    assert.deepEqual([(await C.testKey({ key: KEY, fetchImpl: broken })).code], ['no-answer'], c);
  }
});
