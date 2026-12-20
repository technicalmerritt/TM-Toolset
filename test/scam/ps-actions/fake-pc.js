'use strict';

// Scam recovery: the fake PC that act.ps1 is run against, and the targets
// main would build for it. TEST CODE, never shipped.
//
// Everything here is synthetic: Sam Carter, DESKTOP-7Q2K, .example domains
// and 203.0.113.x (a documentation range). Nothing is a real customer.
//
// basePc() is a PC after a remote-access scam: the tool running and set to
// start, its uninstall entry, Windows Update paused, Task Manager blocked, a
// proxy, Remote Desktop on, a hosts line, a port forward, a Defender
// exclusion, a firewall rule and a hidden "Support" account. Each action's
// case starts from it (with the tweaks in CASE_PC) and says how to make the
// PC change between the re-check and the change, and how to make the change
// fail half-way.

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const A = require(path.join(ROOT, 'src', 'main', 'scam', 'actions-schema.js'));
const X = require(path.join(ROOT, 'test', 'scam', 'fixtures', 'stage2-samples.js'));

const { SID, OTHER_SID, PROFILE, SAMPLE, clone, d } = X;
const DOM = SID.replace(/-\d+$/, '');
const JOB = 'scam-20261220T101500Z-3fa9c2d1';
const OLD_JOB = 'scam-20261101T090000Z-0badc0de';
const NOW = '2026-12-20T10:20:00.000Z';
const TOOL = PROFILE + '\\Downloads\\Supremo.exe';
// sids: the job's chosen account, which main now always sends (fix-and-join
// change, review ADV2-05) so act.ps1 refuses to switch it off on its own.
const PROTECT = { appRoots: ['E:\\TM Toolset'], pids: [4321], paths: ['C:\\Program Files\\RepairTech\\Syncro'], sids: [SID] };
const GUID = '{0A1B2C3D-1111-4222-8333-444455556666}';
const SVC_EXE = 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe';
const LNK = PROFILE + '\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Helper.lnk';
const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const RUN_KEY = 'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const UNINSTALL = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\';
const POLICY_SYSTEM = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const INET = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const FW = '{11112222-3333-4444-5555-666677778888}';
const OWN_UNINST = 'C:\\Program Files\\Helper Desk\\unins000.exe';
const OWN_GUID = 'HelperDesk_is1';
const QOLD = ['q-00000000000000a1', 'q-00000000000000a2'];

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const bytes = (s) => Buffer.from(s, 'utf8');
const fileOf = (p, content, over) => {
  const b = Buffer.isBuffer(content) ? content : bytes(content);
  return Object.assign({ path: p, dir: false, reparse: false, unreadable: false, size: b.length, created: '2026-12-10T14:03:00.000Z', modified: '2026-12-10T14:03:05.000Z', b64: b.toString('base64'), sha256: sha(b), sddl: 'O:S-1-5-21-1111111111-2222222222-3333333333-1001G:S-1-5-21-1111111111-2222222222-3333333333-513D:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-1111111111-2222222222-3333333333-1001)', zone: null }, over);
};
const TOOL_BYTES = bytes('MZ synthetic stand-in for a remote access tool, not a real program');
const HOSTS_LINES = [
  '# Copyright (c) 1993-2009 Microsoft Corp.', '#', '# This is a sample HOSTS file used by Microsoft TCP/IP for Windows.', '#',
  '# localhost name resolution is handled within DNS itself.', '#\t127.0.0.1       localhost', '#\t::1             localhost',
  '203.0.113.9 www.bank.example', '192.168.1.20 nas.home.example',
];
const HOSTS_TEXT = HOSTS_LINES.join('\r\n') + '\r\n';
const HOSTS_LINE = 8;

const reg = (kind, data) => ({ kind, data });

function basePc() {
  const files = {};
  const add = (f) => { files[f.path.toLowerCase()] = f; };
  // Folders that stay when the file in them is moved away.
  for (const dir of [PROFILE + '\\Downloads', LNK.slice(0, LNK.lastIndexOf('\\'))]) add({ path: dir, dir: true, reparse: false, sddl: 'O:BAD:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)' });
  add(fileOf(TOOL, TOOL_BYTES, { zone: '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://download.example/Supremo.exe' }));
  add(fileOf(SVC_EXE, 'MZ synthetic service'));
  add(fileOf(LNK, 'L synthetic shortcut', { created: '2026-12-10T14:06:40.000Z', modified: '2026-12-10T14:06:40.000Z', lnk: { target: TOOL, arguments: '' } }));
  add(fileOf(HOSTS, HOSTS_TEXT, { created: '2019-12-07T09:12:00.000Z', modified: '2026-12-10T14:18:00.000Z' }));
  add(fileOf(OWN_UNINST, 'MZ synthetic uninstaller'));
  // Two quarantined files from an earlier job, past their 30 days.
  const qdir = 'C:\\ProgramData\\TM Toolset\\Quarantine\\' + OLD_JOB;
  add({ path: qdir, dir: true, reparse: false, sddl: 'O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)' });
  for (const q of QOLD) {
    const rec = { v: 1, quarantineId: q, jobId: OLD_JOB, seq: 3, originalPath: PROFILE + '\\Downloads\\old-' + q + '.exe', sizeBytes: 10, sha256: sha(bytes('0123456789')), createdUtc: '2026-11-01T08:00:00.000Z', modifiedUtc: '2026-11-01T08:00:00.000Z', sddl: null, zoneText: null, quarantinedAtUtc: '2026-11-01T09:10:00.000Z', keepUntilUtc: A.keepUntil('2026-11-01T09:10:00.000Z') };
    add(fileOf(qdir + '\\' + q + '.json', JSON.stringify(rec)));
    add(fileOf(qdir + '\\' + q + '.tmq', '0123456789'));
  }
  return {
    now: NOW, isAdmin: true, wow64: false, currentSid: SID,
    reg: {
      ['HKLM\\SYSTEM\\CurrentControlSet\\Services\\SupremoService']: { ImagePath: reg('ExpandString', '"' + SVC_EXE + '" -service'), Start: reg('DWord', 2), Type: reg('DWord', 16) },
      [UNINSTALL + GUID]: { DisplayName: reg('String', 'Remote Helper'), UninstallString: reg('ExpandString', 'MsiExec.exe /X' + GUID) },
      [UNINSTALL + OWN_GUID]: { DisplayName: reg('String', 'Helper Desk'), UninstallString: reg('String', '"' + OWN_UNINST + '" /SILENT') },
      ['HKLM\\SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings']: { PauseUpdatesExpiryTime: reg('String', '2027-01-24T10:00:00Z'), ActiveHoursStart: reg('DWord', 8) },
      ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU']: { NoAutoUpdate: reg('DWord', 1) },
      ['HKU\\' + SID + '\\' + POLICY_SYSTEM]: { DisableTaskMgr: reg('DWord', 1), DisableRegistryTools: reg('DWord', 1) },
      ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server']: { fDenyTSConnections: reg('DWord', 0) },
      ['HKU\\' + SID + '\\' + INET]: { ProxyEnable: reg('DWord', 1), ProxyServer: reg('String', '203.0.113.7:8080') },
      [RUN_KEY]: { Supremo: reg('String', '"' + TOOL + '" -silent'), OneDrive: reg('String', '"C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe" /background') },
      ['HKLM\\SYSTEM\\CurrentControlSet\\Services\\PortProxy\\v4tov4\\tcp']: { '0.0.0.0/3389': reg('String', '203.0.113.7/443') },
      ['HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters']: { DataBasePath: reg('ExpandString', '%SystemRoot%\\System32\\drivers\\etc') },
    },
    procs: [
      { pid: 5120, name: 'Supremo.exe', path: TOOL, startUtc: '2026-12-10T14:05:00.000Z' },
      { pid: 2260, name: 'SupremoService.exe', path: SVC_EXE, startUtc: '2026-12-10T14:04:00.000Z' },
      { pid: 4321, name: 'TM Toolset.exe', path: 'E:\\TM Toolset\\TM Toolset.exe', startUtc: '2026-12-20T10:00:00.000Z' },
    ],
    services: { SupremoService: { state: 'running', pid: 2260 } },
    adapters: { 'Wi-Fi': true, Ethernet: true, 'Bluetooth Network Connection': false },
    msi: [GUID], msiExit: 0,
    programs: { [OWN_UNINST.toLowerCase()]: { exitCode: 0, removes: [UNINSTALL + OWN_GUID], timedOut: false } },
    sigs: { [OWN_UNINST.toLowerCase()]: { status: 'Valid', subject: 'CN=Helper Desk Ltd, O=Helper Desk Ltd, C=GB', isOsBinary: false } },
    files,
    drives: { 'C:': { fixed: true }, 'E:': { fixed: false } },
    mp: { path: [PROFILE + '\\Downloads', 'D:\\Games'], process: [], extension: [], ip: [] },
    tasks: { '\\Helper\\Keep Alive': { enabled: true, commands: [TOOL + ' -silent'] } },
    firewall: { [FW]: { enabled: true, program: TOOL } },
    users: { [SID]: { name: 'Sam Carter', enabled: true }, [OTHER_SID]: { name: 'Support', enabled: true }, [DOM + '-500']: { name: 'Administrator', enabled: false } },
    admins: [DOM + '-500', SID, OTHER_SID],
  };
}

// The first-stage rows each action's target is built from (as in actions-schema.test.js).
const FACTS = { company: 'Nanosystems S.r.l.', product: 'Supremo', description: 'Supremo Remote Desktop', originalFilename: 'Supremo.exe', fileVersion: '4.11.0', sigStatus: 'Valid', signerName: 'Nanosystems S.r.l.', signerSubject: 'CN=Nanosystems S.r.l., O=Nanosystems S.r.l., C=IT', isOsBinary: false };
const setting = (settingId, scope, over) => Object.assign({ settingId, scope, present: true, valueKind: 'dword', number: 1, text: null, textCut: false, dates: [] }, over);
const ROW = {
  process: Object.assign({ pid: 5120, name: 'Supremo.exe', path: TOOL, sessionId: 1, ownerSid: SID }, FACTS, { dates: [d('2026-12-10T14:05:00.000Z', 'process-start')] }),
  liveService: { name: 'SupremoService', displayName: 'Supremo Service', pid: 2260, startMode: 'auto', account: 'LocalSystem', exePath: SVC_EXE },
  network: { interfaceAlias: 'Wi-Fi', media: 'wifi', connectivity: 'internet' },
  uninstall: { hive: 'HKLM64', keyName: GUID, displayName: 'Remote Helper', publisher: null, displayVersion: '1.2.0', installLocation: null, uninstallString: 'MsiExec.exe /X' + GUID, systemComponent: false, dates: [] },
  ownUninstall: { hive: 'HKLM64', keyName: OWN_GUID, displayName: 'Helper Desk', publisher: 'Helper Desk Ltd', displayVersion: '2.0', installLocation: null, uninstallString: '"' + OWN_UNINST + '" /SILENT', systemComponent: false, dates: [] },
  file: Object.assign({ path: TOOL, origins: ['process'], exists: true, cloudOnly: false, sizeBytes: TOOL_BYTES.length }, FACTS, { zoneText: null, dates: [d('2026-12-10T14:03:00.000Z', 'file-created'), d('2026-12-10T14:03:05.000Z', 'file-modified')] }),
  runKey: { kind: 'run-key', scope: 'profile', location: RUN_KEY, name: 'Supremo', command: '"' + TOOL + '" -silent', exePath: TOOL, exeExists: false, enabled: true, dates: [] },
  shortcut: { kind: 'startup-folder', scope: 'profile', location: LNK, name: 'Helper.lnk', command: '"' + TOOL + '"', exePath: TOOL, exeExists: false, enabled: true, dates: [] },
  task: { kind: 'scheduled-task', scope: 'machine', location: '\\Helper\\Keep Alive', name: 'Keep Alive', command: TOOL + ' -silent', exePath: TOOL, exeExists: true, enabled: true, dates: [] },
  service: { name: 'SupremoService', displayName: 'Supremo Service', state: 'running', startMode: 'auto', account: 'LocalSystem', imagePath: '"' + SVC_EXE + '" -service', exePath: SVC_EXE, exeExists: true, dates: [] },
  firewall: { ruleId: FW, name: 'Supremo', action: 'allow', direction: 'in', active: true, appPath: TOOL, appExists: true, queryUser: false, dates: [] },
};
const ROWS = {
  'stop-process': [['quick.processes', ROW.process]],
  'stop-service': [['quick.services', ROW.liveService]],
  'disconnect-network': [['quick.online', ROW.network], ['quick.online', Object.assign({}, ROW.network, { interfaceAlias: 'Ethernet', media: 'wired' })]],
  'remove-program': [['remote.uninstall', ROW.uninstall]],
  'quarantine-file': [['remote.files', ROW.file]],
  'remove-defender-exclusion': [['settings.exclusions', SAMPLE.defenderExclusion]],
  'resume-windows-update': [['settings.update', setting('update.pause-expiry', 'machine', { valueKind: 'string', number: null, text: '2027-01-24T10:00:00Z' })], ['settings.update', setting('update.policy-no-auto-update', 'machine')]],
  'remove-lockin-policy': [['settings.lockin', setting('lockin.task-manager', 'profile')], ['settings.lockin', setting('lockin.registry-editor', 'profile')]],
  'switch-off-remote-desktop': [['settings.remote', setting('rdp.deny-connections', 'machine', { number: 0 })]],
  'remove-proxy': [['accounts.proxy', setting('proxy.enable', 'profile')], ['accounts.proxy', setting('proxy.server', 'profile', { valueKind: 'string', number: null, text: '203.0.113.7:8080' })]],
  'remove-startup-entry': [['remote.autoruns', ROW.runKey]],
  'remove-startup-shortcut': [['remote.autoruns', ROW.shortcut]],
  'disable-scheduled-task': [['remote.autoruns', ROW.task]],
  'disable-service': [['remote.services', ROW.service]],
  'remove-hosts-line': [['accounts.hosts', Object.assign(clone(SAMPLE.hostsLine), { lineNumber: HOSTS_LINE })]],
  'remove-port-proxy': [['accounts.portproxy', SAMPLE.portProxy]],
  'disable-firewall-rule': [['newprog.firewall', ROW.firewall]],
  'disable-account': [['accounts.local', SAMPLE.account]],
};
const CTX = { 'remove-program': { identity: 'weak', owner: 'unknown' } };

function targetFor(actionId, rows, ctx) {
  if (actionId === 'delete-expired-quarantine') return { quarantineIds: QOLD.slice() };
  const list = (rows || ROWS[actionId]).map(([checkId, row]) => ({ checkId, row: clone(row) }));
  const r = A.buildTarget(actionId, list, Object.assign({ profileSid: SID, protect: PROTECT }, CTX[actionId], ctx));
  if (!r.ok) throw new Error(actionId + ': ' + r.error);
  return r.target;
}

let counter = 0;
const requestId = () => (++counter).toString(16).padStart(16, '0');
function request(actionId, mode, target, expect, restore, over) {
  return Object.assign({ schema: 1, mode, requestId: requestId(), jobId: JOB, seq: 5, actionId: mode === 'put-back' ? actionId : actionId, target, expect: expect === undefined ? null : expect, restore: restore === undefined ? null : restore, protect: PROTECT }, over);
}

// Runs a batch of cases through harness.ps1 in one PowerShell process.
// case: { name, request | requestText, state, faults }
function runBatch(pwsh, script, cases) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-act-'));
  try {
    const inFile = path.join(dir, 'cases.json');
    const outFile = path.join(dir, 'out.json');
    fs.writeFileSync(inFile, JSON.stringify(cases.map((c) => ({ name: c.name, requestText: c.requestText !== undefined ? c.requestText : JSON.stringify(c.request), state: c.state, faults: c.faults || [] }))));
    const r = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'harness.ps1'), '-Script', script, '-Cases', inFile, '-Out', outFile], {
      encoding: 'utf8', timeout: 600000, env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }),
    });
    if (r.status !== 0 || !fs.existsSync(outFile)) throw new Error('harness failed: ' + r.status + '\n' + r.stdout + '\n' + r.stderr);
    const out = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return { hostStdout: r.stdout, hostStderr: r.stderr, results: Object.fromEntries(out.map((o) => {
      let result = null;
      const a = o.stdout.indexOf('{'); const b = o.stdout.lastIndexOf('}');
      if (a >= 0 && b > a) { try { result = JSON.parse(o.stdout.slice(a, b + 1)); } catch (e) { result = null; } }
      return [o.name, Object.assign(o, { result })];
    })) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runClm(pwsh, script, requestText) {
  return spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'harness.ps1'), '-Script', script, '-Clm'], {
    encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', TM_SCAM_ACTION: requestText }),
  });
}

module.exports = {
  A, X, SID, OTHER_SID, DOM, PROFILE, JOB, OLD_JOB, NOW, TOOL, TOOL_BYTES, PROTECT, GUID, SVC_EXE, LNK, HOSTS, HOSTS_TEXT, HOSTS_LINES, HOSTS_LINE,
  RUN_KEY, UNINSTALL, POLICY_SYSTEM, INET, FW, OWN_UNINST, OWN_GUID, QOLD, ROW, ROWS, sha, bytes, fileOf, basePc, targetFor, request, runBatch, runClm, clone,
};
