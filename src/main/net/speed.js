'use strict';

// Internet speed test using Cloudflare's public speed backend
// (speed.cloudflare.com). Runs in the main process (Node fetch) so the
// renderer's CSP doesn't block it. Reports latency + download + upload.
//
// How it measures:
//  - Every request has a time limit, so a stalled line fails in seconds rather
//    than holding the Network tab busy for minutes.
//  - Download keeps data flowing for a fixed window, starts the clock when the
//    first data arrives (so connection set-up is not counted) and works the
//    speed out from what arrived in that window. One small fixed payload
//    finishes too quickly to measure a fast line.
//  - Upload steps up through larger payloads while each one finishes quickly,
//    so a slow line is not asked to push tens of megabytes and a fast line is
//    not measured on a transfer that is over in a fraction of a second.
//  - One failed phase does not throw the other results away.
const BASE = 'https://speed.cloudflare.com';

const DEFAULTS = {
  requestTimeoutMs: 30000,              // any single request
  latencyTimeoutMs: 5000,               // one latency probe
  latencySamples: 8,
  downloadSizes: [50000000, 26214400],  // per request; the second is the fallback if the first is refused
  downloadWindowMs: 8000,               // stop measuring after this long
  downloadMaxRequests: 4,               // never hammer the server, however fast the line (200 MB at most)
  uploadSteps: [1, 10, 50].map((mb) => mb * 1024 * 1024),
  uploadQuickMs: 2000,                  // a step that finishes faster than this is repeated with the next size
};

const timeoutSignal = (ms) => AbortSignal.timeout(ms);

// Plain-English reason for a failed request.
function describeError(err, what) {
  const name = (err && err.name) || '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return 'The ' + what + ' test stopped responding and was given up on. Check the internet connection and try again.';
  }
  const msg = (err && err.message) || String(err);
  if (/^HTTP \d+/.test(msg)) return 'The speed test server refused the ' + what + ' test (' + msg + '). Try again in a few minutes.';
  return 'The ' + what + ' test could not reach the speed test server. Check the internet connection and try again.';
}

async function measureLatency(cfg) {
  const samples = cfg.latencySamples;
  const lat = [];
  let failed = 0;
  for (let i = 0; i < samples; i++) {
    const t = Date.now();
    try {
      const res = await fetch(BASE + '/__down?bytes=0', { cache: 'no-store', signal: timeoutSignal(cfg.latencyTimeoutMs) });
      try { await res.arrayBuffer(); } catch { /* empty body */ }
      lat.push(Date.now() - t);
    } catch {
      failed++;
      // Nothing has answered at all: don't sit through every remaining probe.
      if (!lat.length && failed >= 3) break;
    }
  }
  if (!lat.length) return { min: null, avg: null };
  lat.sort((a, b) => a - b);
  return { min: lat[0], avg: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) };
}

// Download: Mbps from the bytes that arrive during a measuring window.
// The server refuses a single very large payload (HTTP 403 at 100 MB and over,
// checked December 2026), so the window is filled with back-to-back requests of
// a size it accepts. Each request is timed from its own first chunk, and only
// the time data was flowing is counted, so the gaps between requests and the
// connection set-up do not drag the figure down.
async function measureDownload(emit, cfg) {
  let counted = 0;      // bytes received after each request's first chunk
  let activeMs = 0;     // time spent receiving those bytes
  let total = 0;        // every byte received
  let wholeMs = 0;      // whole-request time (fallback for an instant transfer)
  let windowStart = 0;  // when the very first chunk arrived
  let sizeIdx = 0;
  let lastError = null;
  for (let n = 0; n < cfg.downloadMaxRequests; n++) {
    if (windowStart && Date.now() - windowStart >= cfg.downloadWindowMs) break;
    const reqStart = Date.now();
    let reader = null;
    let t0 = 0;
    let last = 0;
    let got = 0;
    try {
      const res = await fetch(BASE + '/__down?bytes=' + cfg.downloadSizes[sizeIdx], { cache: 'no-store', signal: timeoutSignal(cfg.requestTimeoutMs) });
      if (!res.ok || !res.body) {
        try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
        // Refused at this size before anything was measured: try the smaller one.
        if (!total && sizeIdx < cfg.downloadSizes.length - 1) { sizeIdx++; continue; }
        throw new Error('HTTP ' + res.status);
      }
      reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const now = Date.now();
        total += value.length;
        if (!windowStart) windowStart = now;
        if (!t0) { t0 = now; last = now; continue; }
        got += value.length;
        last = now;
        const el = (activeMs + (now - t0)) / 1000;
        if (el > 0) emit('Download ' + ((counted + got) * 8 / el / 1e6).toFixed(0) + ' Mbps (' + (total / 1048576).toFixed(0) + ' MB)');
        if (now - windowStart >= cfg.downloadWindowMs) break;
      }
    } catch (err) {
      lastError = err;
    } finally {
      if (reader) { try { await reader.cancel(); } catch { /* already closed */ } }
    }
    counted += got;
    if (t0) activeMs += last - t0;
    wholeMs += Date.now() - reqStart;
    if (lastError) break;
  }
  // Enough data flowed to give an honest figure, even if a later request failed.
  // A later request the server refused outright (for example HTTP 429 for asking
  // too often) says nothing against the data already measured, so half a second
  // of it is enough; after a stall or a dropped line, ask for two seconds.
  const refused = !!lastError && /^HTTP \d+/.test(lastError.message || '');
  const enoughMs = !lastError ? 50 : refused ? 500 : 2000;
  if (counted > 0 && activeMs >= enoughMs) return +(counted * 8 / (activeMs / 1000) / 1e6).toFixed(1);
  if (lastError) throw lastError;
  if (!total) throw new Error('no data');
  // Everything arrived in one piece (an instant transfer): use the whole request time.
  return +(total * 8 / (Math.max(1, wholeMs) / 1000) / 1e6).toFixed(1);
}

async function uploadOnce(bytes, cfg) {
  const buf = Buffer.alloc(bytes, 0x78);
  const t = Date.now();
  const res = await fetch(BASE + '/__up', {
    method: 'POST', body: buf, headers: { 'Content-Type': 'application/octet-stream' },
    signal: timeoutSignal(cfg.requestTimeoutMs),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  await res.arrayBuffer().catch(() => {});
  const ms = Math.max(1, Date.now() - t);
  return { ms, mbps: +(bytes * 8 / (ms / 1000) / 1e6).toFixed(1) };
}

async function measureUpload(onProgress, cfg) {
  let best = null;
  for (let i = 0; i < cfg.uploadSteps.length; i++) {
    let r;
    try { r = await uploadOnce(cfg.uploadSteps[i], cfg); }
    catch (err) { if (best == null) throw err; break; } // keep the figure from the smaller step
    best = r.mbps;
    onProgress('Upload ' + r.mbps.toFixed(0) + ' Mbps (' + Math.round(cfg.uploadSteps[i] / 1048576) + ' MB)');
    if (r.ms >= cfg.uploadQuickMs) break;
  }
  return best;
}

// `overrides` exists for the tests (shorter windows and time limits); the app
// always runs with DEFAULTS.
async function speedTest(onProgress, overrides) {
  const cfg = Object.assign({}, DEFAULTS, overrides || {});
  onProgress = typeof onProgress === 'function' ? onProgress : () => {};
  const emit = throttle(onProgress, 400);
  const out = { ok: false };

  onProgress('Measuring latency…');
  const lat = await measureLatency(cfg);
  out.latencyMs = lat.min;
  out.latencyAvgMs = lat.avg;
  if (lat.min != null) onProgress('Latency ' + lat.min + ' ms (avg ' + lat.avg + ' ms)');

  onProgress('Testing download…');
  try { out.downloadMbps = await measureDownload(emit, cfg); }
  catch (err) { out.downloadMbps = null; out.downloadError = describeError(err, 'download'); onProgress(out.downloadError); }

  onProgress('Testing upload…');
  try { out.uploadMbps = await measureUpload(onProgress, cfg); }
  catch (err) { out.uploadMbps = null; out.uploadError = describeError(err, 'upload'); onProgress(out.uploadError); }

  if (out.downloadMbps == null && out.uploadMbps == null) {
    // Nothing could be measured: report it as a failure, in words.
    throw new Error(lat.min == null
      ? 'The speed test server could not be reached. Check the internet connection and try again.'
      : (out.downloadError || out.uploadError));
  }
  out.ok = true;
  return out;
}

function throttle(fn, ms) {
  let last = 0;
  return (msg) => { const now = Date.now(); if (now - last >= ms) { last = now; fn(msg); } };
}

module.exports = { speedTest, describeError, DEFAULTS };
