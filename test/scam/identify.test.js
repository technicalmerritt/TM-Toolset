'use strict';

// Tests for src/main/scam/identify.js and the tool list rmm-db.json.
// Run with: node --test test/scam/
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, Northwind Example Ltd,
// invented IDs. This repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../../src/main/scam/schema.js');
const I = require('../../src/main/scam/identify.js');

const DB_PATH = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'rmm-db.json');
const db = require(DB_PATH);
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
const FILES = fixture('identify-files.json');
const ENTRIES = fixture('identify-entries.json');
const TYPED = fixture('identify-typed.json');

const tool = (id) => db.tools.find((t) => t.id === id);
const file = (name) => { const c = FILES.cases.find((x) => x.case === name); assert.ok(c, 'no fixture case called ' + name); return c.row; };

// Compares a result with a fixture's `expect`. `has` / `hasNot` are reasons.
function expectResult(r, expect, label) {
  for (const [k, v] of Object.entries(expect)) {
    if (k === 'has') { for (const reason of v) assert.ok(r.reasons.includes(reason), label + ': reasons should include ' + reason + ', got ' + r.reasons.join(', ')); continue; }
    if (k === 'hasNot') { for (const reason of v) assert.ok(!r.reasons.includes(reason), label + ': reasons should not include ' + reason); continue; }
    if (k === 'wording') { assert.equal(I.wording(r), v, label + ': wording'); continue; }
    assert.deepEqual(r[k], v, label + ': ' + k);
  }
  if (expect.tool === null) {
    assert.equal(r.level, null, label + ': no match has no level');
    assert.equal(r.finding, false, label + ': no match is not a finding');
    assert.deepEqual(r.reasons, [], label + ': no match has no reasons');
  } else {
    assert.ok(S.IDENTITY_LEVELS.includes(r.level), label + ': level is one of the four');
    for (const reason of r.reasons) assert.ok(Object.prototype.hasOwnProperty.call(I.REASONS, reason), label + ': unknown reason ' + reason);
  }
}

// ---------------------------------------------------------------------------
// The tool list
// ---------------------------------------------------------------------------

test('the tool list is sound', () => {
  assert.deepEqual(I.checkDb(db), []);
});

test('the tool list is plain ASCII, compact, dated and credits its source', () => {
  const text = fs.readFileSync(DB_PATH, 'utf8');
  assert.ok(!/[^\x00-\x7f]/.test(text), 'rmm-db.json must be ASCII only (other scripts as \\u escapes)');
  assert.ok(text.length < 100000, 'rmm-db.json should stay under 100 KB; it is ' + text.length + ' bytes');
  assert.match(db.dated, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(db.source, /LOLRMM/);
  assert.match(db.source, /Apache-2\.0/);
  const notice = fs.readFileSync(path.join(path.dirname(DB_PATH), 'NOTICE-lolrmm.txt'), 'utf8');
  assert.match(notice, /LOLRMM/);
  assert.match(notice, /Apache License, Version 2\.0/);
  assert.match(notice, /github\.com\/magicsword-io\/LOLRMM/);
  assert.ok(!/[^\x00-\x7f]/.test(notice), 'the notice must be ASCII only');
});

// The numbers a screen may show ("N remote-control programs checked") come
// from countTools(), never from a typed-in figure. They are pinned here so a
// change to the list cannot move them without someone seeing this test fail.
//
// The reviewed draft had 189 in tiers 1 to 3 and 101 in tier 4 (290). The hand
// pass changed that to 180 and 101 (281), and the review took out one more
// tier 4 entry (280): RDPView, whose only identifier was DameWare's service
// file name (dwrcs.exe), so it could never match anything but DameWare:
//   merged   ConnectWise -> ScreenConnect; Access Remote PC -> RemotePC
//   dropped  Overlord, SmartCode Web VNC, Naverisk, DeskDay (tiers 1 to 3) and
//            Mocha VNC Lite, Free Ping Tool, MultCloud (tier 4): nothing safe
//            to match on
//   moved    AliWangWang, QQ and NateOn from tier 2 to tier 4 (chat apps);
//            RES Automation Manager from tier 2 to tier 3
test('tier counts are pinned so the number on screen cannot drift silently', () => {
  assert.deepEqual(I.countTools(db), { total: 280, remoteControl: 180, context: 100, byTier: { 1: 67, 2: 49, 3: 64, 4: 100 } });
  assert.equal(tool('rdpview'), undefined);
  assert.equal(db.tools.filter((t) => S.TIERS[t.tier].remoteControl).length, 180);
  for (const gone of ['overlord', 'connectwise', 'access-remote-pc', 'smartcode-web-vnc', 'naverisk', 'deskday']) assert.equal(tool(gone), undefined, gone + ' should not be in the list');
  for (const chat of ['aliwangwang', 'qq', 'nateon']) assert.equal(tool(chat).tier, 4, chat + ' is context only');
});

test('every tool whose logs the collectors read is on the list, in tier 1', () => {
  for (const id of S.TOOLLOG_TOOLS) {
    assert.ok(tool(id), id + ' is missing from the list');
    assert.equal(tool(id).tier, 1, id);
  }
});

test('the hand-written entries the review asked for are there', () => {
  assert.equal(tool('deskin').tier, 1);
  assert.ok(tool('supremo').services.includes('SupremoAgent'), 'Supremo 5 agent service');
  assert.ok(tool('supremo').exe.includes('supremoagent.exe'));
  assert.ok(tool('datto-rmm').aliases.includes('CentraStage'));
  assert.equal(tool('datto-rmm').tier, 3);
  assert.equal(tool('microsoft-remote-help').tier, 2);
  assert.ok(tool('teamviewer').exe.includes('teamviewerqs.exe'), 'TeamViewer QuickSupport');
  for (const id of ['tsplus-remote-support', 'raylink-avica', 'airdroid']) assert.ok(S.TIERS[tool(id).tier].remoteControl, id);
  assert.deepEqual(tool('windows-remote-assistance').exe, ['msra.exe']);
  for (const id of ['windows-remote-assistance', 'zoom', 'microsoft-teams', 'google-meet', 'whatsapp']) assert.equal(tool(id).tier, 4, id + ' is context only');
});

test('LOLRMM traps are not in the list as names that match', () => {
  const generic = new Set(db.genericExe);
  for (const n of ['svchost.exe', 'dwm.exe', 'setup.exe', 'agent.exe', 'connect.exe', 'installer.exe', 'putty.exe']) assert.ok(generic.has(n), n + ' should be on the generic list');
  for (const t of db.tools) {
    for (const n of t.exe || []) assert.ok(!generic.has(n), t.id + ' lists the generic name ' + n);
    for (const n of ['svchost.exe', 'dwm.exe', 'iperius.exe', 'hypersnap.exe', 'sysdiag.exe']) assert.ok(!(t.exeWeak || []).includes(n), t.id + ' still carries ' + n);
  }
  assert.ok(!tool('atera').exe.includes('syncrosetup.exe'), 'Atera must not claim the Syncro installer');
  assert.ok(!(tool('atera').uninstall || []).some((u) => /splashtop/i.test(u)), 'Atera must not claim Splashtop\'s entry');
  assert.ok(!(tool('atera').services || []).includes('WinRing0_1_2_0'));
  assert.ok(!(tool('komari').services || []).includes('Windows Update Service'));
  assert.ok(!(tool('litemanager').company || []).length, 'no InstallShield company string on LiteManager');
  for (const id of ['megasync', 'winscp', 'tailscale', 'ngrok', 'syncthing', 'nvda']) assert.equal(tool(id).tier, 4, id + ' is context only');
  assert.equal(tool('syncro').tier, 3);
  assert.equal(tool('syncro').ownerCheck, 'syncro');
});

test('signers that also sign other products are not marked as signing one tool', () => {
  const shared = { supremo: 'Nanosystems S.r.l.', 'iperius-remote': 'ENTER S.R.L.', anyviewer: 'AOMEI International Network Limited', radmin: 'Famatech Corp.', 'zoho-assist': 'ZOHO Corporation Private Limited', 'chrome-remote-desktop': 'Google LLC' };
  for (const [id, signer] of Object.entries(shared)) {
    assert.ok(tool(id).signersShared.includes(signer), id + ': ' + signer + ' should need a second fact');
    assert.ok(!(tool(id).signers || []).includes(signer), id);
  }
  // one signer, one owner
  const owner = new Map();
  for (const t of db.tools) for (const s of t.signers || []) {
    const k = I.signerKey(s);
    assert.ok(!owner.has(k) || owner.get(k) === t.id, s + ' is the only-signer of both ' + owner.get(k) + ' and ' + t.id);
    owner.set(k, t.id);
  }
});

test('every tier 1 and tier 2 entry carries the date of the hand pass', () => {
  for (const t of db.tools) if (t.tier <= 2) assert.match(String(t.dated), /^\d{4}-\d{2}-\d{2}$/, t.id + ' has no dated field');
});

test('checkDb catches the mistakes it is there for', () => {
  const bad = JSON.parse(JSON.stringify(db));
  bad.tools.find((t) => t.id === 'anydesk').exe.push('setup.exe');
  bad.tools.find((t) => t.id === 'hoptodesk').signers = ['AnyDesk Software GmbH'];
  bad.tools.find((t) => t.id === 'nvda').tier = 2;
  bad.tools.find((t) => t.id === 'supremo').exeGlob.push('sup*.exe');
  bad.tools.push({ id: 'anydesk', name: 'Copy', tier: 1, kind: 'remote-desktop' });
  bad.tools.push({ id: 'store-only', name: 'Store Only', tier: 4, kind: 'meeting-app', appx: ['Example.StoreOnly'] });
  bad.tools.find((t) => t.id === 'rustdesk').exe.push('anydesk.exe');
  bad.tools.find((t) => t.id === 'rustdesk').signersWeak = ['sha256:not-a-hash'];
  bad.everydayNames = 'Level';
  const problems = I.checkDb(bad).join('\n');
  assert.match(problems, /generic file name in exe \(setup\.exe\)/);
  assert.match(problems, /marked as signing only one tool but is on two/);
  assert.match(problems, /accessibility software must be tier 4/);
  assert.match(problems, /fewer than 6 fixed characters/);
  assert.match(problems, /id is used twice/);
  assert.match(problems, /anydesk: nothing the matcher can find this tool by/);
  assert.match(problems, /store-only: nothing the matcher can find this tool by/, 'appx alone is not read by the matcher yet');
  assert.match(problems, /rustdesk: exe name is also on anydesk \(anydesk\.exe\)/);
  assert.match(problems, /a hashed signer must be "sha256:" and 64 lower-case hex characters/);
  assert.match(problems, /everydayNames: must be a list of text/);
  assert.deepEqual(I.checkDb({}), ['the tool list has no "tools" array']);
});

// ---------------------------------------------------------------------------
// Normalising
// ---------------------------------------------------------------------------

test('signer strings are normalised before they are compared', () => {
  const same = [
    ['Servably Inc.', 'Servably, Inc.'],
    ['ENTER S.R.L.', 'Enter Srl'],
    ['NoMachine S.\u00e0 r.l', 'NoMachine S.a.r.l.'],
    ['DUC FABULOUS CO.,LTD', 'Duc Fabulous Co., Ltd'],
    ['PhaseFive Systems LLC', 'Phase Five Systems LLC'],
    ['  Nanosystems  S.r.l. ', 'NANOSYSTEMS SRL'],
  ];
  for (const [a, b] of same) assert.equal(I.signerKey(a), I.signerKey(b), a + ' = ' + b);
  assert.notEqual(I.signerKey('ConnectWise, LLC'), I.signerKey('ConnectWise, Inc.'));
  assert.equal(I.signerKey('TEKNOPARS B\u0130L\u0130\u015e\u0130M'), 'teknoparsbilisim');
  assert.equal(I.signerKey('\u4e0a\u6d77\u8d1d\u9510'), '\u4e0a\u6d77\u8d1d\u9510', 'letters of other scripts are kept');
  assert.equal(I.signerKey(null), '');
});

test('the signer comes from the simple name, or the CN of the subject', () => {
  assert.equal(I.signerOf({ signerName: 'AnyDesk Software GmbH', signerSubject: 'CN=Other' }), 'AnyDesk Software GmbH');
  assert.equal(I.signerOf({ signerName: null, signerSubject: 'CN="Servably, Inc.", O="Servably, Inc.", C=US' }), 'Servably, Inc.');
  assert.equal(I.signerOf({ signerName: '', signerSubject: 'E=a@b.example, CN=Nanosystems S.r.l., O=Nanosystems S.r.l.' }), 'Nanosystems S.r.l.');
  assert.equal(I.signerOf({}), '');
  assert.equal(I.signerOf(null), '');
});

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

test('the file fixtures are rows the contract allows', () => {
  const rows = FILES.cases.map((c) => c.row);
  assert.deepEqual(S.validateCheck({ id: FILES.check, status: 'ok', rows, coverageFrom: null, ms: 10, error: null }), []);
});

for (const c of FILES.cases) {
  test('file: ' + c.case, () => expectResult(I.identifyFile(c.row, db), c.expect, c.case));
}

test('Supremo is certain; Uranium Backup, signed by the same company, is not Supremo', () => {
  const supremo = I.identifyFile(file('Supremo, signed, in Downloads'), db);
  assert.equal(supremo.tool, 'supremo');
  assert.equal(supremo.level, 'certain');
  assert.equal(supremo.finding, true);

  const uranium = I.identifyFile(file('Uranium Backup, same signer as Supremo'), db);
  assert.equal(uranium.finding, false, 'Uranium Backup must never be shown as a Supremo finding');
  assert.equal(uranium.level, 'weak');
  assert.ok(!['certain', 'strong', 'likely'].includes(uranium.level));
  assert.ok(uranium.reasons.includes('nothing-else-agrees'));
});

test('a signer alone is never certain unless it signs only that tool', () => {
  for (const t of db.tools) {
    for (const signer of t.signersShared || []) {
      const r = I.identifyFile({ path: 'C:\\Program Files\\Other Product\\other.exe', sigStatus: 'Valid', signerName: signer }, db);
      assert.ok(!r.tool || r.level === 'weak', t.id + ': ' + signer + ' alone gave ' + r.level);
      assert.equal(r.finding, false, t.id + ': ' + signer + ' alone must not be a finding');
    }
    for (const signer of t.signersWeak || []) {
      const r = I.identifyFile({ path: 'C:\\Program Files\\Other Product\\other.exe', sigStatus: 'Valid', signerName: signer }, db);
      assert.ok(!r.tool || r.level === 'weak', t.id + ': down-ranked signer ' + signer + ' alone gave ' + r.level);
    }
  }
});

// The company name in a file's details is typed in by whoever built the file
// and is shared by every product of that company, so on its own it is weak.
test('a company name alone is weak and never a finding', () => {
  let tried = 0;
  for (const t of db.tools) for (const company of t.company || []) {
    for (const sigStatus of ['NotSigned', 'HashMismatch', 'NotChecked', 'Valid']) {
      const r = I.identifyFile({ path: 'C:\\Program Files\\Other Product\\other.exe', company, sigStatus, signerName: sigStatus === 'Valid' ? 'Northwind Example Ltd' : null }, db);
      tried++;
      if (!r.tool) continue;
      assert.equal(r.level, 'weak', t.id + ': company "' + company + '" alone (' + sigStatus + ') gave ' + r.level);
      assert.equal(r.finding, false, t.id);
      assert.ok(r.reasons.includes('company'), t.id);
    }
  }
  assert.ok(tried > 40, 'the list should carry company names to try');
  // Supremo's list carries no company name at all, so an unsigned Uranium Backup is nothing
  const uranium = I.identifyFile({ path: 'C:\\Program Files (x86)\\Uranium Backup\\Uranium.exe', company: 'Nanosystems S.r.l.', product: 'Uranium Backup', sigStatus: 'NotSigned' }, db);
  assert.equal(uranium.tool, null);
  assert.equal(uranium.finding, false);
  // with the tool's own file name beside it, the company does count
  const named = I.identifyFile({ path: 'C:\\Users\\Sam Carter\\Downloads\\AnyDesk.exe', company: 'AnyDesk Software GmbH', sigStatus: 'NotSigned' }, db);
  assert.equal(named.tool, 'anydesk');
  assert.equal(named.level, 'strong');
  assert.deepEqual(named.reasons, ['file-name', 'company', 'unsigned']);
  const alone = I.identifyFile({ path: 'C:\\Program Files\\Other Product\\other.exe', company: 'AnyDesk Software GmbH', sigStatus: 'NotSigned' }, db);
  assert.equal(alone.tool, 'anydesk');
  assert.equal(alone.level, 'weak');
  assert.deepEqual(alone.reasons, ['company', 'unsigned']);
});

test('a signer that signs only one tool is certain by a valid signature alone', () => {
  for (const t of db.tools) for (const signer of t.signers || []) {
    const r = I.identifyFile({ path: 'C:\\Users\\Sam Carter\\Downloads\\renamed.exe', sigStatus: 'Valid', signerName: signer }, db);
    assert.equal(r.tool, t.id, signer);
    assert.equal(r.level, 'certain', signer);
  }
});

test('nothing is certain without a Valid signature', () => {
  const base = file('AnyDesk, valid signature');
  for (const status of S.SIG_STATUSES) {
    const r = I.identifyFile(Object.assign({}, base, { sigStatus: status }), db);
    assert.equal(r.tool, 'anydesk', status);
    if (status === 'Valid') assert.equal(r.level, 'certain');
    else {
      assert.equal(r.level, 'strong', status + ': product and original file name still match, so strong, never certain');
      assert.ok(!r.reasons.includes('signer-only'), status);
      const why = status === 'NotSigned' ? 'unsigned' : (status === 'NotChecked' || status === 'CheckFailed') ? 'signature-not-checked' : 'signature-not-valid';
      assert.ok(r.reasons.includes(why), status + ' should say ' + why);
    }
  }
  // every tool, every shape of evidence: strip the Valid status and certainty goes
  for (const t of db.tools) {
    const signer = (t.signers || t.signersShared || [])[0];
    if (!signer || !(t.exe || []).length) continue;
    const r = I.identifyFile({ path: 'C:\\x\\' + t.exe[0], sigStatus: 'HashMismatch', signerName: signer }, db);
    assert.notEqual(r.level, 'certain', t.id);
  }
});

test('generic file names never match by name, anywhere on the list', () => {
  const folders = ['C:\\Windows\\System32\\', 'C:\\Users\\Sam Carter\\Downloads\\', 'C:\\ProgramData\\Thing\\', 'C:\\Program Files\\Other\\'];
  for (const name of db.genericExe) {
    for (const folder of folders) {
      for (const sigStatus of ['NotSigned', 'NotChecked']) {
        const r = I.identifyFile({ path: folder + name, sigStatus }, db);
        assert.equal(r.tool, null, folder + name + ' matched ' + r.tool);
      }
    }
    assert.equal(I.identifyName(name.toUpperCase(), db).tool, null, name + ' matched as a Prefetch name');
    assert.equal(I.identifyService({ name: 'SomeSvc', displayName: 'Some service', exePath: 'C:\\ProgramData\\Thing\\' + name }, db).tool, null, name + ' matched as a service program');
  }
  for (const name of ['svchost.exe', 'setup.exe', 'agent.exe']) assert.ok(db.genericExe.includes(name));
});

test('a generic name counts only beside the tool\'s own signer', () => {
  const zoho = tool('zoho-assist').signersShared[0];
  // AnyViewer lists rcclient.exe as a weak name, signed by a company with other products
  const signer = tool('anyviewer').signersShared[0];
  assert.ok(tool('anyviewer').exeWeak.includes('rcclient.exe'));
  assert.equal(I.identifyFile({ path: 'C:\\x\\RCClient.exe', sigStatus: 'NotSigned' }, db).tool, null);
  const withSigner = I.identifyFile({ path: 'C:\\x\\RCClient.exe', sigStatus: 'Valid', signerName: signer }, db);
  assert.equal(withSigner.tool, 'anyviewer');
  assert.equal(withSigner.level, 'certain');
  assert.ok(withSigner.reasons.includes('file-name-generic'));
  // and not beside somebody else's signer
  assert.notEqual(I.identifyFile({ path: 'C:\\x\\RCClient.exe', sigStatus: 'Valid', signerName: zoho }, db).tool, 'anyviewer');
});

test('NVDA is never a remote-control tool, however it is found', () => {
  const results = [
    I.identifyFile(file('NVDA screen reader'), db),
    I.identifyFile({ path: 'C:\\Program Files (x86)\\NVDA\\nvda.exe', sigStatus: 'NotSigned' }, db),
    I.identifyName('NVDA.EXE', db),
    I.identifyUninstall({ keyName: 'NVDA', displayName: 'NVDA', publisher: 'NV Access' }, db),
  ];
  for (const r of results) {
    assert.equal(r.tool, 'nvda');
    assert.equal(r.tier, 4);
    assert.equal(r.remoteControl, false);
    assert.equal(r.offerRemoval, false);
    assert.equal(r.accessibility, true);
    assert.equal(I.wording(r), 'accessibility');
    assert.ok(r.reasons.includes('accessibility'));
    assert.ok(!r.reasons.includes('context-only'));
  }
  const typed = I.matchTypedName('nvda', db).best;
  assert.equal(typed.tool, 'nvda');
  assert.equal(typed.remoteControl, false);
  assert.equal(typed.accessibility, true);
  assert.equal(I.wording(tool('nvda')), 'accessibility');
  assert.equal(tool('nvda').kind, S.ACCESSIBILITY_KIND);
  assert.match(tool('nvda').note, /screen reader/);
  // even if someone moves it up a tier by mistake, the result still refuses remote wording
  const moved = JSON.parse(JSON.stringify(db));
  moved.tools.find((t) => t.id === 'nvda').tier = 1;
  const r = I.identifyFile(file('NVDA screen reader'), moved);
  assert.equal(r.remoteControl, false);
  assert.equal(r.offerRemoval, false);
  assert.equal(I.wording(r), 'accessibility');
});

test('tier 4 is context only: never remote-control wording, never offered for removal', () => {
  for (const t of db.tools) {
    const r = I.identifyUninstall({ keyName: 'x', displayName: t.name }, db);
    const direct = I.findTool(db, t.id);
    assert.equal(direct, t);
    if (t.tier === 4) {
      assert.notEqual(I.wording(t), 'remote-control', t.id);
      if (r.tool === t.id) { assert.equal(r.remoteControl, false, t.id); assert.equal(r.offerRemoval, false, t.id); }
    } else {
      assert.equal(I.wording(t), 'remote-control', t.id);
    }
  }
  const zoom = I.identifyFile(file('Real Zoom'), db);
  assert.equal(zoom.remoteControl, false);
  assert.equal(zoom.offerRemoval, false);
  assert.equal(I.wording(zoom), 'context');
});

test('an unsigned AnyDesk.exe in Downloads is likely, not certain', () => {
  const r = I.identifyFile(file('AnyDesk.exe in Downloads, unsigned, no details'), db);
  assert.equal(r.tool, 'anydesk');
  assert.equal(r.level, 'likely');
  assert.deepEqual(r.reasons, ['file-name', 'unsigned']);
});

test('Syncro is identified as Syncro; whose it is is left to someone else', () => {
  const r = I.identifyFile(file('Syncro agent'), db);
  assert.equal(r.tool, 'syncro');
  assert.equal(r.name, 'Syncro');
  assert.equal(r.level, 'certain');
  assert.equal(r.ownerCheck, 'syncro');
  assert.equal(r.remoteControl, true, 'a Syncro agent is a remote-control program until its account is shown to be ours');
  for (const k of Object.keys(r)) assert.ok(!/ours|owner$/i.test(k) || k === 'ownerCheck', 'identify must not decide ownership (' + k + ')');
  assert.ok(!JSON.stringify(db).includes('syncromsp.com'), 'no Syncro account address in the list');
  assert.ok(!/shopSubdomain|subdomain/i.test(fs.readFileSync(path.join(path.dirname(DB_PATH), 'identify.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '')), 'identify.js must not handle the shop subdomain');
});

test('name and signer disagree is its own reason', () => {
  const r = I.identifyFile(file('Called Zoom, signed by a remote-control maker'), db);
  assert.equal(r.tool, 'screenconnect');
  assert.equal(r.disguised, true);
  assert.equal(r.claimsToBe, 'zoom');
  assert.ok(r.reasons.includes('name-signer-disagree'));
  // the honest pairs are not disguises
  for (const name of ['Supremo, signed, in Downloads', 'AnyDesk, valid signature', 'Real Zoom', 'Chrome Remote Desktop host', 'Syncro agent', 'TeamViewer QuickSupport']) {
    const honest = I.identifyFile(file(name), db);
    assert.equal(honest.disguised, false, name);
    assert.ok(!honest.reasons.includes('name-signer-disagree'), name);
  }
  // every tool's own first file name, signed by its own signer, is never a disguise
  for (const t of db.tools) {
    const signer = (t.signers || t.signersShared || [])[0];
    if (!signer) continue;
    for (const name of t.exe || []) {
      const own = I.identifyFile({ path: 'C:\\x\\' + name, sigStatus: 'Valid', signerName: signer }, db);
      assert.equal(own.disguised, false, t.id + ' ' + name + ' flagged as a disguise of ' + own.claimsToBe);
    }
  }
});

test('a process row works as well as a file row', () => {
  const row = Object.assign({ pid: 4312, name: 'Supremo.exe', path: null, sessionId: 1, ownerSid: 'S-1-5-21-1111111111-2222222222-3333333333-1001' },
    { company: 'Nanosystems S.r.l.', product: 'Supremo', description: null, originalFilename: null, fileVersion: '5.1.1.0', sigStatus: 'Valid', signerName: 'Nanosystems S.r.l.', signerSubject: 'CN=Nanosystems S.r.l.', isOsBinary: false },
    { dates: [{ utc: '2026-12-10T14:02:11Z', source: 'process-start' }] });
  assert.deepEqual(S.validateCheck({ id: 'quick.processes', status: 'ok', rows: [row], coverageFrom: null, ms: 5, error: null }), []);
  const r = I.identifyFile(row, db);
  assert.equal(r.tool, 'supremo');
  assert.equal(r.level, 'certain');
});

test('bad input gives "no match", never an exception', () => {
  for (const bad of [null, undefined, {}, [], 'x', 7, { path: 42 }, { path: '', sigStatus: 'Valid', signerName: 5 }]) {
    assert.equal(I.identifyFile(bad, db).tool, null);
    assert.equal(I.identifyService(bad, db).tool, null);
    assert.equal(I.identifyUninstall(bad, db).tool, null);
  }
  for (const bad of [null, undefined, '', 42, {}]) assert.equal(I.identifyName(bad, db).tool, null);
  assert.throws(() => I.identifyFile({ path: 'C:\\x\\anydesk.exe' }, null), /tool list/);
  assert.throws(() => I.identifyFile({ path: 'C:\\x\\anydesk.exe' }, { tools: 'no' }), /tool list/);
});

// ---------------------------------------------------------------------------
// Services, installed programs, names
// ---------------------------------------------------------------------------

test('the entry fixtures are rows the contract allows', () => {
  for (const [kind, id] of Object.entries(ENTRIES.checks)) {
    const rows = ENTRIES.cases[kind].map((c) => c.row);
    assert.deepEqual(S.validateCheck({ id, status: 'ok', rows, coverageFrom: id === 'remote.prefetch' ? '2026-11-01T09:00:00Z' : null, ms: 10, error: null }), [], kind);
  }
});

for (const c of ENTRIES.cases.services) test('service: ' + c.case, () => expectResult(I.identifyService(c.row, db), c.expect, c.case));
for (const c of ENTRIES.cases.uninstall) test('installed program: ' + c.case, () => expectResult(I.identifyUninstall(c.row, db), c.expect, c.case));
for (const c of ENTRIES.cases.prefetch) test('prefetch name: ' + c.case, () => expectResult(I.identifyName(c.row.exeName, db, { nameCut: c.row.nameCut }), c.expect, c.case));

test('a name on its own is never better than likely', () => {
  for (const t of db.tools) for (const name of t.exe || []) {
    const r = I.identifyName(name, db);
    assert.ok(r.tool, name);
    assert.equal(r.level, 'likely', name);
  }
});

test('generic service names never match', () => {
  for (const name of db.genericServices) assert.equal(I.identifyService({ name, displayName: name, exePath: null }, db).tool, null, name);
});

test('strongest keeps the better of two results and ignores empties', () => {
  const svc = I.identifyService({ name: 'HelperSvc', displayName: 'Helper', exePath: 'C:\\Users\\Sam Carter\\Downloads\\Supremo.exe' }, db);
  const fileResult = I.identifyFile(file('Supremo, signed, in Downloads'), db);
  assert.equal(svc.level, 'likely');
  assert.equal(I.strongest([svc, fileResult]).level, 'certain');
  assert.equal(I.strongest([fileResult, svc]).level, 'certain');
  assert.equal(I.strongest([I.identifyFile({}, db), svc]).tool, 'supremo');
  assert.equal(I.strongest([]).tool, null);
  assert.equal(I.strongest(null).tool, null);
});

// ---------------------------------------------------------------------------
// The free-text box
// ---------------------------------------------------------------------------

for (const c of TYPED.cases) {
  test('typed: ' + JSON.stringify(c.text), () => {
    const m = I.matchTypedName(c.text, db);
    const typed = c.keyword !== undefined ? c.keyword : c.text.trim();
    assert.equal(m.text, typed, 'the typed text always comes back, tidied');
    // The keyword is what may be used to search file names: empty when the
    // text has fewer than three letters or digits ("x" is in most file names).
    assert.equal(m.keyword, S.usableToolName(typed) ? typed : '');
    if (c.best === null) {
      assert.equal(m.matched, false);
      assert.equal(m.best, null);
      assert.deepEqual(m.matches, []);
    } else {
      assert.equal(m.matched, true);
      assert.equal(m.best.tool, c.best, 'best match; got ' + m.matches.map((x) => x.tool + ':' + x.how).join(', '));
      if (c.how) assert.equal(m.best.how, c.how);
      if (c.remoteControl !== undefined) assert.equal(m.best.remoteControl, c.remoteControl);
      if (c.accessibility !== undefined) assert.equal(m.best.accessibility, c.accessibility);
      assert.equal(m.matches[0], m.best);
    }
  });
}

test('the keyword is safe to hand to a collector', () => {
  const long = 'the man on the phone said it was called something like super remote desktop helper';
  const m = I.matchTypedName(long, db);
  assert.ok(m.keyword.length <= S.TOOL_NAME_MAX);
  assert.equal(m.keyword, long.slice(0, S.TOOL_NAME_MAX).trim());
  for (const text of [long, 'sup\u0000remo\r\n', 'a\tb', '"; Remove-Item C:\\ -Recurse #', '$(calc)', 'Supr\u00e9mo']) {
    const k = I.matchTypedName(text, db).keyword;
    assert.ok(!/[\u0000-\u001f\u007f]/.test(k), 'no control characters');
    const env = S.collectorEnv({ sinceUtc: '2026-12-09T00:00:00Z', profileSid: 'S-1-5-21-1111111111-2222222222-3333333333-1001', profilePath: 'C:\\Users\\Sam Carter', toolName: k });
    assert.equal(JSON.parse(env[S.INPUT_ENV]).toolName, k, 'the keyword crosses to the collector unchanged');
  }
  for (const odd of [null, undefined, 42, {}, []]) {
    const r = I.matchTypedName(odd, db);
    assert.equal(typeof r.keyword, 'string');
    assert.ok(Array.isArray(r.matches));
  }
});

test('every tool can be found by typing its name, and a prefix of it', () => {
  for (const t of db.tools) {
    const exact = I.matchTypedName(t.name, db);
    assert.ok(exact.matches.some((m) => m.tool === t.id), t.name + ' not found by its own name');
    assert.ok(exact.matches.length <= 10);
    for (const m of exact.matches) assert.equal(m.remoteControl, S.TIERS[m.tier].remoteControl && m.kind !== S.ACCESSIBILITY_KIND);
  }
  assert.equal(I.matchTypedName('accented Supr\u00e9mo', db).best.tool, 'supremo');
});

// ---------------------------------------------------------------------------
// Purity
// ---------------------------------------------------------------------------

test('identify.js is pure: no I/O modules, and it never changes the list', () => {
  const src = fs.readFileSync(path.join(path.dirname(DB_PATH), 'identify.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const required = Array.from(code.matchAll(/require\(([^)]*)\)/g)).map((m) => m[1].trim());
  assert.deepEqual(required, ['\'node:crypto\'', '\'./schema.js\''], 'identify.js may only require the contract (and node:crypto, for hashed signer names: no I/O)');
  assert.ok(!/\bprocess\.|child_process|electron|fetch\(|Date\.now|new Date\(/.test(code), 'no process, network or clock use');
  assert.ok(!/[^\x00-\x7f]/.test(src), 'identify.js is ASCII only');

  const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
  const frozen = deepFreeze(JSON.parse(JSON.stringify(db)));
  for (const c of FILES.cases) I.identifyFile(deepFreeze(JSON.parse(JSON.stringify(c.row))), frozen);
  for (const c of ENTRIES.cases.services) I.identifyService(c.row, frozen);
  for (const c of ENTRIES.cases.uninstall) I.identifyUninstall(c.row, frozen);
  for (const c of ENTRIES.cases.prefetch) I.identifyName(c.row.exeName, frozen);
  for (const c of TYPED.cases) I.matchTypedName(c.text, frozen);
  assert.deepEqual(I.countTools(frozen), I.countTools(db));
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), db);
});

test('after review: private people\'s certificate names are hashed, and still match', () => {
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  const hashed = raw.match(/"sha256:[0-9a-f]{64}"/g) || [];
  assert.equal(hashed.length, 9, 'eight names, one of them on two tools');
  assert.equal(I.hashSigner('Jo  BLOGGS'), I.hashSigner('jo bloggs'));
  assert.match(I.hashSigner('Jo Bloggs'), /^sha256:[0-9a-f]{64}$/);
  // A made-up list: the person's name is only there as a hash.
  const mini = { dated: '2026-12-20', genericExe: [], genericServices: [], broadSigners: [], tools: [
    { id: 'made-up-tool', name: 'Made Up Tool', tier: 1, kind: 'remote-desktop', exe: ['madeuptool.exe'], signersWeak: [I.hashSigner('Jo Bloggs')] },
    { id: 'other-tool', name: 'Other Tool', tier: 2, kind: 'remote-desktop', exe: ['othertool.exe'], signers: [I.hashSigner('Sam Example')] },
  ] };
  assert.deepEqual(I.checkDb(mini), []);
  const signedBy = (name, p) => ({ path: p, sigStatus: 'Valid', signerName: name, signerSubject: 'CN=' + name });
  const weak = I.identifyFile(signedBy('JO BLOGGS', 'C:\\Temp\\madeuptool.exe'), mini);
  assert.deepEqual([weak.tool, weak.level, weak.reasons.slice(0, 2)], ['made-up-tool', 'strong', ['signer-unverified', 'file-name']]);
  const only = I.identifyFile(signedBy('Sam Example', 'C:\\Temp\\renamed.exe'), mini);
  assert.deepEqual([only.tool, only.level], ['other-tool', 'certain']);
  assert.equal(I.identifyFile(signedBy('Someone Else', 'C:\\Temp\\renamed.exe'), mini).tool, null);
  assert.equal(I.identifyUninstall({ keyName: 'x', displayName: 'Something', publisher: 'Sam Example', installLocation: null }, mini).tool, 'other-tool');
  // The same person as the only signer of two tools is still caught by the list check.
  mini.tools[0].signers = [I.hashSigner('Sam Example')];
  assert.match(I.checkDb(mini).join('\n'), /marked as signing only one tool but is on two/);
});

test('after review: a broad publisher and an everyday-word name are not enough for an installed entry', () => {
  const u = (displayName, publisher, installLocation) => I.identifyUninstall({ keyName: displayName, displayName, publisher: publisher || null, installLocation: installLocation || null }, db);
  for (const [name, pub] of [['Google Chrome', 'Google LLC'], ['Microsoft Edge', 'Microsoft Corporation'], ['Google Drive', 'Google LLC']]) assert.equal(u(name, pub).tool, null, name);
  // Chrome Remote Desktop and Quick Assist are still found by their own names.
  assert.equal(u('Chrome Remote Desktop Host', 'Google LLC').tool, 'chrome-remote-desktop');
  // "Level" from someone else is not Level; with Level's own publisher it is.
  const stranger = u('Level', 'Some Spirit-Level App Ltd');
  assert.deepEqual([stranger.tool, stranger.level, stranger.finding], ['level', 'weak', false]);
  const real = u('Level', 'Level Software, Inc.');
  assert.deepEqual([real.tool, real.level, real.finding], ['level', 'strong', true]);
  assert.deepEqual(db.everydayNames.map((n) => I.findTool(db, db.tools.find((t) => [t.name].concat(t.aliases || []).some((x) => I.key(x) === I.key(n))).id) !== null), db.everydayNames.map(() => true), 'every everyday name is a tool name or alias');
  // An ordinary one-word tool name is unchanged.
  assert.equal(u('Supremo', null).finding, true);
  assert.equal(u('AeroAdmin 4.9', null).level, 'likely');
});

test('after review: what is typed is tidied before it is used', () => {
  const k = (t) => I.matchTypedName(t, db).keyword;
  assert.equal(k('\uff33\uff55\uff50\uff52\uff45\uff4d\uff4f'), 'Supremo');
  assert.equal(I.matchTypedName('\uff33\uff55\uff50\uff52\uff45\uff4d\uff4f', db).best.tool, 'supremo');
  assert.equal(k('\u202Eomerpus'), 'omerpus');
  for (const t of [{}, [], ['supremo'], null, undefined, true, 'e', 'pc', '.*', '--', '\ud83d\ude00\ud83d\ude00\ud83d\ude00']) assert.equal(k(t), '', JSON.stringify(t));
  assert.equal(I.matchTypedName('pc', db).text, 'pc', 'the text typed is still shown back');
  const cut = k('x'.repeat(59) + '\ud83d\ude00');
  assert.equal(cut, 'x'.repeat(59));
  assert.equal(k('abc'), 'abc');
  assert.equal(k(123456), '123456');
});

test('the levels and reasons are the contract\'s', () => {
  assert.deepEqual(I.LEVELS, S.IDENTITY_LEVELS);
  for (const [id, text] of Object.entries(I.REASONS)) {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(text.length > 10);
  }
});
