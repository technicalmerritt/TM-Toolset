'use strict';

// A development aid, not a test: which lines of collect-settings.ps1 do the
// stubbed runs in test/scam/collect-settings.test.js actually execute?
//
//   node test/scam/ps-settings/coverage.js      (needs pwsh: TM_TEST_PWSH or PATH)
//
// It runs the collector tests with a breakpoint on every line of the script
// (so it is slow), then prints the statement lines that never ran. Those
// lines have only ever been PARSED. Remember what "ran" means here: ran under
// PowerShell 7 against fakes, not on Windows.
//
// (Not named *.test.js, so test/scam/index.js does not load it.)

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const pwsh = process.env.TM_TEST_PWSH || 'pwsh';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-cov-settings-'));

const t = spawnSync(process.execPath, ['--test', path.join(ROOT, 'test', 'scam', 'collect-settings.test.js')],
  { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { TM_TEST_PS_COVERAGE: dir }), maxBuffer: 256 * 1024 * 1024 });
const tally = (t.stdout.match(/^# (tests|pass|fail|skipped) \d+$/gm) || []).join(', ').replace(/# /g, '');
console.log('collector tests under coverage: ' + (tally || 'no summary (exit ' + t.status + ')'));
console.log('(the time-limit test can fail here: the breakpoints make every line slow)');

// The lines on which a statement starts: only those can be "run".
const lister = 'param($p) $a = [System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$null, [ref]$null); ' +
  '$a.FindAll({ param($n) ($n -is [System.Management.Automation.Language.PipelineBaseAst]) -or ($n -is [System.Management.Automation.Language.LoopStatementAst]) -or ' +
  '($n -is [System.Management.Automation.Language.IfStatementAst]) -or ($n -is [System.Management.Automation.Language.ReturnStatementAst]) -or ' +
  '($n -is [System.Management.Automation.Language.ThrowStatementAst]) -or ($n -is [System.Management.Automation.Language.ExitStatementAst]) -or ' +
  '($n -is [System.Management.Automation.Language.BreakStatementAst]) -or ($n -is [System.Management.Automation.Language.ContinueStatementAst]) }, $true) | ' +
  'ForEach-Object { $_.Extent.StartLineNumber } | Sort-Object -Unique';

const script = path.join(ROOT, 'src', 'main', 'scam', 'collect-settings.ps1');
const text = fs.readFileSync(script, 'utf8').split('\n');
const hit = new Set();
const file = path.join(dir, 'settings.lines');
let runs = 0;
if (fs.existsSync(file)) {
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (l.trim() === '') continue;
    runs++;
    for (const n of l.split(',')) if (n) hit.add(Number(n));
  }
}
const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', '& {' + lister + '} ' + JSON.stringify(script).replace(/\\\\/g, '\\')], { encoding: 'utf8' });
const stmt = String(r.stdout).split(/\r?\n/).map((x) => Number(x.trim())).filter((x) => x > 0);
const missed = stmt.filter((n) => !hit.has(n));
// Group the missed lines into runs of neighbours (blank and comment lines do not break a run).
const ranges = [];
for (const n of missed) {
  const last = ranges[ranges.length - 1];
  let joined = false;
  if (last) {
    joined = true;
    for (let k = last[1] + 1; k < n; k++) if (stmt.includes(k) && hit.has(k)) { joined = false; break; }
  }
  if (joined) last[1] = n; else ranges.push([n, n]);
}
console.log('\ncollect-settings.ps1: ' + text.length + ' lines, ' + stmt.length + ' statement lines, ' +
  (stmt.length - missed.length) + ' ran in ' + runs + ' stubbed runs, ' + missed.length + ' never ran (parsed only):');
for (const [a, b] of ranges) console.log('  ' + (a === b ? String(a) : a + '-' + b).padEnd(11) + text[a - 1].trim().slice(0, 110));
fs.rmSync(dir, { recursive: true, force: true });
