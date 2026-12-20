'use strict';

// Scam recovery: SECOND adversarial review, of collect-settings.ps1 and
// collect-accounts.ps1. Written by the review, not by the builders. Loaded by
// test/scam/ps-adversarial-2.test.js.
//
// How a case runs. The builders' own harnesses (../ps-settings/harness.ps1,
// ../ps-accounts/harness.ps1) build the fake Windows from their stubs,
// fixtures and faults, unchanged. They are handed ./run-with-setup.ps1 as the
// script to run; it dot-sources ONE file from ./setups that bends the fake PC
// into the shape a finding describes, then runs the real collector. Some
// cases then feed the collector's output to the real judge
// (src/main/scam/judge-settings.js) to show what the report would say.
//
// Each ADV case states what the contract asks for (CR-01: a check that could
// not look properly must never read as "nothing found" or as clear; the
// collectors only read, and never make a cloud file download). At the time of
// this review every ADV case FAILED against the collectors as built, so each
// is parked in OPEN: it is registered as a `todo` (node:test runs it and
// reports it, but a failure does not fail the run) unless TM_ADV_STRICT=1 is
// set. When a defect is fixed, take its id out of OPEN and the case becomes an
// ordinary test that guards the fix.
//
// The CONTROL cases are ordinary tests. They show that each setup does what
// it says on the collector as it handles the ordinary case, so an ADV failure
// is the collector's doing and not the harness's.
//
// WHAT A RESULT HERE DOES NOT SHOW. PowerShell 7 on Linux against a fake
// Windows. Nothing here has run on Windows or on Windows PowerShell 5.1.
//
// Everything in the setups is synthetic (Sam Carter, DESKTOP-7Q2K).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const S = require(path.join(ROOT, 'src', 'main', 'scam', 'schema.js'));
const JS = require(path.join(ROOT, 'src', 'main', 'scam', 'judge-settings.js'));
const WRAPPER = path.join(__dirname, 'run-with-setup.ps1');
const FAMILIES = {
  settings: { script: path.join(ROOT, 'src', 'main', 'scam', 'collect-settings.ps1'), harness: path.join(ROOT, 'test', 'scam', 'ps-settings', 'harness.ps1'), fixture: 'clean-pc', sinceUtc: '2026-12-10T00:00:00Z' },
  accounts: { script: path.join(ROOT, 'src', 'main', 'scam', 'collect-accounts.ps1'), harness: path.join(ROOT, 'test', 'scam', 'ps-accounts', 'harness.ps1'), fixture: 'scam-pc', sinceUtc: '2026-12-09T14:00:00Z' },
};
const SCAN = '2026-12-20T10:30:00Z';

// Synthetic: not a real account, PC or customer.
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const UNPACKED = 'abcdefghijklmnopabcdefghijklmnop'; // "QB Help", loaded unpacked from C:\qb-help\ext (scam-pc fixture)
const NIC = 'PCI\\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03\\3&11583659&0&E8'; // setups/device-removed.ps1

// Defects known and not yet fixed: id -> one line saying what is wrong.
const OPEN = {
  'ADV2-01': 'accounts.extensions: an unreadable or over-8-MB Secure Preferences hides unpacked extensions and the check still reads ok, so the judge says browser extensions are unchanged',
  'ADV2-02': 'settings.services: past 3000 newer 7040 events the start-type change is not read, the check is not marked cut short, and the judge says Windows has no record of when the service was switched off',
  'ADV2-03': 'settings.devices: only the newest 2000 Kernel-PnP 420 events are read, with no note and no truncated flag, so a removal during the scam is silently dropped',
  'ADV2-04': 'accounts.extensions: Read-SmallJson reads a cloud placeholder manifest (no Test-CloudOnly), which makes OneDrive download it',
};
const STRICT = process.env.TM_ADV_STRICT === '1';

function findPwsh() {
  const tries = [];
  if (process.env.TM_TEST_PWSH) tries.push(process.env.TM_TEST_PWSH);
  tries.push('pwsh');
  for (const exe of tries) {
    try {
      const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 60000 });
      if (r.status === 0 && Number(String(r.stdout).trim()) >= 7) return exe;
    } catch (_) { /* not there */ }
  }
  return null;
}
const PWSH = findPwsh();
const NO_PWSH = 'PowerShell 7 (pwsh) was not found: set TM_TEST_PWSH to its path to run the second adversarial collector cases';

const cache = new Map();
// o: { setup, faults }
function run(family, o = {}) {
  const key = JSON.stringify([family, o]);
  if (cache.has(key)) return cache.get(key);
  const f = FAMILIES[family];
  const env = Object.assign({}, process.env, { TM_STUB_FAULTS: o.faults || '', TZ: 'UTC', TM_ADV2_COLLECTOR: f.script, TM_ADV2_SETUP: o.setup || '' });
  delete env.TM_SCAM_INPUT;
  delete env.TM_STUB_COVERAGE;
  delete env.TM_STUB_CLM;
  delete env.TM_STUB_CALLS;
  Object.assign(env, S.collectorEnv({ sinceUtc: f.sinceUtc, profileSid: SID, profilePath: PROFILE, toolName: '', mode: 'scan' }));
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', f.harness, '-Script', WRAPPER, '-Fixture', f.fixture],
    { env, encoding: 'utf8', timeout: 240000, maxBuffer: 64 * 1024 * 1024 });
  const out = { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', data: null, checks: {}, reads: null };
  const readLine = out.stderr.split(/\r?\n/).find((l) => l.startsWith('@@ADV2READS@@'));
  if (readLine) out.reads = JSON.parse(readLine.slice('@@ADV2READS@@'.length));
  // The same rule as src/main/ps-runner.js: the JSON is from the first { to the last }.
  const a = out.stdout.indexOf('{');
  const b = out.stdout.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { out.data = JSON.parse(out.stdout.slice(a, b + 1)); } catch (_) { out.data = null; }
  }
  if (out.data && Array.isArray(out.data.checks)) for (const ch of out.data.checks) out.checks[ch.id] = ch;
  cache.set(key, out);
  return out;
}
function good(r) {
  assert.equal(r.code, 0, 'the collector stopped: ' + r.stderr.split(/\r?\n/).filter((l) => l.startsWith('@@FATAL@@')).join(' '));
  assert.ok(r.data, 'stdout was not one JSON object: ' + JSON.stringify(r.stdout.slice(0, 120)));
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  return r;
}
function judge(family, r) {
  return JS.judgeSettings({ checks: r.data.checks, sinceUtc: FAMILIES[family].sinceUtc, scanUtc: SCAN, utcOffsetMinutes: 0 });
}
const clearParts = (j, group) => {
  const c = j.findings.find((f) => f.id === 'clear:' + group);
  return c ? c.parts.map((p) => p.part) : [];
};
// "The check looked properly", in the judge's own terms (judge-settings.js looked()).
function readsAsLooked(c, sinceUtc) {
  if (c.status !== 'ok' && c.status !== 'empty') return false;
  if (c.truncated === true) return false;
  if (S.CHECKS[c.id].coverage && !(c.coverageFrom && Date.parse(c.coverageFrom) <= Date.parse(sinceUtc))) return false;
  return true;
}

// A judge finding about the adapter removed in setups/device-removed.ps1.
const raisesNic = (f) => String(f.id).startsWith('change:device:') && JSON.stringify(f).includes('DEV_15F3');

function control(name, fn) {
  test('control: ' + name, PWSH ? {} : { skip: NO_PWSH }, fn);
}
function adv(id, name, fn) {
  const opts = {};
  if (!PWSH) opts.skip = NO_PWSH;
  else if (OPEN[id] && !STRICT) opts.todo = 'open defect ' + id + ': ' + OPEN[id];
  test(id + ' ' + name, opts, fn);
}

// ---------------------------------------------------------------------------
// The harness itself
// ---------------------------------------------------------------------------
for (const family of Object.keys(FAMILIES)) {
  control('collect-' + family + '.ps1 runs through the builders\' harness with the review\'s wrapper and no setup, and its output fits the contract', () => {
    const r = good(run(family));
    assert.equal(r.stdout.trimStart()[0], '{');
  });
}

// ---------------------------------------------------------------------------
// ADV2-01  accounts.extensions: an unpacked extension disappears when the
//   preference files cannot be read, and the check still reads as looked.
//   collect-accounts.ps1 lines 1794-1808 (settings from the preference files;
//   unpacked and command-line extensions, location 4 and 8, are found ONLY
//   there) and 1708/1711 (Read-SmallJson gives 'big' over $PrefsMaxBytes, or
//   'bad' when ConvertFrom-Json throws). The only trace is a note.
// ---------------------------------------------------------------------------
control('scam-pc as built: the unpacked "QB Help" extension (C:\\qb-help\\ext) is listed, and the judge raises it', () => {
  const r = good(run('accounts'));
  const c = r.checks['accounts.extensions'];
  const row = c.rows.find((x) => x.extensionId === UNPACKED);
  assert.ok(row, 'the unpacked extension is not listed');
  assert.equal(row.outsidePath, 'C:\\qb-help\\ext');
  const j = judge('accounts', r);
  assert.ok(j.findings.some((f) => String(f.id).startsWith('change:extension:') && String(f.id).includes(UNPACKED)), 'the judge does not raise it');
  assert.ok(!clearParts(j, 'accounts-network').includes('extensions'));
});
for (const setup of ['bad-secure-prefs', 'big-secure-prefs']) {
  control(setup + ': the setup takes hold (the note about an unreadable preference file appears)', () => {
    const c = good(run('accounts', { setup })).checks['accounts.extensions'];
    assert.ok(c.notes.some((n) => /preference files could not be read/.test(n)), JSON.stringify(c.notes));
  });
  adv('ADV2-01', setup + ': with the unpacked extension gone from view, accounts.extensions must not read as looked (failed, or cut short)', () => {
    const r = good(run('accounts', { setup }));
    const c = r.checks['accounts.extensions'];
    const listed = c.rows.some((x) => x.extensionId === UNPACKED);
    assert.ok(listed || !readsAsLooked(c, FAMILIES.accounts.sinceUtc),
      'status ' + c.status + ', truncated ' + c.truncated + ', and the unpacked extension is not listed: ' + JSON.stringify(c.rows.map((x) => x.extensionId)));
  });
}
// What the report says. On scam-pc as built, other new extensions are raised
// anyway, so the clear row would not name extensions whatever happens to QB
// Help. setups/only-unpacked.ps1 leaves QB Help as the scam's only extension.
control('only-unpacked: QB Help alone is listed and raised, and extensions are not in the clear row', () => {
  const r = good(run('accounts', { setup: 'only-unpacked' }));
  assert.ok(r.checks['accounts.extensions'].rows.some((x) => x.extensionId === UNPACKED));
  const j = judge('accounts', r);
  assert.ok(j.findings.some((f) => String(f.id).startsWith('change:extension:') && String(f.id).includes(UNPACKED)), 'the judge does not raise it');
  assert.ok(!clearParts(j, 'accounts-network').includes('extensions'));
});
for (const setup of ['only-unpacked-bad-prefs', 'only-unpacked-big-prefs']) {
  adv('ADV2-01', setup + ': the report must not say browser extensions are unchanged while QB Help went unseen', () => {
    const j = judge('accounts', good(run('accounts', { setup })));
    const clear = j.findings.find((f) => f.id === 'clear:accounts-network');
    const raised = j.findings.some((f) => String(f.id).startsWith('change:extension:') && String(f.id).includes(UNPACKED));
    assert.ok(raised || !clearParts(j, 'accounts-network').includes('extensions'), 'the report says: ' + (clear && clear.title) + ' / ' + (clear && clear.why.join(' ')));
  });
}

// ---------------------------------------------------------------------------
// ADV2-04  accounts.extensions: a cloud placeholder is read, so it downloads.
//   collect-accounts.ps1 lines 1701-1712: Read-SmallJson does Get-FileItem,
//   a size check, then Read-TmFileHead. Unlike Get-FileFacts (line 505) it
//   never calls Test-CloudOnly. Unpacked extensions sit in any folder the
//   scammer chose, including one inside OneDrive.
// ---------------------------------------------------------------------------
control('plain-reads: the recorder works, and the unpacked manifest is read when it is an ordinary file', () => {
  const r = good(run('accounts', { setup: 'plain-reads' }));
  assert.ok(Array.isArray(r.reads) && r.reads.length > 0, 'no reads recorded');
  assert.ok(r.reads.some((p) => p.toLowerCase() === 'c:\\qb-help\\ext\\manifest.json'));
  assert.ok(r.checks['accounts.extensions'].rows.some((x) => x.extensionId === UNPACKED && x.name === 'QB Help'));
});
adv('ADV2-04', 'cloud-unpacked: an online-only manifest.json (RecallOnDataAccess) is never opened for reading', () => {
  const r = good(run('accounts', { setup: 'cloud-unpacked' }));
  assert.ok(Array.isArray(r.reads), 'no reads recorded');
  const hit = r.reads.filter((p) => p.toLowerCase() === 'c:\\qb-help\\ext\\manifest.json');
  assert.deepEqual(hit, [], 'the placeholder was read, which makes the sync client download it');
});

// ---------------------------------------------------------------------------
// ADV2-02  settings.services: a start-type change past the 7040 cap is lost.
//   collect-settings.ps1 lines 1458-1463: the newest $ServiceEventsMax (3000)
//   7040 events are kept and the rest dropped with a note, but truncated is
//   not set and coverageFrom stays at the start of the System log. The judge
//   (judge-settings.js line 706) then writes "Windows has no record of when
//   it was switched off." while the record is in the log.
// ---------------------------------------------------------------------------
control('service-disabled: Windows Update disabled during the scam is dated, and the judge says when', () => {
  const r = good(run('settings', { setup: 'service-disabled' }));
  const row = r.checks['settings.services'].rows.find((x) => x.name === 'wuauserv');
  assert.equal(row.startMode, 'disabled');
  assert.deepEqual(row.dates.map((d) => d.utc), ['2026-12-10T14:10:00.000Z']);
  const f = judge('settings', r).findings.find((x) => x.id === 'change:service-off:wuauserv');
  assert.ok(f, 'no finding for wuauserv');
  assert.ok(!f.why.includes('Windows has no record of when it was switched off.'), f.why.join(' '));
});
control('many-service-events: the setup takes hold (the cap note appears)', () => {
  const c = good(run('settings', { setup: 'many-service-events' })).checks['settings.services'];
  assert.ok(c.notes.some((n) => /Only the newest 3000 start-type changes/.test(n)), JSON.stringify(c.notes));
});
adv('ADV2-02', 'many-service-events: the wuauserv change is dated, or the check says it was cut short', () => {
  const c = good(run('settings', { setup: 'many-service-events' })).checks['settings.services'];
  const row = c.rows.find((x) => x.name === 'wuauserv');
  assert.ok(row.dates.length > 0 || c.truncated === true || c.status === 'failed',
    'undated, status ' + c.status + ', truncated ' + c.truncated + ', coverageFrom ' + c.coverageFrom);
});
adv('ADV2-02', 'many-service-events: the report must not say Windows has no record of when Windows Update was switched off', () => {
  const f = judge('settings', good(run('settings', { setup: 'many-service-events' }))).findings.find((x) => x.id === 'change:service-off:wuauserv');
  assert.ok(f, 'no finding for wuauserv');
  assert.ok(!f.why.includes('Windows has no record of when it was switched off.'), 'the report says: ' + f.why.join(' '));
});

// ---------------------------------------------------------------------------
// ADV2-03  settings.devices: removals past the 2000-event cap vanish silently.
//   collect-settings.ps1 line 1784: Get-Events ... $DeviceEventsMax (2000),
//   newest first. Nothing checks whether the cap was reached: no note, no
//   truncated flag, and coverageFrom is the start of the log. The OLDEST
//   events since the chosen date (the ones nearest the scam) are the ones
//   dropped.
// ---------------------------------------------------------------------------
control('device-removed: the network adapter removed during the scam is listed, and the judge raises it', () => {
  const r = good(run('settings', { setup: 'device-removed' }));
  assert.ok(r.checks['settings.devices'].rows.some((x) => x.kind === 'deleted' && x.instanceId === NIC));
  const j = judge('settings', r);
  assert.ok(j.findings.some(raisesNic), 'no finding for the removed adapter');
  assert.ok(!clearParts(j, 'damage').includes('devices'));
});
control('many-device-events: the setup takes hold (the noisy device is listed)', () => {
  const c = good(run('settings', { setup: 'many-device-events' })).checks['settings.devices'];
  assert.ok(c.rows.some((x) => x.kind === 'deleted' && /^SWD\\MMDEVAPI\\/.test(x.instanceId)));
});
adv('ADV2-03', 'many-device-events: the adapter removal is listed, or the check says it was cut short', () => {
  const c = good(run('settings', { setup: 'many-device-events' })).checks['settings.devices'];
  const listed = c.rows.some((x) => x.kind === 'deleted' && x.instanceId === NIC);
  assert.ok(listed || !readsAsLooked(c, FAMILIES.settings.sinceUtc),
    'not listed, status ' + c.status + ', truncated ' + c.truncated + ', notes ' + JSON.stringify(c.notes || []));
});
// The judge is not fooled into a clear row here: the noisy device's own
// removals are raised, so the device part is not claimed clear. What the
// report loses is the removal itself (above).

// ---------------------------------------------------------------------------
// Checked and found sound (kept as guards)
// ---------------------------------------------------------------------------
control('audit-no-values: auditpol ends 0 but no setting value can be read: accounts.audit fails (canary), never empty', () => {
  const c = good(run('accounts', { setup: 'audit-no-values' })).checks['accounts.audit'];
  assert.equal(c.status, 'failed');
  assert.deepEqual(c.rows, []);
});

module.exports = { OPEN };
