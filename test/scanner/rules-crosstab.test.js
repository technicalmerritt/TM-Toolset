'use strict';

// The same made-up facts, given to two tabs, must get the same judgement.
//   Issue Scanner  src/main/scanner/rules.js (+ the Security check card, baseline.js)
//   Scam recovery  src/main/scam/judge-settings.js and judge.js
//   Drive Health   src/renderer/drive-verdict.js
//   Boot repair    src/main/bootrepair/rules.js
// Run with: node --test test/scanner/
//
// How the grades line up (the scanner contract):
//   Scam recovery "action"          -> scanner warning or critical, card "fail"
//   Scam recovery "ask"             -> scanner info, card "pass" with the fact said
//   Scam recovery "could not check" -> scanner info marked notRead, card "unchecked"
//   nothing raised                  -> nothing raised, card "pass"
// Where the two are left different on purpose, the test says so and holds the
// scanner to the more cautious answer.
//
// Everything here is made up (Sam Carter and the clean-PC fixtures belong to
// test/scam; Alex Rowan, the Example drives and the 198.51.100.x addresses are
// this file's). Nothing ran on Windows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const rules = require(path.join(ROOT, 'src/main/scanner/rules.js'));
const baseline = require(path.join(ROOT, 'src/main/scanner/baseline.js'));
const JS = require(path.join(ROOT, 'src/main/scam/judge-settings.js'));
const J = require(path.join(ROOT, 'src/main/scam/judge.js'));
const driveVerdict = require(path.join(ROOT, 'src/renderer/drive-verdict.js'));
const bootRules = require(path.join(ROOT, 'src/main/bootrepair/rules.js'));

const NOW = Date.parse('2026-12-20T10:30:00Z');
const SCAN = '2026-12-20T10:30:00Z';
const SINCE = '2026-12-09T14:00:00Z';
const clone = (v) => JSON.parse(JSON.stringify(v));
const loadFixture = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'scam', 'fixtures', n + '.json'), 'utf8'));
const CLEAN = loadFixture('settings-clean-pc').checks.concat(loadFixture('accounts-clean-pc').checks);
const T = [{ utc: '2026-12-10T14:20:00Z', source: 'reg-key-lastwrite' }];

// ---- Scam recovery's side: the clean-PC fixture with some rows changed ----
function scam(changes, scanUtc) {
  const checks = clone(CLEAN).map((c) => {
    if (!changes[c.id]) return c;
    const rows = changes[c.id](c.rows);
    return Object.assign({}, c, { rows, status: rows.length ? 'ok' : 'empty' });
  });
  return JS.judgeSettings({ checks, sinceUtc: SINCE, scanUtc: scanUtc || SCAN, utcOffsetMinutes: 0, sessions: [] });
}
const setRow = (id, scope, values) => (rows) => rows.map((r) => (r.settingId === id && (!scope || r.scope === scope) ? Object.assign(r, { present: true, textCut: false, dates: T }, values) : r));
const both = (...fns) => (rows) => fns.reduce((acc, fn) => fn(acc), rows);
const dword = (number) => ({ valueKind: 'dword', number });
const str = (text) => ({ valueKind: 'string', text });
// 'action', 'ask', 'could-not-check' or '' (nothing raised) for the findings whose id matches.
function scamGrade(r, re) {
  const hits = r.findings.filter((f) => re.test(f.id) && (f.kind === 'change' || f.status === 'could-not-check'));
  if (hits.some((f) => f.kind === 'change' && f.severity === 'action')) return 'action';
  if (hits.some((f) => f.kind === 'change' && f.severity === 'ask')) return 'ask';
  if (hits.some((f) => f.kind === 'change')) return 'info';
  return hits.length ? 'could-not-check' : '';
}

// ---- The scanner's side: a healthy collector-2.0 scan with some fields changed ----
function pc(over) {
  const d = {
    collectorVersion: '2.0.0', notRead: {}, generatedAt: SCAN,
    system: { manufacturer: 'Example', model: 'Laptop 15', serial: '5CG1234ABC', caption: 'Microsoft Windows 11 Home', editionId: 'Core', displayVersion: '25H2', buildNumber: 26200, osArch: '64-bit',
      cpu: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', cpuCores: 4, ramGB: 15.8, tpmVersion: '2.0', tpmPresent: true, secureBoot: true, isAdmin: true },
    volumes: [{ drive: 'C:', label: 'Windows', sizeGB: 476, freeGB: 300, freePct: 63, isSystem: true, diskNumber: 0, external: false }],
    physicalDisks: [{ number: 0, friendlyName: 'Example SSD 512GB', mediaType: 'SSD', healthStatus: 'Healthy', operational: 'OK', sizeGB: 476, isSystem: true, external: false, reliabilityRead: true, wearPct: 0, temperatureC: 35 }],
    smart: [], failurePredict: [], dirtyVolumes: [],
    security: {
      defenderRTP: true, defenderAV: true, defenderSigAgeDays: 0, avProducts: [{ name: 'Windows Defender', state: 397568 }], activation: 1, uac: 1,
      uacDetail: { enableLua: 1, consentAdmin: 5, consentUser: 3, promptOnSecureDesktop: 1 },
      firewallDisabled: [],
      firewallProfiles: [{ profile: 'domain', enabled: true, inbound: 'block', source: 'local' }, { profile: 'private', enabled: true, inbound: 'block', source: 'local' }, { profile: 'public', enabled: true, inbound: 'block', source: 'local' }],
    },
    network: { proxyServer: null, autoConfig: null, proxy: { machine: { perUser: null, enabled: null, server: null, autoConfig: null }, accounts: [{ account: 0, enabled: 0, server: null, autoConfig: null }], policy: [] } },
    events: { kernelPower41: null, diskErrors: null, bugchecks: null },
    startup: [], tasks: [], suspiciousTasks: [], tasksTruncated: false, policies: [], policyHijacks: [],
    lastHotfix: '2026-12-10T00:00:00Z', pendingReboot: false,
    defenderExclusions: { paths: [], processes: [], extensions: [], ipAddresses: [], tamperOff: false, hidden: false, hidePolicy: false, source: 'preference' },
    bitlocker: { protection: 'On', status: 'FullyEncrypted', pct: 100, locked: false },
    net: { smb1: false }, accountsChecked: { names: ['Alex Rowan'] },
  };
  return Object.assign(d, over || {});
}
const sec = (o) => { const d = pc(); Object.assign(d.security, o); return d; };
const ev = (d, now) => rules.evaluate(d, now === undefined ? NOW : now);
const card = (d, key, now) => baseline.evaluate(d, { now: now === undefined ? NOW : now }).rows.find((x) => x.key === key);
// 'action' (warning or critical), 'ask' (info), 'could-not-check' (info marked notRead) or ''.
function scannerGrade(r, re) {
  const hits = r.findings.filter((f) => re.test(f.title) && f.severity !== 'ok');
  if (hits.some((f) => f.severity === 'critical' || f.severity === 'warning')) return 'action';
  if (hits.some((f) => f.severity === 'info' && f.notRead === true)) return 'could-not-check';
  return hits.length ? 'ask' : '';
}
const CARD_FOR = { action: 'fail', ask: 'pass', 'could-not-check': 'unchecked', '': 'pass' };

test('the healthy PC is clean in both tabs (so every difference below comes from the one changed fact)', () => {
  const s = scam({});
  assert.equal(scamGrade(s, /uac|firewall|proxy|lockin|exclusion|defender|windows-support/), '');
  const r = ev(pc());
  assert.equal(r.score, 100, JSON.stringify(r.findings.map((f) => f.title)));
  assert.ok(!r.findings.some((f) => f.severity === 'warning' || f.severity === 'critical'));
});

// ---------------------------------------------------------------------------
// SCAM-3: User Account Control
// ---------------------------------------------------------------------------

test('UAC: off, "never asks administrators" and "does not dim the screen" get the same grade in both tabs', () => {
  const cases = [
    // EnableLUA, ConsentPromptBehaviorAdmin, PromptOnSecureDesktop
    [1, 5, 1], [1, 2, 1], [0, 5, 1], [1, 0, 1], [1, 5, 0], [1, 0, 0], [0, 0, 0],
  ];
  for (const [lua, admin, desk] of cases) {
    const s = scam({ 'settings.uac': both(setRow('uac.enable-lua', null, dword(lua)), setRow('uac.consent-admin', null, dword(admin)), setRow('uac.secure-desktop', null, dword(desk))) });
    const want = scamGrade(s, /^change:uac\.(enable-lua|consent-admin|secure-desktop)$/);
    const d = sec({ uac: lua, uacDetail: { enableLua: lua, consentAdmin: admin, consentUser: 3, promptOnSecureDesktop: desk } });
    const label = `EnableLUA ${lua}, ConsentPromptBehaviorAdmin ${admin}, PromptOnSecureDesktop ${desk}`;
    assert.equal(scannerGrade(ev(d), /User Account Control/), want, label);
    assert.equal(card(d, 'uac').state, CARD_FOR[want], label);
  }
  // The wording names the same thing.
  const never = sec({ uacDetail: { enableLua: 1, consentAdmin: 0, consentUser: 3, promptOnSecureDesktop: 1 } });
  assert.equal(card(never, 'uac').found, 'On, but administrators are never asked before changes are made');
  assert.match(scam({ 'settings.uac': setRow('uac.consent-admin', null, dword(0)) }).findings.find((f) => f.id === 'change:uac.consent-admin').title, /Administrators are never asked before changes are made/);
  // "ask" on the card: a pass that says the fact.
  const noDim = sec({ uacDetail: { enableLua: 1, consentAdmin: 5, consentUser: 3, promptOnSecureDesktop: 0 } });
  assert.match(card(noDim, 'uac').found, /without dimming the screen/);
  // Values Windows leaves absent (null) mean its defaults: nothing raised.
  const absent = sec({ uacDetail: { enableLua: 1, consentAdmin: null, consentUser: null, promptOnSecureDesktop: null } });
  assert.equal(scannerGrade(ev(absent), /User Account Control/), '');
  assert.equal(card(absent, 'uac').state, 'pass');
});

// ---------------------------------------------------------------------------
// SCAM-3: Windows Firewall
// ---------------------------------------------------------------------------

const fwRow = (profile, v) => (rows) => rows.map((r) => (r.profile === profile ? Object.assign(r, v, { dates: T }) : r));
const otherAvRow = (rows) => rows.concat([{ displayName: 'Example Antivirus', instanceGuid: '{11111111-2222-3333-4444-555555555555}', productState: 266240, productExe: 'C:\\Program Files\\Example Antivirus\\ui.exe', reportingExe: 'C:\\Program Files\\Example Antivirus\\svc.exe' }]);
const OTHER_AV = [{ name: 'Windows Defender', state: 393472 }, { name: 'Example Antivirus', state: 266240 }];
function fwPc(profile, v, otherAv) {
  const d = pc();
  d.security.firewallProfiles = d.security.firewallProfiles.map((p) => (p.profile === profile ? Object.assign(p, v) : p));
  d.security.firewallDisabled = d.security.firewallProfiles.filter((p) => p.enabled === false).map((p) => p.profile[0].toUpperCase() + p.profile.slice(1));
  if (otherAv) { d.security.avProducts = OTHER_AV; d.security.defenderRTP = false; }
  return d;
}

test('firewall: on-but-open is judged as Scam recovery judges it, with the same exception for another security product', () => {
  for (const profile of ['domain', 'private', 'public']) {
    // On, but every incoming connection is let in.
    let want = scamGrade(scam({ 'settings.firewall': fwRow(profile, { inbound: 'allow' }) }), /^change:firewall$/);
    assert.equal(want, 'action');
    let d = fwPc(profile, { inbound: 'allow' });
    assert.equal(scannerGrade(ev(d), /Windows Firewall/), want, profile + ' open');
    assert.equal(card(d, 'firewall').state, CARD_FOR[want], profile + ' open');
    // The same with another antivirus product active: both tabs step down to a question.
    want = scamGrade(scam({ 'settings.firewall': fwRow(profile, { inbound: 'allow' }), 'settings.antivirus': otherAvRow }), /^change:firewall$/);
    assert.equal(want, 'ask');
    d = fwPc(profile, { inbound: 'allow' }, true);
    assert.equal(scannerGrade(ev(d), /Windows Firewall/), want, profile + ' open, other product');
    assert.equal(card(d, 'firewall').state, CARD_FOR[want], profile + ' open, other product');
    assert.match(card(d, 'firewall').found, /lets every incoming connection in/, 'the pass still says the fact');
    // Switched off.
    want = scamGrade(scam({ 'settings.firewall': fwRow(profile, { enabled: false }) }), /^change:firewall$/);
    assert.equal(want, 'action');
    d = fwPc(profile, { enabled: false });
    assert.equal(scannerGrade(ev(d), /Windows Firewall/), want, profile + ' off');
    assert.equal(card(d, 'firewall').state, CARD_FOR[want], profile + ' off');
  }
  // Blocking, or left at the Windows default (which blocks): nothing in either tab.
  for (const inbound of ['block', 'not-configured']) {
    const d = fwPc('public', { inbound });
    assert.equal(scannerGrade(ev(d), /Windows Firewall/), '');
    assert.equal(card(d, 'firewall').state, 'pass');
  }
  assert.equal(scamGrade(scam({ 'settings.firewall': fwRow('public', { inbound: 'block' }) }), /^change:firewall$/), '');
});

test('firewall switched off with another security product active: left different on purpose, the scanner stays the cautious one', () => {
  // Scam recovery asks (the other product may have its own firewall). The
  // scanner contract keeps "off" as a warning and a card fail, as before.
  assert.equal(scamGrade(scam({ 'settings.firewall': fwRow('private', { enabled: false }), 'settings.antivirus': otherAvRow }), /^change:firewall$/), 'ask');
  const d = fwPc('private', { enabled: false }, true);
  assert.equal(scannerGrade(ev(d), /Windows Firewall/), 'action');
  assert.equal(card(d, 'firewall').state, 'fail');
  assert.match(card(d, 'firewall').fix, /unless another firewall product has taken over/);
});

// ---------------------------------------------------------------------------
// SCAM-7: proxy
// ---------------------------------------------------------------------------

test('proxy: both tabs report a proxy only when it is switched on, for the PC or for an account', () => {
  const machineOff = { perUser: null, enabled: null, server: null, autoConfig: null };
  const cases = [
    ['manual proxy, whole PC',
      { 'accounts.proxy': both(setRow('proxy.enable', 'machine', dword(1)), setRow('proxy.server', 'machine', str('198.51.100.9:3128'))) },
      { machine: { perUser: 0, enabled: 1, server: '198.51.100.9:3128', autoConfig: null }, accounts: [], policy: [] }],
    ['manual proxy, the account',
      { 'accounts.proxy': both(setRow('proxy.enable', 'profile', dword(1)), setRow('proxy.server', 'profile', str('198.51.100.7:8080'))) },
      { machine: machineOff, accounts: [{ account: 0, enabled: 1, server: '198.51.100.7:8080', autoConfig: null }], policy: [] }],
    ['address saved, switch off',
      { 'accounts.proxy': both(setRow('proxy.enable', 'profile', dword(0)), setRow('proxy.server', 'profile', str('198.51.100.7:8080'))) },
      { machine: machineOff, accounts: [{ account: 0, enabled: 0, server: '198.51.100.7:8080', autoConfig: null }], policy: [] }],
    ['address saved, switch never set',
      { 'accounts.proxy': setRow('proxy.server', 'profile', str('198.51.100.7:8080')) },
      { machine: machineOff, accounts: [{ account: 0, enabled: null, server: '198.51.100.7:8080', autoConfig: null }], policy: [] }],
    ['set-up script, the account',
      { 'accounts.proxy': setRow('proxy.auto-config', 'profile', str('http://wpad.example/proxy.pac')) },
      { machine: machineOff, accounts: [{ account: 0, enabled: 0, server: null, autoConfig: 'http://wpad.example/proxy.pac' }], policy: [] }],
    ['set-up script, whole PC',
      { 'accounts.proxy': setRow('proxy.auto-config', 'machine', str('http://wpad.example/proxy.pac')) },
      { machine: { perUser: 0, enabled: 0, server: null, autoConfig: 'http://wpad.example/proxy.pac' }, accounts: [], policy: [] }],
    ['Chrome policy, fixed servers',
      { 'accounts.proxy': both(setRow('proxy.chrome-mode', 'machine', str('fixed_servers')), setRow('proxy.chrome-server', 'machine', str('198.51.100.9:3128'))) },
      { machine: machineOff, accounts: [], policy: [{ browser: 'chrome', scope: 'machine', account: null, mode: 'fixed_servers', server: '198.51.100.9:3128', pacUrl: null }] }],
    ['Edge policy, script, the account',
      { 'accounts.proxy': both(setRow('proxy.edge-mode', 'profile', str('pac_script')), setRow('proxy.edge-auto-config', 'profile', str('http://wpad.example/proxy.pac'))) },
      { machine: machineOff, accounts: [], policy: [{ browser: 'edge', scope: 'user', account: 0, mode: 'pac_script', server: null, pacUrl: 'http://wpad.example/proxy.pac' }] }],
    ['Chrome policy says "direct"',
      { 'accounts.proxy': setRow('proxy.chrome-mode', 'machine', str('direct')) },
      { machine: machineOff, accounts: [], policy: [{ browser: 'chrome', scope: 'machine', account: null, mode: 'direct', server: null, pacUrl: null }] }],
    ['Edge policy says "system"',
      { 'accounts.proxy': setRow('proxy.edge-mode', 'machine', str('system')) },
      { machine: machineOff, accounts: [], policy: [{ browser: 'edge', scope: 'machine', account: null, mode: 'system', server: null, pacUrl: null }] }],
  ];
  for (const [what, changes, proxy] of cases) {
    const want = scamGrade(scam(changes), /^change:proxy:(machine|profile)$/);
    const d = pc();
    d.network.proxy = proxy;
    assert.equal(scannerGrade(ev(d), /proxy/i), want, what);
  }
});

// ---------------------------------------------------------------------------
// SCAM-6: lock-out policies
// ---------------------------------------------------------------------------

test('lock-out policies: set means any value but 0, for the PC or for an account, in both tabs', () => {
  const pairs = [
    ['lockin.task-manager', 'DisableTaskMgr'], ['lockin.registry-editor', 'DisableRegistryTools'], ['lockin.command-prompt', 'DisableCMD'], ['lockin.desktop', 'NoDesktop'],
    ['lockin.run', 'NoRun'], ['lockin.control-panel', 'NoControlPanel'], ['lockin.folder-options', 'NoFolderOptions'],
  ];
  for (const [sid, id] of pairs) {
    for (const scope of ['machine', 'profile']) {
      for (const value of [0, 1, 2]) {
        const want = scamGrade(scam({ 'settings.lockin': setRow(sid, scope, dword(value)) }), new RegExp('^change:' + sid.replace('.', '\\.') + '$'));
        const d = pc({ policies: [{ id, scope: scope === 'machine' ? 'machine' : 'user', account: scope === 'machine' ? null : 0, value }] });
        const r = ev(d);
        const label = `${id} = ${value} (${scope})`;
        assert.equal(scannerGrade(r, /Restrictive policies/), want, label);
        if (want) {
          const f = r.findings.find((x) => /Restrictive policies/.test(x.title));
          assert.match(f.summary, scope === 'machine' ? /\(whole PC\)/ : /\(one user account\)/, label);
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// SCAM-4 and C5: Defender exclusions
// ---------------------------------------------------------------------------

test('a hidden exclusion list: both tabs say so, as a problem', () => {
  const want = scamGrade(scam({ 'settings.defender': (rows) => rows.map((r) => Object.assign(r, { policyHideExclusions: 1 })) }), /^change:exclusions-hidden$/);
  assert.equal(want, 'action');
  const d = pc();
  Object.assign(d.defenderExclusions, { hidden: true, hidePolicy: true, paths: ['N/A: Must be an administrator to view exclusions'] });
  const r = ev(d);
  assert.equal(scannerGrade(r, /list of what it ignores is hidden/), want);
  assert.ok(!r.findings.some((f) => /exclusion\(s\) configured|suspicious locations/.test(f.title)), 'the placeholder is not counted as an exclusion');
});

test('exclusions: everything the scanner warns about, Scam recovery raises too', () => {
  const exRow = (kind, value) => ({ kind, source: 'preference', value, dates: T });
  const list = [
    ['path', 'C:\\Users\\Sam Carter\\Desktop'], ['path', 'C:\\Users\\Sam Carter\\Downloads'], ['path', 'C:\\Users\\Sam Carter\\AppData\\Local\\Temp'], ['path', 'C:\\ProgramData\\svc'],
    ['path', 'C:\\Windows\\Temp'], ['path', 'C:\\'], ['path', 'C:\\Tools'], ['path', 'C:\\$Recycle.Bin\\S-1-5-21'], ['process', 'C:\\Users\\Public\\run.exe'],
    ['extension', 'exe'], ['extension', 'ps1'], ['extension', 'dll'], ['ip', '198.51.100.20'],
    // Not in the scanner's warning set: Scam recovery still raises these (it lists every exclusion).
    ['path', 'C:\\Program Files\\Example Accounts\\data'], ['process', 'sqlservr.exe'], ['extension', 'log'],
  ];
  const KEY = { path: 'paths', process: 'processes', extension: 'extensions', ip: 'ipAddresses' };
  for (const [kind, value] of list) {
    const s = scam({ 'settings.exclusions': () => [exRow(kind, value)] });
    const scamRaises = scamGrade(s, /^change:exclusion:/) === 'action';
    const d = pc();
    d.defenderExclusions[KEY[kind]] = [value];
    const r = ev(d);
    const warns = scannerGrade(r, /^Antivirus exclusions in suspicious locations$/) === 'action';
    assert.equal(warns, rules.exclusionIsRisky(kind, value), kind + ' ' + value);
    if (warns) assert.ok(scamRaises, 'the scanner warns about ' + value + ' and Scam recovery does not');
    // Never silent in the scanner when Scam recovery raises it: a warning, or the calm "N exclusion(s) configured" note.
    if (scamRaises) assert.ok(r.findings.some((f) => /exclusion/i.test(f.title)), value + ' is passed over by the scanner');
  }
  // The left-over difference, held on purpose: outside the warning set the scanner only notes it.
  const d = pc();
  d.defenderExclusions.paths = ['C:\\Program Files\\Example Accounts\\data'];
  assert.equal(scannerGrade(ev(d), /exclusion/i), 'ask');
});

// ---------------------------------------------------------------------------
// SCAM-5: where a program that starts by itself runs from
// ---------------------------------------------------------------------------

test('startup places: wherever Scam recovery says "runs from a user folder", the scanner says something', () => {
  const paths = [
    'C:\\Users\\Alex\\Downloads\\helper.exe', 'C:\\Users\\Alex\\Desktop\\update.exe', 'C:\\Users\\Alex\\Documents\\tool.exe', 'C:\\Users\\Alex\\Videos\\run.exe',
    'C:\\Users\\Alex\\AppData\\Roaming\\Example\\app.exe', 'C:\\Users\\Alex\\AppData\\Local\\Temp\\upd.exe', 'C:\\Users\\Public\\run.exe', 'C:\\ProgramData\\Example\\updater.exe',
    'C:\\Windows\\Temp\\x.exe', 'C:\\$Recycle.Bin\\S-1-5-21\\a.exe', 'C:\\support.exe', 'D:\\helper.cmd',
    'C:\\Program Files\\Example\\app.exe', 'C:\\Program Files (x86)\\Example\\app.exe', 'C:\\Windows\\System32\\svchost.exe', 'C:\\Tools\\Example\\app.exe',
  ];
  for (const p of paths) {
    const scamSays = J.classifyProgram({ path: p, autorun: true }).reasons.includes('user-folder');
    const place = rules.startPlace(p, '"' + p + '"');
    assert.equal(place.grade !== '', scamSays, p + ': Scam recovery ' + scamSays + ', scanner ' + JSON.stringify(place));
    // The same through a whole scan, as a startup entry and as a task.
    const asStartup = ev(pc({ startup: [{ name: 'Item', command: '"' + p + '"', exe: p, source: 'Registry', account: 0 }] }));
    const asTask = ev(pc({ tasks: [{ name: 'Item', path: '\\', run: p, exe: p }] }));
    for (const r of [asStartup, asTask]) {
      const said = r.findings.some((f) => /startup item\(s\) running from|scheduled task\(s\) running from|starts? from a user folder/.test(f.title));
      assert.equal(said, scamSays, p);
    }
  }
  // The places a program should never start from are a warning, not just the note.
  for (const p of ['C:\\Users\\Alex\\Downloads\\helper.exe', 'C:\\Users\\Alex\\Desktop\\update.exe', 'C:\\support.exe', 'C:\\$Recycle.Bin\\S-1-5-21\\a.exe', 'C:\\Windows\\Temp\\x.exe', 'C:\\Users\\Public\\run.exe']) {
    assert.equal(rules.startPlace(p, p).grade, 'warning', p);
  }
});

// ---------------------------------------------------------------------------
// Antivirus
// ---------------------------------------------------------------------------

test('Defender switched off with nothing else running: a problem in both tabs', () => {
  const want = scamGrade(scam({ 'settings.defender': (rows) => rows.map((r) => Object.assign(r, { realTimeProtection: false })) }), /^change:defender-off$/);
  assert.equal(want, 'action');
  const d = sec({ defenderRTP: false, avProducts: [{ name: 'Windows Defender', state: 393472 }] });
  assert.equal(scannerGrade(ev(d), /No real-time antivirus protection/), want);
  assert.equal(card(d, 'antivirus').state, 'fail');
});

test('Defender did not answer and no other product is listed: left different on purpose, the scanner is the cautious one', () => {
  // Scam recovery shows a "could not check" row. The scanner contract (5.7) calls
  // it off when the list of products was read and none is running, and "could
  // not be checked" only when that list was not read either.
  const s = scam({ 'settings.defender': (rows) => rows.map((r) => Object.assign(r, { statusRead: false, realTimeProtection: null, antivirusEnabled: null })), 'settings.antivirus': () => [] });
  assert.equal(scamGrade(s, /^check:settings\.defender$/), 'could-not-check');
  const listRead = Object.assign(sec({ defenderRTP: null, avProducts: [] }), { notRead: { defender: 'no-answer' } });
  assert.equal(scannerGrade(ev(listRead), /antivirus/i), 'action');
  const nothingRead = Object.assign(sec({ defenderRTP: null, avProducts: null }), { notRead: { defender: 'no-answer', avProducts: 'no-answer' } });
  assert.equal(scannerGrade(ev(nothingRead), /antivirus/i), 'could-not-check');
  assert.equal(card(nothingRead, 'antivirus').state, 'unchecked');
});

// ---------------------------------------------------------------------------
// SCAM-1, SCAM-2: Windows support (dates against Microsoft: facts-windows-support.test.js)
// ---------------------------------------------------------------------------

test('Windows support: the same build, edition and day get the same status and dates in both tabs', () => {
  const days = ['2025-10-14T12:00:00Z', '2026-10-13T12:00:00Z', '2026-10-14T00:00:01Z', '2026-12-20T10:30:00Z', '2027-10-12T23:00:00Z', '2027-10-13T00:00:01Z', '2028-03-15T00:00:01Z', '2028-10-11T00:00:01Z'];
  const builds = [19045, 19044, 19043, 22000, 22621, 22631, 26100, 26200, 26300, 28000, 26120, 27000, 27900, 29000];
  const editions = ['Core', 'CoreSingleLanguage', 'Professional', 'ProfessionalWorkstation', 'ProfessionalEducation'];
  let compared = 0;
  for (const day of days) {
    for (const build of builds) {
      for (const editionId of editions) {
        const scamSide = JS.windowsSupport({ build, editionId, productName: 'Windows', displayVersion: '' }, day);
        const mine = rules.windowsSupport({ buildNumber: build, editionId, caption: build < 22000 ? 'Microsoft Windows 10 Home' : 'Microsoft Windows 11 Home' }, Date.parse(day));
        const label = `build ${build} ${editionId} on ${day}`;
        assert.equal(mine.status, scamSide.status, label);
        if (scamSide.status === 'supported' || scamSide.status === 'esu-only') assert.equal(mine.end, scamSide.endOfUpdates, label);
        if (scamSide.status === 'esu-only') assert.equal(mine.esuUntil, scamSide.esuUntil, label);
        if (scamSide.status === 'ended' && build >= 22000) assert.equal(mine.end, scamSide.endOfUpdates, label);
        compared += 1;
      }
    }
  }
  assert.equal(compared, days.length * builds.length * editions.length);
});

test('Windows support in a whole scan: ended, supported and "cannot tell" line up; Windows 10 22H2 is left one step more cautious on purpose', () => {
  const win = (build, editionId) => (rows) => rows.map((r) => Object.assign(r, { build, editionId, productName: build < 22000 ? 'Windows 10 Home' : 'Windows 11 Home' }));
  const scanOf = (build, editionId) => { const d = pc(); Object.assign(d.system, { buildNumber: build, editionId, caption: build < 22000 ? 'Microsoft Windows 10 Home' : 'Microsoft Windows 11 Home' }); return d; };
  const LIFECYCLE = /past end of support|^Windows 11: support dates not known|^Windows 11$/;
  for (const [build, editionId] of [[26200, 'Core'], [26300, 'Professional'], [28000, 'Core'], [26100, 'Core'], [22631, 'Professional'], [19044, 'Core'], [27000, 'Core'], [26120, 'Professional']]) {
    const want = scamGrade(scam({ 'settings.windows': win(build, editionId) }), /^(change|check):windows-support$/);
    const d = scanOf(build, editionId);
    assert.equal(scannerGrade(ev(d), LIFECYCLE), want, `build ${build} ${editionId}`);
    assert.equal(card(d, 'supported').state, CARD_FOR[want], `build ${build} ${editionId}`);
  }
  // Windows 10 22H2: Scam recovery asks ("only if it is enrolled; we could not tell").
  // The scanner keeps its "past end of support" warning (Microsoft's own words for
  // Windows 10) with the same facts in the text, and the card cannot pass or fail it.
  assert.equal(scamGrade(scam({ 'settings.windows': win(19045, 'Core') }), /^change:windows-support$/), 'ask');
  const d = scanOf(19045, 'Core');
  const f = ev(d).findings.find((x) => /^Windows 10 — past end of support$/.test(x.title));
  assert.equal(f.severity, 'warning');
  assert.equal(card(d, 'supported').state, 'unchecked');
  // The two tabs give the same two dates and the same "cannot tell".
  const scamText = JS.windowsSupport({ build: 19045, editionId: 'Core', productName: 'Windows 10 Home', displayVersion: '22H2' }, SCAN).sentence;
  for (const words of ['14 October 2025', '12 October 2027', 'only if it is enrolled in Extended Security Updates']) {
    assert.ok(scamText.includes(words), 'Scam recovery: ' + words);
    assert.ok(f.summary.includes(words), 'scanner: ' + words);
  }
});

// ---------------------------------------------------------------------------
// BR-3, BR-4: drives. Scanner, Drive Health and Boot repair on the same readings
// ---------------------------------------------------------------------------

// The same SMART readings as each tab holds them.
function driveCase(c) {
  // Drive Health (drives.ps1's shape, read by drive-verdict.js).
  const dr = { model: 'Example HDD 1TB', busType: 'SATA', health: c.health || 'Healthy', wearPct: c.wear || 0,
    smartAttributes: [{ id: 5, raw: c.realloc || 0 }, { id: 197, raw: c.pending || 0 }, { id: 198, raw: c.offUnc || 0 }, { id: 187, raw: c.repUnc || 0 }, { id: 9, raw: 1000 }] };
  // The Issue Scanner (collect.ps1's shape).
  const d = pc();
  d.physicalDisks = [{ number: 0, friendlyName: 'Example HDD 1TB', mediaType: 'HDD', healthStatus: c.health || 'Healthy', operational: 'OK', sizeGB: 931, isSystem: false, external: false, reliabilityRead: true, wearPct: c.wear || 0, temperatureC: 30 }];
  d.smart = [{ instance: 'IDE\\DiskExample_HDD_1TB\\5&1', diskNumber: 0, external: false, reallocatedSectors: c.realloc || 0, pendingSectors: c.pending || 0, offlineUncorrectable: c.offUnc || 0, reportedUncorrectable: c.repUnc || 0, powerOnHours: 1000 }];
  if (c.wear) d.physicalDisks[0].mediaType = 'SSD'; // only an SSD has wear
  return { dr, d };
}

test('bad sectors: never Healthy in Drive Health, and the scanner names the grade Drive Health gives', () => {
  const cases = [
    { pending: 1 }, { pending: 2 }, { pending: 8 }, { pending: 40 }, { offUnc: 1 }, { repUnc: 1 }, { offUnc: 2, repUnc: 3 }, { pending: 1, offUnc: 1 },
    { pending: 1, realloc: 3 }, { pending: 3, wear: 10 }, { pending: 12, offUnc: 3, realloc: 40 }, { pending: 1, health: 'Warning' }, { offUnc: 1, health: 'Unhealthy' },
  ];
  for (const c of cases) {
    const { dr, d } = driveCase(c);
    const label = JSON.stringify(c);
    const pct = driveVerdict.healthPct(dr, driveVerdict.attrMap(dr));
    const grade = driveVerdict.bandLabel(pct);
    assert.notEqual(grade, 'Healthy', label);
    assert.ok(pct <= driveVerdict.BAD_SECTOR_CAP, label + ' scored ' + pct);
    assert.equal(driveVerdict.smart(dr).label, grade, label);
    // The scanner's finding names that grade and that percentage, and grades itself to match.
    const f = ev(d).findings.find((x) => /^Bad sectors detected \(SMART\)/.test(x.title));
    assert.ok(f, label);
    assert.match(f.summary, new RegExp('Drive Health grades these readings as ' + grade + ' \\(' + pct + '% health\\)\\.'), label);
    assert.equal(f.severity, grade === 'Failing' ? 'critical' : 'warning', label);
    assert.match(f.title, /Example HDD 1TB/, 'the drive is named');
    assert.match(f.recommendation, /^Back up/, label);
    // Boot repair warns on the same reading: copy the customer's data off first.
    const h = driveVerdict.stateOf(pct);
    assert.match(bootRules.healthWarning(h), /Copy the customer's data off first/, label);
    assert.match(bootRules.healthConfirm(h), /Copy the customer's data off first\./, label);
    assert.match(bootRules.healthWarning(h), grade === 'Failing' ? /This drive is failing/ : /This drive is graded Caution/, label);
  }
});

test('the cap only bites when there is a bad sector: other readings keep the grade they had', () => {
  // Reallocated sectors alone, wear alone and a clean drive are scored as before.
  const before = [
    [{}, 100], [{ realloc: 1 }, 90], [{ realloc: 3 }, 86], [{ wear: 10 }, 90], [{ wear: 16 }, 84], [{ realloc: 30 }, 45], [{ health: 'Warning' }, 40],
  ];
  for (const [c, want] of before) {
    const { dr } = driveCase(c);
    assert.equal(driveVerdict.healthPct(dr, driveVerdict.attrMap(dr)), want, JSON.stringify(c));
  }
  // One pending sector used to score 85 (Healthy); it is now 84 (Caution). More sectors still lower it further.
  assert.equal(driveVerdict.healthPct(driveCase({ pending: 1 }).dr, driveVerdict.attrMap(driveCase({ pending: 1 }).dr)), 84);
  assert.equal(driveVerdict.healthPct(driveCase({ offUnc: 1 }).dr, driveVerdict.attrMap(driveCase({ offUnc: 1 }).dr)), 82);
  assert.equal(driveVerdict.healthPct(driveCase({ pending: 8 }).dr, driveVerdict.attrMap(driveCase({ pending: 8 }).dr)), 64);
  // NVMe: any media error is never Healthy either.
  const nvme = (mediaErrors) => ({ model: 'Example NVMe 512GB', busType: 'NVMe', health: 'Healthy', wearPct: 0, nvme: { mediaErrors, percentUsed: 0, availableSpare: 100, criticalWarning: 0 } });
  for (const n of [1, 2, 30]) {
    const pct = driveVerdict.healthPct(nvme(n), {});
    assert.ok(pct <= 84, 'NVMe with ' + n + ' media errors scored ' + pct);
    assert.notEqual(driveVerdict.bandLabel(pct), 'Healthy');
  }
  // The helper the scanner calls gives the same answer as the full reading.
  for (const c of [{ pending: 1 }, { pending: 12, offUnc: 3, realloc: 40 }, { repUnc: 2, wear: 5 }, { health: 'Warning' }, {}]) {
    const { dr } = driveCase(c);
    const g = driveVerdict.gradeFacts({ health: c.health || 'Healthy', wearPct: c.wear || 0, reallocated: c.realloc || 0, pending: c.pending || 0, offlineUncorrectable: c.offUnc || 0, reportedUncorrectable: c.repUnc || 0 });
    assert.equal(g.pct, driveVerdict.healthPct(dr, driveVerdict.attrMap(dr)), JSON.stringify(c));
    assert.equal(g.label, driveVerdict.bandLabel(g.pct));
    assert.equal(g.state, driveVerdict.stateOf(g.pct).state);
  }
});

test('Windows "Warning" drive health: Failing in Drive Health, critical in the scanner, the failing warning in Boot repair', () => {
  for (const health of ['Warning', 'Unhealthy']) {
    const { dr, d } = driveCase({ health });
    const pct = driveVerdict.healthPct(dr, driveVerdict.attrMap(dr));
    assert.equal(driveVerdict.bandLabel(pct), 'Failing', health);
    const f = ev(d).findings.find((x) => /^Drive health: Example HDD 1TB/.test(x.title));
    assert.equal(f.severity, 'critical', health);
    assert.match(f.summary, /grades a drive Windows reports this way as Failing/, health);
    assert.match(bootRules.healthWarning(driveVerdict.stateOf(pct)), /^This drive is failing \(40% health left\)\. Copy the customer's data off first/, health);
  }
});

test('Boot repair: the Caution warning has the agreed words, and the failing words are unchanged', () => {
  assert.equal(bootRules.healthWarning({ state: 'worn', pct: 84 }),
    'This drive is graded Caution (84% health left). Copy the customer\'s data off first: a boot repair writes to the drive, and a drive with bad sectors or heavy wear can fail partway.');
  assert.equal(bootRules.healthWarning({ state: 'worn', pct: -1 }),
    'This drive is graded Caution. Copy the customer\'s data off first: a boot repair writes to the drive, and a drive with bad sectors or heavy wear can fail partway.');
  assert.equal(bootRules.healthConfirm({ state: 'worn', pct: 60 }), 'Warning: this drive is graded Caution (60% health left). Copy the customer\'s data off first.');
  assert.equal(bootRules.healthConfirm({ state: 'worn' }), 'Warning: this drive is graded Caution. Copy the customer\'s data off first.');
  assert.equal(bootRules.healthWarning({ state: 'failing', pct: 40 }),
    'This drive is failing (40% health left). Copy the customer\'s data off first: a boot repair writes to the drive and could fail partway on a failing drive.');
  assert.equal(bootRules.healthWarning({ state: 'failing', pct: -1 }),
    'Windows reports this drive as failing. Copy the customer\'s data off first: a boot repair writes to the drive and could fail partway on a failing drive.');
  assert.equal(bootRules.healthConfirm({ state: 'failing', pct: 40 }), 'Warning: this drive is failing (40% health left). Copy the customer\'s data off first.');
  for (const h of [{ state: 'ok', pct: 95 }, { state: 'unknown', pct: -1 }, null, {}]) {
    assert.equal(bootRules.healthWarning(h), '');
    assert.equal(bootRules.healthConfirm(h), '');
  }
});
