'use strict';
// Low-spec PC: runs lowspec.ps1 in one of its modes and hands back its JSON.
//
//   const ps = createPs({ runScript, platform })
//   await ps.run('facts' | 'fair' | 'list' | 'apply' | 'check' | 'putback' | 'attach',
//                { plan, recordId, onStep, timeoutMs })   -> the script's object, or null
//   ps.active()   how many of these are running now (so an idle reading does
//                 not count its own check as "TM Toolset is busy")
//
// Nothing here is logged. A failure gives null: every caller treats that as
// "not known" and says so in plain words.

const path = require('node:path');

const MODES = ['facts', 'fair', 'list', 'apply', 'check', 'putback', 'attach'];
const RECORD_ID = /^ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/;
// Apply may have to make a System Restore point first, which on a slow hard disk
// can take many minutes: it gets 20. Stopping it half way is worse than waiting.
const TIMEOUT = { facts: 60000, fair: 45000, list: 90000, apply: 20 * 60 * 1000, check: 90000, putback: 180000, attach: 45000 };

function scriptFile() { return path.join(__dirname, 'lowspec.ps1'); }

function createPs(deps) {
  const d = deps || {};
  const platform = d.platform || process.platform;
  let active = 0;
  async function run(mode, opts) {
    const o = opts || {};
    if (!MODES.includes(mode)) return null;
    if (platform !== 'win32' && !d.runScript) return null;
    const args = ['-Mode', mode];
    if (o.plan !== undefined) args.push('-PlanB64', Buffer.from(JSON.stringify(o.plan), 'utf8').toString('base64'));
    if (o.recordId !== undefined) {
      if (typeof o.recordId !== 'string' || !RECORD_ID.test(o.recordId)) return null;
      args.push('-RecordId', o.recordId);
    }
    const runScript = d.runScript || require('../ps-runner').runPowerShellScript;
    active++;
    try {
      const res = await runScript({
        scriptPath: scriptFile(),
        scriptArgs: args,
        timeoutMs: o.timeoutMs || TIMEOUT[mode],
        onProgress: (line) => {
          if (typeof o.onStep !== 'function') return;
          let step = null;
          try { step = JSON.parse(line); } catch { step = null; }
          if (step && typeof step === 'object' && typeof step.c === 'string') { try { o.onStep(step); } catch { /* the page's line only */ } }
        },
      });
      return res && typeof res === 'object' && !Array.isArray(res) ? res : null;
    } catch {
      return null;
    } finally {
      active = Math.max(0, active - 1);
    }
  }
  return { run, active: () => active };
}

module.exports = { createPs, scriptFile, RECORD_ID, MODES, TIMEOUT };
