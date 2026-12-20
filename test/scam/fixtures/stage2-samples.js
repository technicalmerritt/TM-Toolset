'use strict';

// One believable row for every second-stage row shape, and whole sound
// results for the two second-stage collectors. Shared by the tests of the
// contract, the collectors, the judgement and the fix actions, so they all
// mean the same thing by "a sound row".
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, invented IDs,
// .example names and the 203.0.113.x addresses kept for documentation. This
// repository is public.

const S = require('../../../src/main/scam/schema.js');

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OTHER_SID = 'S-1-5-21-1111111111-2222222222-3333333333-1003';
const PROFILE = 'C:\\Users\\Sam Carter';
const T0 = '2026-12-09T00:00:00Z';

const clone = (o) => JSON.parse(JSON.stringify(o));
const d = (utc, source) => ({ utc, source });

const SAMPLE = {
  windows: {
    productName: 'Windows 10 Home', editionId: 'Core', displayVersion: '25H2', build: 26200, updateRevision: 7462, installationType: 'Client',
    sMode: false, smartAppControl: 'off', esuEligibility: null, dates: [d('2026-06-01T09:00:00Z', 'reg-key-lastwrite')],
  },
  defender: {
    statusRead: true, serviceEnabled: true, antivirusEnabled: true, realTimeProtection: false, behaviourMonitor: true, downloadScanning: true,
    tamperProtection: false, runningMode: 'Normal', signatureAgeDays: 1, prefRealTimeOff: true, prefUnwantedAppBlocking: 0,
    policyDisableAntiSpyware: null, policyRealTimeOff: null, policyHideExclusions: null,
  },
  defenderEvent: {
    eventId: 5007, oldValue: null, newValue: 'HKLM\\SOFTWARE\\Microsoft\\Windows Defender\\Exclusions\\Paths\\' + PROFILE + '\\Downloads = 0x0',
    dates: [d('2026-12-10T14:09:30Z', 'event-time')],
  },
  defenderExclusion: { kind: 'path', source: 'preference', value: PROFILE + '\\Downloads', dates: [d('2026-12-10T14:09:30Z', 'reg-key-lastwrite')] },
  securityProduct: {
    displayName: 'Emsisoft Anti-Malware', instanceGuid: '{0A1B2C3D-0000-4000-8000-000000000002}', productState: 266240,
    productExe: 'C:\\Program Files\\Emsisoft Anti-Malware\\a2start.exe', reportingExe: 'C:\\Program Files\\Emsisoft Anti-Malware\\a2service.exe',
  },
  securityProductHistory: { productName: 'Emsisoft Anti-Malware', events: 42, dates: [d('2026-03-01T08:00:00Z', 'event-time'), d('2026-12-10T14:20:00Z', 'event-time')] },
  firewallProfile: { profile: 'private', enabled: false, inbound: 'block', outbound: 'allow', dates: [d('2026-12-10T14:10:05Z', 'reg-key-lastwrite')] },
  serviceState: { name: 'wuauserv', installed: true, state: 'stopped', startMode: 'disabled', delayedStart: false, dates: [d('2026-12-10T14:11:00Z', 'event-time')] },
  setting: { settingId: 'lockin.task-manager', scope: 'profile', present: true, valueKind: 'dword', number: 1, text: null, textCut: false, dates: [d('2026-12-10T14:12:00Z', 'reg-key-lastwrite')] },
  blockedTool: {
    kind: 'ifeo-debugger', scope: 'machine', location: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe',
    target: 'taskmgr.exe', command: 'C:\\Windows\\System32\\systray.exe', dates: [d('2026-12-10T14:12:30Z', 'reg-key-lastwrite')],
  },
  boot: { safeBoot: null, safeBootAlternateShell: null, recoveryEnabled: false, bootStatusPolicy: 'IgnoreAllFailures', testSigning: null, integrityChecksOff: null, recoveryEnvironment: true },
  safeBootEntry: { mode: 'network', name: 'SupremoService', kind: 'Service', dates: [d('2026-12-10T14:06:10Z', 'reg-key-lastwrite')] },
  encryption: { mountPoint: 'C:', volumeType: 'OperatingSystem', volumeStatus: 'FullyDecrypted', protectionOn: false, locked: false, encryptedPercent: 0, protectorTypes: [] },
  device: { kind: 'disabled', instanceId: 'PCI\\VEN_8086&DEV_0000&SUBSYS_00000000&REV_00\\3&11583659&0&A0', name: 'Example Wireless Adapter', deviceClass: 'Net', problemCode: 22, dates: [] },
  recycled: {
    drive: 'C:', recordName: '$IA1B2C3.docx', originalPath: PROFILE + '\\Documents\\Letters\\Bank letter.docx', sizeBytes: 18432, isFolder: false, contentThere: true,
    dates: [d('2026-12-10T14:31:00Z', 'recycle-deleted'), d('2026-12-10T14:31:00Z', 'file-created')],
  },
  account: {
    sid: OTHER_SID, name: 'Support', accountExists: true, enabled: true, source: 'local', passwordRequired: true, hiddenFromSignIn: true,
    hasProfile: false, profilePath: null, isChosen: false, isRunningAs: false, dates: [d('2026-12-10T14:15:00Z', 'password-set')],
  },
  groupMember: { groupSid: 'S-1-5-32-544', memberSid: OTHER_SID, memberName: 'DESKTOP-7Q2K\\Support', memberKind: 'user', resolved: true },
  auditSetting: { subcategory: '{0CCE9215-69AE-11D9-BED3-505054503030}', settingValue: 3 },
  accountEvent: {
    eventId: 4720, targetSid: OTHER_SID, targetName: 'Support', subjectSid: SID, subjectName: 'Sam Carter', groupSid: null, memberSid: null,
    dates: [d('2026-12-10T14:14:50Z', 'event-time')],
  },
  signIn: {
    eventId: 4624, logonType: 10, targetSid: OTHER_SID, targetName: 'Support', address: '203.0.113.7', workstation: 'WIN-EXAMPLE01',
    processName: 'C:\\Windows\\System32\\svchost.exe', elevated: true, dates: [d('2026-12-10T14:40:00Z', 'event-time')],
  },
  remoteSignIn: { log: 'rcm', eventId: 1149, user: 'Support', address: '203.0.113.7', sessionId: null, dates: [d('2026-12-10T14:39:58Z', 'event-time')] },
  logCleared: { log: 'security', eventId: 1102, clearedLog: null, subjectSid: SID, subjectName: 'Sam Carter', dates: [d('2026-12-10T15:45:00Z', 'event-time')] },
  hostsLine: {
    path: 'C:\\Windows\\System32\\drivers\\etc\\hosts', defaultPath: true, lineNumber: 23, address: '203.0.113.9', names: ['www.bank.example'],
    raw: '203.0.113.9 www.bank.example', dates: [d('2019-12-07T09:12:00Z', 'file-created'), d('2026-12-10T14:18:00Z', 'file-modified')],
  },
  dnsServer: {
    interfaceGuid: '{0A1B2C3D-0000-4000-8000-000000000003}', interfaceAlias: 'Wi-Fi', family: 'ipv4', staticServers: ['203.0.113.53'], dhcpServers: ['192.168.1.1'],
    dates: [d('2026-12-10T14:19:00Z', 'reg-key-lastwrite')],
  },
  portProxy: { kind: 'v4tov4', listen: '0.0.0.0/3389', connect: '203.0.113.7/443', dates: [d('2026-12-10T14:19:30Z', 'reg-key-lastwrite')] },
  browserExtension: {
    browser: 'chrome', browserProfile: 'Default', extensionId: 'abcdefghijklmnopabcdefghijklmnop', name: 'Bank Helper', version: '1.0.0', manifestVersion: 3,
    permissions: ['tabs', '<all_urls>'], forcedByPolicy: false, installLocation: 4, outsidePath: PROFILE + '\\Downloads\\helper', enabled: true,
    dates: [d('2026-12-10T14:22:00Z', 'folder-created'), d('2026-12-10T14:22:05Z', 'extension-installed')],
  },
};

/** A setting row for a value that is not there. */
const absent = (settingId, scope) => ({ settingId, scope, present: false, valueKind: null, number: null, text: null, textCut: false, dates: [] });

/**
 * A sound set of rows for one second-stage check: every setting (all absent)
 * for a settings check, the whole fixed set for the firewall and the watched
 * services, otherwise the one sample row.
 */
function sampleRows(checkId) {
  const def = S.CHECKS[checkId];
  if (def.row === 'setting') return S.settingsTable(def.collector).filter((e) => e.check === checkId).map((e) => absent(e.id, e.scope));
  if (def.row === 'firewallProfile') return ['domain', 'private', 'public'].map((profile) => Object.assign(clone(SAMPLE.firewallProfile), { profile }));
  if (def.row === 'serviceState') return Object.keys(S.WATCHED_SERVICES).map((name) => Object.assign(clone(SAMPLE.serviceState), { name }));
  return [clone(SAMPLE[def.row])];
}

const okCheck = (id, rows) => ({ id, status: 'ok', rows: rows || sampleRows(id), coverageFrom: null, ms: 12, error: null });
const emptyCheck = (id) => ({ id, status: 'empty', rows: [], coverageFrom: null, ms: 3, error: null });

/** A whole sound result from collect-settings.ps1 or collect-accounts.ps1. */
function goodOutput(collector) {
  return {
    schema: S.SCHEMA_VERSION,
    collector,
    collectorVersion: '1.0.0',
    generatedAtUtc: '2026-12-20T10:15:00Z',
    input: { sinceUtc: T0, profileSid: SID, mode: 'scan', toolNameGiven: false },
    host: {
      computerName: 'DESKTOP-7Q2K', isAdmin: true, languageMode: 'FullLanguage', psVersion: '5.1.26100.1', processArch: 'AMD64', osArch: 'AMD64',
      pointerSize: 8, osBuild: 26200, lastBootUtc: '2026-12-19T08:00:00Z', utcOffsetMinutes: 0,
    },
    profile: { sid: SID, path: PROFILE, pathExists: true, hiveLoaded: true },
    checks: S.COLLECTORS[collector].checks.map((id) => okCheck(id)),
  };
}

module.exports = { SID, OTHER_SID, PROFILE, T0, SAMPLE, clone, d, absent, sampleRows, okCheck, emptyCheck, goodOutput };
