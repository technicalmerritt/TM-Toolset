'use strict';

const fs = require('node:fs');
const path = require('node:path');
const rules = require('./rules');
const bootRules = require('../bootrepair/rules');
const { runPowerShellScript, killTree } = require('../ps-runner');

let active = null; // current child process
let cancelledFlag = false;
// The last finished scan, kept here so the export and the Syncro note are built
// from main's own copy and never from an object the page sends back.
let lastResult = null;

class ScanError extends Error {
  constructor(message, detail) {
    super(message);
    this.detail = detail || '';
  }
}

// The collector may take this long in all. It gives itself 150 seconds, then
// stops starting new reads and writes what it has; a read already running may
// take up to 30 seconds more. This limit sits above both.
const SCAN_TIMEOUT_MS = 210000;

// TM Rescue is Windows PE started from the USB stick. A scan there would read
// the rescue system and report it as the customer's PC, so it is refused here,
// in main, before any PowerShell starts. Every route to a scan (the Run scan
// button, a guided job's Finish step, quick find, the second scan of a
// compare) comes through runScan, so one check covers them all.
const WINPE_ERROR = 'The Issue Scanner cannot run from TM Rescue.';
const WINPE_DETAIL = 'It checks the Windows that TM Toolset is running in, and here that is the rescue system, '
  + 'not the customer\'s Windows. Nothing was scanned. Start this PC in its own Windows and run the scan there. '
  + 'If it will not start, fit its drive to a bench PC and use Boot repair, Check this Windows.';

// null when a scan may run; the refusal to hand back when this is TM Rescue.
// deps ({ platform, env, exists }) is for tests; the defaults are this process.
function winpeRefusal(deps) {
  const d = deps || {};
  const platform = d.platform || process.platform;
  const env = d.env || process.env;
  const exists = d.exists || fs.existsSync;
  let inRescue = false;
  try { inRescue = !!bootRules.isWinPE(platform, env, exists); } catch { inRescue = false; }
  if (!inRescue) return null;
  return { ok: false, cancelled: false, code: 'winpe', error: WINPE_ERROR, detail: WINPE_DETAIL };
}

async function runScan(onProgress) {
  // Refused before anything else: the last result is left exactly as it was.
  const refused = winpeRefusal();
  if (refused) {
    const e = new ScanError(refused.error, refused.detail);
    e.code = refused.code;
    throw e;
  }
  cancelledFlag = false;
  lastResult = null;
  let data;
  try {
    data = await runPowerShellScript({
      scriptPath: path.join(__dirname, 'collect.ps1'),
      onProgress,
      onChild: (c) => { active = c; },
      timeoutMs: SCAN_TIMEOUT_MS,
    });
  } catch (err) {
    if (cancelledFlag) {
      cancelledFlag = false;
      const e = new ScanError('Scan cancelled.');
      e.cancelled = true;
      throw e;
    }
    throw new ScanError('The scanner could not collect system data.', (err && err.message) || String(err));
  } finally {
    active = null;
  }

  if (data && data.__error__) throw new ScanError('The scanner reported an internal error.', String(data.__error__));
  if (onProgress) onProgress('Analysing results…');
  const evaluated = rules.evaluate(data);
  lastResult = { data, ...evaluated, generatedAt: data.generatedAt || new Date().toISOString() };
  return lastResult;
}

function getLastResult() {
  return lastResult;
}

function cancel() {
  if (active) {
    cancelledFlag = true;
    killTree(active);   // PowerShell and anything it started
    return true;
  }
  return false;
}

// ---- Standalone HTML report (self-contained, printable) ----

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SEV_LABEL = { critical: 'Critical', warning: 'Warning', info: 'Info', ok: 'OK' };
const SEV_COLOR = { critical: '#ff5c6c', warning: '#f3b23c', info: '#4c8dff', ok: '#3ec07a' };

const DEFAULT_BRAND = 'Technical Merritt Computer Services';

// `brand` is the shop name from Branding settings, when one is set.
function buildHtmlReport(result, brand) {
  const r = result || {};
  const shop = String(brand || '').trim().slice(0, 80) || DEFAULT_BRAND;
  const sys = (r.data && r.data.system) || {};
  const counts = r.counts || {};
  const when = new Date(r.generatedAt || Date.now());

  const findingsHtml = (Array.isArray(r.findings) ? r.findings : [])
    .map((f) => {
      f = f || {};
      // Only the four known levels are ever written; anything else reads as "Info".
      const known = Object.prototype.hasOwnProperty.call(SEV_LABEL, f.severity);
      const color = known ? SEV_COLOR[f.severity] : '#888';
      const sevLabel = known ? SEV_LABEL[f.severity] : 'Info';
      const detail = f.detail ? `<pre class="detail">${esc(f.detail)}</pre>` : '';
      const rec = f.recommendation ? `<p class="rec"><strong>Recommended:</strong> ${esc(f.recommendation)}</p>` : '';
      return `<div class="finding" style="border-left-color:${color}">
        <div class="fhead"><span class="sev" style="background:${color}">${esc(sevLabel)}</span>
        <span class="cat">${esc(f.category)}</span><span class="ftitle">${esc(f.title)}</span></div>
        <p class="summary">${esc(f.summary)}</p>${rec}${detail}</div>`;
    })
    .join('\n');

  const scoreColor = r.score >= 80 ? SEV_COLOR.ok : r.score >= 50 ? SEV_COLOR.warning : SEV_COLOR.critical;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>TM Toolset — PC Health Report</title>
<style>
  :root{color-scheme:light}
  body{font:14px/1.55 system-ui,Segoe UI,Roboto,sans-serif;margin:0;background:#f4f5f7;color:#1b1e26}
  .wrap{max-width:900px;margin:0 auto;padding:28px}
  header{display:flex;align-items:center;gap:18px;margin-bottom:8px}
  .score{width:84px;height:84px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:26px;font-weight:700;background:${scoreColor};flex:0 0 auto}
  h1{font-size:20px;margin:0}
  .muted{color:#6b7280}
  .counts{margin:14px 0 24px;display:flex;gap:8px;flex-wrap:wrap}
  .count{padding:4px 12px;border-radius:999px;color:#fff;font-size:12px;font-weight:600}
  .sysbox{background:#fff;border:1px solid #e3e6ea;border-radius:10px;padding:14px 18px;margin-bottom:24px;font-size:13px}
  .sysbox div{display:inline-block;margin-right:22px;color:#374151}
  .finding{background:#fff;border:1px solid #e3e6ea;border-left-width:5px;border-radius:8px;padding:14px 16px;margin-bottom:12px}
  .fhead{display:flex;align-items:center;gap:10px;margin-bottom:6px}
  .sev{color:#fff;font-size:11px;font-weight:700;padding:2px 8px;border-radius:5px}
  .cat{font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em}
  .ftitle{font-weight:600}
  .summary{margin:4px 0}
  .rec{margin:6px 0;color:#1f6f43}
  .detail{background:#f0f1f4;border-radius:6px;padding:8px 10px;font:12px ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-x:auto;color:#374151}
  footer{color:#9aa2b1;font-size:12px;margin-top:24px;text-align:center}
  @media print{body{background:#fff}.finding,.sysbox{break-inside:avoid}}
</style></head>
<body><div class="wrap">
  <header>
    <div class="score">${esc(r.score)}</div>
    <div><h1>PC Health Report</h1><div class="muted">${esc(r.summary || '')}</div></div>
  </header>
  <div class="counts">
    <span class="count" style="background:${SEV_COLOR.critical}">${esc(counts.critical || 0)} Critical</span>
    <span class="count" style="background:${SEV_COLOR.warning}">${esc(counts.warning || 0)} Warning</span>
    <span class="count" style="background:${SEV_COLOR.info}">${esc(counts.info || 0)} Info</span>
    <span class="count" style="background:${SEV_COLOR.ok}">${esc(counts.ok || 0)} OK</span>
  </div>
  <div class="sysbox">
    <div><strong>Model:</strong> ${esc(sys.manufacturer || '')} ${esc(sys.model || '')}</div>
    <div><strong>OS:</strong> ${esc(sys.caption || '')} ${esc(sys.displayVersion || '')} (build ${esc(sys.buildNumber || '?')})</div>
    <div><strong>Serial:</strong> ${esc(sys.serial || 'n/a')}</div>
    <div><strong>CPU:</strong> ${esc(sys.cpu || '')}</div>
    <div><strong>RAM:</strong> ${esc(sys.ramGB || '?')} GB</div>
  </div>
  ${findingsHtml || '<p class="muted">No findings.</p>'}
  <footer>TM Toolset · ${esc(shop)} — PC Health Report · ${esc(when.toLocaleString('en-GB'))}</footer>
</div></body></html>`;
}

module.exports = {
  runScan, cancel, buildHtmlReport, getLastResult,
  winpeRefusal, WINPE_ERROR, WINPE_DETAIL, SCAN_TIMEOUT_MS,
};
