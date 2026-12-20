'use strict';

// Scam recovery: act.ps1 run by PowerShell 7 against a FAKE Windows.
// Loaded by test/scam/actions.test.js. TEST CODE, never shipped.
//
// For every action in the table:
//   1. recheck on the scammed fake PC -> 'ready' with the state found;
//   2. apply with that state as "expect" -> 'done', and the fake PC changed
//      exactly as the action says;
//   3. apply after the PC changed between the recheck and the change ->
//      'changed-since-scan' (or the refusal the change calls for), nothing
//      changed;
//   4. apply with a seam failing half-way -> 'failed', with 'partly-done' when
//      something had already changed;
//   5. for actions that can be put back: put-back from the state the good
//      apply left -> 'done' and the fake PC EXACTLY as before; a second
//      put-back -> 'nothing-to-do'; a put-back after the PC moved on ->
//      refused (or, for the hosts file, the contract's "at the end").
// Plus the refusals act.ps1 makes on its own (protected targets, not admin,
// bad requests, Constrained Language mode).
//
// WHAT A PASS HERE DOES NOT SHOW. The registry, files, processes, services,
// adapters, Windows Installer, Defender, Task Scheduler, the firewall, local
// accounts, sc.exe and netsh are all fakes (stubs.ps1), and the host is
// PowerShell 7 on Linux, not Windows PowerShell 5.1. The seam functions in
// act.ps1 that talk to Windows are REPLACED, so their bodies are parsed only.
// A pass shows the request checks, the decision logic, the state captured
// before and after, the order of the steps, the JSON result, and that the
// put-back logic writes back exactly what it read. Whether Windows behaves
// like the fakes is a bench job (see FOLLOWUPS / the hand-over).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const F = require('./fake-pc.js');

const { A, SID, OTHER_SID, DOM, TOOL, HOSTS, LNK, JOB, GUID, OWN_UNINST, OWN_GUID, UNINSTALL, RUN_KEY, POLICY_SYSTEM, INET, FW, QOLD, OLD_JOB, clone } = F;
const ROOT = path.resolve(__dirname, '..', '..', '..');
const SCRIPT = path.join(ROOT, 'src', 'main', 'scam', 'act.ps1');

function findPwsh() {
  if (process.env.TM_TEST_PWSH) return fs.existsSync(process.env.TM_TEST_PWSH) ? process.env.TM_TEST_PWSH : '';
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['pwsh'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : '';
}
const PWSH = findPwsh();
const skip = PWSH ? false : 'PowerShell 7 (pwsh) not found: set TM_TEST_PWSH to run act.ps1 against the fake Windows';

const lc = (p) => p.toLowerCase();
const QDIR = 'C:\\ProgramData\\TM Toolset\\Quarantine\\' + JOB;
const noTool = (st) => { delete st.files[lc(TOOL)]; st.procs = st.procs.filter((p) => p.path !== TOOL); };
const notRunning = (st) => { st.procs = st.procs.filter((p) => p.pid !== 5120); };

// The fake PC minus what a put-back legitimately leaves behind: the run log,
// and the (now empty) locked quarantine folder of this job.
// Also not compared: the order of Defender's exclusion list (a set: adding one
// back puts it at the end) and the hosts file's last-written time (writing the
// file back moves it on Windows too; its bytes ARE compared).
function comparable(state) {
  const s = clone(state);
  delete s.files[lc(QDIR)];
  for (const k of Object.keys(s.mp)) s.mp[k].sort();
  if (s.files[lc(HOSTS)]) delete s.files[lc(HOSTS)].modified;
  return s;
}

const OWN_CTX = { identity: 'certain', owner: 'unknown', uninstallerFile: { path: OWN_UNINST, exists: true, sigStatus: 'Valid', signerSubject: 'CN=Helper Desk Ltd, O=Helper Desk Ltd, C=GB' } };

// One spec per action. pc: tweaks to the scammed PC so the action can apply.
// changed: what moves between the recheck and the change, and the status and
// error code that must then come back. halfway: the faults, and the error code.
// done: checks on the PC after a good apply. movedOn: a change to the PC after
// the fix that must stop a put-back.
const SPECS = {
  'stop-process': {
    pc: (st) => {},
    changed: { make: (st) => { st.procs[0].startUtc = '2026-12-20T10:19:00.000Z'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['proc-stop'], code: 'access-denied' },
    done: (st) => assert.ok(!st.procs.some((p) => p.pid === 5120)),
  },
  'stop-service': {
    pc: (st) => {},
    changed: { make: (st) => { st.services.SupremoService.pid = 3010; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['svc-stop'], code: 'access-denied' },
    done: (st) => assert.equal(st.services.SupremoService.state, 'stopped'),
  },
  'disconnect-network': {
    pc: (st) => {},
    changed: { make: (st) => { st.adapters.Ethernet = false; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['adapter-set@2'], code: 'partly-done' },
    done: (st) => { assert.equal(st.adapters['Wi-Fi'], false); assert.equal(st.adapters.Ethernet, false); assert.equal(st.adapters['Bluetooth Network Connection'], false); },
    movedOn: (st) => { st.adapters['Wi-Fi'] = true; },
    putBackHalfway: { faults: ['adapter-set@2'], code: 'partly-done' },
  },
  'remove-program': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg[UNINSTALL + GUID].DisplayName.data = 'Remote Helper Pro'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['program'], code: 'access-denied' },
    done: (st) => { assert.ok(!(UNINSTALL + GUID in st.reg)); assert.ok(!st.msi.includes(GUID)); },
    log: /^program C:\\Windows\\System32\\msiexec\.exe \[\/x\] \[\{0A1B2C3D-1111-4222-8333-444455556666\}\] \[\/qn\] \[\/norestart\]$/,
  },
  'quarantine-file': {
    pc: notRunning,
    changed: { make: (st) => { const f = st.files[lc(TOOL)]; f.modified = '2026-12-20T10:19:30.000Z'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['move'], code: 'access-denied' },
    done: (st, r) => {
      assert.ok(!(lc(TOOL) in st.files), 'the file has left its place');
      const qid = r.after.quarantineId;
      assert.match(qid, /^q-[0-9a-f]{16}$/);
      const tmq = st.files[lc(QDIR + '\\' + qid + '.tmq')];
      assert.ok(tmq, 'the file is in the locked folder');
      assert.equal(tmq.sha256, F.sha(F.TOOL_BYTES));
      assert.match(tmq.sddl, /D:PAI\(A;;FA;;;SY\)\(A;;FA;;;BA\)$/, 'the file itself is locked');
      assert.ok(st.files[lc(QDIR)].dir && /D:PAI\(A;OICI;FA;;;SY\)\(A;OICI;FA;;;BA\)$/.test(st.files[lc(QDIR)].sddl), 'the folder is locked');
      const rec = JSON.parse(Buffer.from(st.files[lc(QDIR + '\\' + qid + '.json')].b64, 'base64').toString('utf8'));
      assert.deepEqual(A.validateQuarantineRecord(rec), [], 'the record beside it is sound');
      assert.equal(rec.originalPath, TOOL);
      assert.equal(rec.keepUntilUtc, A.keepUntil(rec.quarantinedAtUtc));
      assert.equal(rec.zoneText, '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://download.example/Supremo.exe');
    },
    halfwayCheck: (st) => { assert.ok(lc(TOOL) in st.files); assert.ok(!Object.keys(st.files).some((k) => k.endsWith('.json') && k.startsWith(lc(QDIR))), 'no record is left without its file'); },
    movedOn: (st) => { st.files[lc(TOOL)] = F.fileOf(TOOL, 'a different file now in its place'); },
    movedOnCode: 'original-place-taken',
  },
  'remove-defender-exclusion': {
    pc: (st) => {},
    // Its only state is "listed"; gone already is "nothing to do", not "changed".
    changed: { make: (st) => { st.mp.path = ['D:\\Games']; }, status: 'nothing-to-do', code: 'already-so' },
    halfway: { faults: ['mp-tamper'], code: 'tool-failed' },
    done: (st) => assert.deepEqual(st.mp.path, ['D:\\Games']),
    movedOn: null,
  },
  'resume-windows-update': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg['HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU'].NoAutoUpdate.data = 2; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['reg-delete@2'], code: 'partly-done' },
    done: (st) => { assert.deepEqual(st.reg['HKLM\\SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings'], { ActiveHoursStart: { kind: 'DWord', data: 8 } }); assert.deepEqual(st.reg['HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU'], {}); },
    movedOn: (st) => { st.reg['HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU'].NoAutoUpdate = { kind: 'DWord', data: 1 }; },
    putBackHalfway: { faults: ['reg-write@2'], code: 'partly-done' },
  },
  'remove-lockin-policy': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg['HKU\\' + SID + '\\' + POLICY_SYSTEM].DisableTaskMgr.data = 0; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['reg-delete@2'], code: 'partly-done' },
    done: (st) => assert.deepEqual(st.reg['HKU\\' + SID + '\\' + POLICY_SYSTEM], {}),
    movedOn: (st) => { st.reg['HKU\\' + SID + '\\' + POLICY_SYSTEM].DisableTaskMgr = { kind: 'DWord', data: 1 }; },
    putBackHalfway: { faults: ['reg-write@2'], code: 'partly-done' },
  },
  'switch-off-remote-desktop': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server'].fDenyTSConnections.data = 1; }, status: 'nothing-to-do', code: 'already-so' },
    halfway: { faults: ['reg-write'], code: 'access-denied' },
    done: (st) => assert.deepEqual(st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server'].fDenyTSConnections, { kind: 'DWord', data: 1 }),
    movedOn: (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server'].fDenyTSConnections.data = 2; },
  },
  'remove-proxy': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg['HKU\\' + SID + '\\' + INET].ProxyServer.data = '198.51.100.4:3128'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['reg-delete'], code: 'partly-done' },
    done: (st) => assert.deepEqual(st.reg['HKU\\' + SID + '\\' + INET], { ProxyEnable: { kind: 'DWord', data: 0 } }),
    movedOn: (st) => { st.reg['HKU\\' + SID + '\\' + INET].ProxyEnable.data = 1; },
    putBackHalfway: { faults: ['reg-write@2'], code: 'partly-done' },
  },
  'remove-startup-entry': {
    pc: noTool,
    changed: { make: (st) => { st.reg[RUN_KEY].Supremo.data = '"C:\\Users\\Public\\x.exe"'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['reg-delete'], code: 'access-denied' },
    done: (st) => { assert.ok(!('Supremo' in st.reg[RUN_KEY])); assert.ok('OneDrive' in st.reg[RUN_KEY]); },
    movedOn: (st) => { st.reg[RUN_KEY].Supremo = { kind: 'String', data: 'something else' }; },
  },
  'remove-startup-shortcut': {
    pc: noTool,
    changed: { make: (st) => { st.files[lc(LNK)].lnk.target = 'C:\\Users\\Public\\other.exe'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['move'], code: 'access-denied' },
    done: (st, r) => { assert.ok(!(lc(LNK) in st.files)); assert.ok(st.files[lc(QDIR + '\\' + r.after.quarantineId + '.tmq')]); },
    movedOn: (st) => { st.files[lc(LNK)] = F.fileOf(LNK, 'L a new shortcut'); },
    movedOnCode: 'original-place-taken',
  },
  'disable-scheduled-task': {
    pc: (st) => {},
    changed: { make: (st) => { st.tasks['\\Helper\\Keep Alive'].commands = ['C:\\Users\\Public\\other.exe']; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['task-set'], code: 'access-denied' },
    done: (st) => assert.equal(st.tasks['\\Helper\\Keep Alive'].enabled, false),
    movedOn: (st) => { delete st.tasks['\\Helper\\Keep Alive']; },
  },
  'disable-service': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\SupremoService'].ImagePath.data = '"C:\\Users\\Public\\svc.exe"'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['sc'], code: 'access-denied' },
    done: (st) => assert.deepEqual(st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\SupremoService'].Start, { kind: 'DWord', data: 4 }),
    movedOn: (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\SupremoService'].Start.data = 3; },
  },
  'remove-hosts-line': {
    pc: (st) => {},
    changed: { make: (st) => { const t = '# added\r\n' + F.HOSTS_TEXT; st.files[lc(HOSTS)] = F.fileOf(HOSTS, t); }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['write-bytes'], code: 'access-denied' },
    done: (st) => {
      const text = Buffer.from(st.files[lc(HOSTS)].b64, 'base64').toString('utf8');
      assert.equal(text, F.HOSTS_LINES.filter((l, i) => i !== F.HOSTS_LINE - 1).join('\r\n') + '\r\n');
    },
    movedOn: null,
  },
  'remove-port-proxy': {
    pc: (st) => {},
    changed: { make: (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\PortProxy\\v4tov4\\tcp']['0.0.0.0/3389'].data = '198.51.100.4/443'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['netsh'], code: 'tool-failed' },
    done: (st) => assert.deepEqual(st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\PortProxy\\v4tov4\\tcp'], {}),
    log: /^netsh interface portproxy delete v4tov4 listenport=3389 listenaddress=0\.0\.0\.0$/,
    movedOn: (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\PortProxy\\v4tov4\\tcp']['0.0.0.0/3389'] = { kind: 'String', data: '198.51.100.4/443' }; },
  },
  'disable-firewall-rule': {
    pc: (st) => {},
    changed: { make: (st) => { st.firewall[FW].program = 'C:\\Users\\Public\\other.exe'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['fw-set'], code: 'access-denied' },
    done: (st) => assert.equal(st.firewall[FW].enabled, false),
    movedOn: (st) => { delete st.firewall[FW]; },
  },
  'disable-account': {
    pc: (st) => {},
    changed: { make: (st) => { st.users[OTHER_SID].name = 'Helpdesk'; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['user-set'], code: 'access-denied' },
    done: (st) => { assert.equal(st.users[OTHER_SID].enabled, false); assert.ok(OTHER_SID in st.users, 'disabled, never deleted'); },
    movedOn: (st) => { delete st.users[OTHER_SID]; },
  },
  'delete-expired-quarantine': {
    pc: (st) => {},
    changed: { make: (st) => { delete st.files[lc('C:\\ProgramData\\TM Toolset\\Quarantine\\' + OLD_JOB + '\\' + QOLD[0] + '.tmq')]; }, status: 'changed-since-scan', code: 'changed' },
    halfway: { faults: ['file-delete@3'], code: 'partly-done' },
    done: (st) => { assert.ok(!Object.keys(st.files).some((k) => /q-00000000000000a[12]\./.test(k))); assert.ok(st.files[lc('C:\\ProgramData\\TM Toolset\\Quarantine\\' + OLD_JOB)].dir, 'the folder stays; only files are deleted'); },
  },
};

const pcFor = (id) => { const st = F.basePc(); SPECS[id].pc(st); return st; };
const req = (id, mode, target, expect, restore, over) => F.request(id, mode, target, expect, restore, over);

function checkResult(o, request, label) {
  assert.ok(o.result, label + ': no JSON result. stdout=' + o.stdout + ' stderr=' + o.stderr);
  assert.deepEqual(A.validateResult(o.result), [], label + ': ' + JSON.stringify(o.result));
  assert.equal(o.result.requestId, request.requestId, label + ': request id echoed');
  assert.equal(o.result.mode, request.mode, label);
  assert.equal(o.exit, 0, label + ': exit code');
  assert.equal(o.stdout.trim()[0], '{', label + ': stdout is the JSON alone');
  return o.result;
}
const codeOf = (e) => String(e || '').split(':')[0].trim();
const BANNED_LOG = /shutdown|logoff|Restart-Computer|Stop-Computer|\/forcerestart|delete-key|remove-user|remove-service/i;

test('act.ps1 against the fake Windows: every action once good, once changed since the scan, once failing half-way, and put back exactly', { skip, timeout: 600000 }, async (t) => {
  const ids = Object.keys(A.ACTIONS);
  assert.deepEqual(ids.slice().sort(), Object.keys(SPECS).sort(), 'a spec for every action in the table');
  const targets = Object.fromEntries(ids.map((id) => [id, F.targetFor(id)]));

  // Phase 1: recheck.
  const p1 = ids.map((id) => ({ name: id, request: req(id, 'recheck', targets[id]), state: pcFor(id) }));
  const r1 = F.runBatch(PWSH, SCRIPT, p1);
  assert.equal(r1.hostStdout, '', 'nothing leaks to the pipeline');
  const before = {};
  for (const c of p1) {
    await t.test(c.name + ': recheck is ready and changes nothing', () => {
      const o = r1.results[c.name];
      const r = checkResult(o, c.request, c.name);
      assert.equal(r.status, 'ready', JSON.stringify(r));
      assert.deepEqual(o.log, [], 'a recheck changes nothing');
      assert.deepEqual(o.state, c.state);
      before[c.name] = r.before;
    });
  }

  // Phase 2: apply good, apply after a change, apply failing half-way.
  const p2 = [];
  for (const id of ids) {
    const s = SPECS[id];
    p2.push({ name: id + '/good', request: req(id, 'apply', targets[id], before[id]), state: pcFor(id) });
    const moved = pcFor(id); s.changed.make(moved);
    p2.push({ name: id + '/changed', request: req(id, 'apply', targets[id], before[id]), state: moved });
    p2.push({ name: id + '/halfway', request: req(id, 'apply', targets[id], before[id]), state: pcFor(id), faults: s.halfway.faults });
  }
  const r2 = F.runBatch(PWSH, SCRIPT, p2);
  assert.equal(r2.hostStdout, '', 'nothing leaks to the pipeline');
  const after = {};
  const afterPc = {};
  for (const c of p2) {
    const [id, kind] = c.name.split('/');
    const s = SPECS[id];
    await t.test(c.name, () => {
      const o = r2.results[c.name];
      const r = checkResult(o, c.request, c.name);
      for (const l of o.log) assert.doesNotMatch(l, BANNED_LOG, c.name + ': ' + l);
      if (kind === 'good') {
        assert.equal(r.status, 'done', JSON.stringify(r));
        assert.deepEqual(r.before, before[id]);
        s.done(o.state, r);
        if (s.log) assert.ok(o.log.some((l) => s.log.test(l)), c.name + ' log: ' + JSON.stringify(o.log));
        after[id] = r.after;
        afterPc[id] = o.state;
      } else if (kind === 'changed') {
        assert.equal(r.status, s.changed.status, JSON.stringify(r));
        assert.equal(codeOf(r.error), s.changed.code, JSON.stringify(r));
        assert.equal(r.after, null);
        assert.deepEqual(o.log, [], 'nothing was changed');
        assert.deepEqual(o.state, c.state);
      } else {
        assert.equal(r.status, 'failed', JSON.stringify(r));
        assert.equal(codeOf(r.error), s.halfway.code, JSON.stringify(r));
        if (s.halfway.code === 'partly-done') assert.notDeepEqual(r.after, r.before, 'partly done: the state moved');
        else if (r.after !== null) assert.deepEqual(r.after, r.before, 'failed cleanly: the state did not move');
        if (s.halfwayCheck) s.halfwayCheck(o.state);
      }
    });
  }

  // Phase 3: put back (only for actions that can be).
  const back = ids.filter((id) => A.ACTIONS[id].putBack !== null && after[id]);
  const p3 = [];
  for (const id of back) {
    const s = SPECS[id];
    p3.push({ name: id + '/put-back', request: req(id, 'put-back', targets[id], after[id], before[id]), state: clone(afterPc[id]) });
    p3.push({ name: id + '/put-back-again', request: req(id, 'put-back', targets[id], after[id], before[id]), state: pcFor(id) });
    if (s.movedOn) { const m = clone(afterPc[id]); s.movedOn(m); p3.push({ name: id + '/put-back-moved-on', request: req(id, 'put-back', targets[id], after[id], before[id]), state: m }); }
    if (s.putBackHalfway) p3.push({ name: id + '/put-back-halfway', request: req(id, 'put-back', targets[id], after[id], before[id]), state: clone(afterPc[id]), faults: s.putBackHalfway.faults });
  }
  const r3 = F.runBatch(PWSH, SCRIPT, p3);
  assert.equal(r3.hostStdout, '', 'nothing leaks to the pipeline');
  for (const c of p3) {
    const id = c.name.split('/')[0];
    const kind = c.name.slice(id.length + 1);
    const s = SPECS[id];
    await t.test(c.name, () => {
      const o = r3.results[c.name];
      const r = checkResult(o, c.request, c.name);
      if (kind === 'put-back') {
        assert.equal(r.status, 'done', JSON.stringify(r));
        assert.deepEqual(r.after, before[id], 'the state read back is the state before the fix');
        assert.deepEqual(comparable(o.state), comparable(pcFor(id)), 'the fake PC is exactly as it was before the fix');
      } else if (kind === 'put-back-again') {
        assert.equal(r.status, 'nothing-to-do', JSON.stringify(r));
        assert.equal(codeOf(r.error), 'already-so');
        assert.deepEqual(o.log, []);
      } else if (kind === 'put-back-moved-on') {
        assert.equal(r.status, 'refused', JSON.stringify(r));
        assert.equal(codeOf(r.error), s.movedOnCode || 'changed-since-fix', JSON.stringify(r));
        assert.deepEqual(o.log, [], 'nothing was written');
        assert.deepEqual(o.state, c.state);
      } else {
        assert.equal(r.status, 'failed', JSON.stringify(r));
        assert.equal(codeOf(r.error), s.putBackHalfway.code, JSON.stringify(r));
      }
    });
  }
});

// ---------------------------------------------------------------------------
// The refusals act.ps1 makes itself, and the odd cases.
// ---------------------------------------------------------------------------

test('act.ps1 refuses on its own: protected targets, the wrong drive, links, tasks of Windows, the running account, the last administrator', { skip, timeout: 300000 }, async (t) => {
  const T = (id, over, rows, ctx) => Object.assign(F.targetFor(id, rows, ctx), over);
  const cases = [];
  const add = (name, id, target, pc, status, code, extra) => cases.push(Object.assign({ name, status, code, request: req(id, 'recheck', target), state: (() => { const st = extra && extra.base ? F.basePc() : pcFor(id); if (pc) pc(st); return st; })() }, extra));

  add('this app\'s process', 'stop-process', T('stop-process', { pid: 4321, name: 'TM Toolset.exe', path: 'E:\\TM Toolset\\TM Toolset.exe', startUtc: '2026-12-20T10:00:00.000Z' }), null, 'refused', 'protected-target');
  add('a process under Windows', 'stop-process', T('stop-process', { pid: 700, name: 'svchost.exe', path: 'C:\\Windows\\System32\\svchost.exe' }), (st) => st.procs.push({ pid: 700, name: 'svchost.exe', path: 'C:\\Windows\\System32\\svchost.exe', startUtc: '2026-12-10T14:05:00.000Z' }), 'refused', 'protected-target');
  add('a process whose program is now different', 'stop-process', T('stop-process'), (st) => { st.procs[0].path = 'C:\\Users\\Public\\other.exe'; }, 'changed-since-scan', 'changed');
  add('a process already gone', 'stop-process', T('stop-process'), (st) => { st.procs.shift(); }, 'nothing-to-do', 'already-so');
  add('a file on a removable drive', 'quarantine-file', T('quarantine-file', { path: 'E:\\Downloads\\Supremo.exe' }), (st) => { notRunning(st); st.files[lc('E:\\Downloads\\Supremo.exe')] = F.fileOf('E:\\Downloads\\Supremo.exe', F.TOOL_BYTES); }, 'refused', 'removable-drive');
  add('a file reached through a link', 'quarantine-file', T('quarantine-file'), (st) => { notRunning(st); st.files[lc('C:\\Users\\Sam Carter\\Downloads')] = { path: 'C:\\Users\\Sam Carter\\Downloads', dir: true, reparse: true }; }, 'refused', 'protected-target');
  add('a file by a short (8.3) name', 'quarantine-file', T('quarantine-file', { path: 'C:\\Users\\SAMCAR~1\\Downloads\\Supremo.exe' }), notRunning, 'refused', 'protected-target');
  add('a file under the Windows folder', 'quarantine-file', T('quarantine-file', { path: 'C:\\Windows\\Temp\\Supremo.exe' }), notRunning, 'refused', 'protected-target');
  add('a file signed as part of Windows', 'quarantine-file', T('quarantine-file'), (st) => { notRunning(st); st.sigs[lc(TOOL)] = { status: 'Valid', subject: 'CN=Microsoft Windows', isOsBinary: true }; }, 'refused', 'protected-target');
  add('a file that is now a folder', 'quarantine-file', T('quarantine-file'), (st) => { notRunning(st); st.files[lc(TOOL)] = { path: TOOL, dir: true, reparse: false }; }, 'changed-since-scan', 'changed');
  add('a file Windows will not describe', 'quarantine-file', T('quarantine-file'), (st) => { notRunning(st); st.files[lc(TOOL)].unreadable = true; }, 'changed-since-scan', 'changed');
  add('a file still running', 'quarantine-file', T('quarantine-file'), null, 'failed', 'in-use', { base: true });
  add('a task of Windows', 'disable-scheduled-task', T('disable-scheduled-task', { taskPath: '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', taskName: 'ScheduledDefrag', command: null }), null, 'refused', 'protected-target');
  add('a task that runs a Windows program', 'disable-scheduled-task', T('disable-scheduled-task'), (st) => { st.tasks['\\Helper\\Keep Alive'].commands = ['C:\\Users\\Sam Carter\\Downloads\\Supremo.exe -silent', '%SystemRoot%\\System32\\cmd.exe /c x']; }, 'refused', 'protected-target');
  add('the account the app runs as', 'disable-account', T('disable-account', { sid: SID, name: 'Sam Carter' }), null, 'refused', 'running-account');
  add('the last enabled administrator', 'disable-account', T('disable-account'), (st) => { st.users[SID].enabled = false; }, 'refused', 'last-administrator');
  add('administrators that cannot be listed', 'disable-account', T('disable-account'), null, 'refused', 'last-administrator', { faults: ['admins-fail'] });
  add('a start-up entry whose program is still there', 'remove-startup-entry', T('remove-startup-entry'), null, 'refused', 'program-not-gone', { base: true });
  add('a start-up entry of an account not signed in', 'remove-startup-entry', T('remove-startup-entry'), (st) => { noTool(st); for (const k of Object.keys(st.reg)) if (k.startsWith('HKU\\')) delete st.reg[k]; }, 'changed-since-scan', 'changed');
  add('a hosts file Windows does not use', 'remove-hosts-line', T('remove-hosts-line'), (st) => { st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters'].DataBasePath.data = 'C:\\ProgramData\\svc'; }, 'refused', 'not-default-hosts');
  add('a hosts line already gone', 'remove-hosts-line', T('remove-hosts-line'), (st) => { st.files[lc(HOSTS)] = F.fileOf(HOSTS, F.HOSTS_LINES.filter((l, i) => i !== F.HOSTS_LINE - 1).join('\r\n') + '\r\n'); }, 'nothing-to-do', 'already-so');
  add('a cut setting value', 'remove-proxy', T('remove-proxy'), (st) => { st.reg['HKU\\' + SID + '\\' + INET].ProxyServer.data = 'x'.repeat(5000); }, 'refused', 'value-cut');
  add('an own uninstaller no longer signed by the same signer', 'remove-program', T('remove-program', {}, [['remote.uninstall', F.ROW.ownUninstall]], OWN_CTX), (st) => { st.sigs[lc(OWN_UNINST)].subject = 'CN=Someone Else'; }, 'refused', 'uninstaller-not-trusted');
  add('an MSI product Windows Installer does not know', 'remove-program', T('remove-program'), (st) => { st.msi = []; }, 'refused', 'uninstaller-not-trusted');
  add('a Defender list hidden from administrators', 'remove-defender-exclusion', T('remove-defender-exclusion'), (st) => { st.mp.path = ['N/A: Must be an administrator to view exclusions']; }, 'failed', 'tool-failed');
  add('quarantined files not yet past their date', 'delete-expired-quarantine', T('delete-expired-quarantine'), (st) => { st.now = '2026-11-20T10:00:00.000Z'; }, 'refused', 'not-expired');
  add('not run as administrator', 'stop-process', T('stop-process'), (st) => { st.isAdmin = false; }, 'refused', 'not-admin');
  add('32-bit PowerShell on 64-bit Windows', 'stop-process', T('stop-process'), (st) => { st.wow64 = true; }, 'failed', 'error');

  const r = F.runBatch(PWSH, SCRIPT, cases);
  assert.equal(r.hostStdout, '');
  for (const c of cases) {
    await t.test(c.name, () => {
      const o = r.results[c.name];
      const res = checkResult(o, c.request, c.name);
      assert.equal(res.status, c.status, JSON.stringify(res));
      assert.equal(codeOf(res.error), c.code, JSON.stringify(res));
      assert.deepEqual(o.log, [], 'nothing changed');
    });
  }
});

test('act.ps1: the own uninstaller is started from the checked file with the rest of its command unchanged, and the entry goes', { skip, timeout: 120000 }, () => {
  const target = F.targetFor('remove-program', [['remote.uninstall', F.ROW.ownUninstall]], OWN_CTX);
  const st = F.basePc();
  const pre = req('remove-program', 'recheck', target);
  const r1 = F.runBatch(PWSH, SCRIPT, [{ name: 'r', request: pre, state: st }]);
  const b = checkResult(r1.results.r, pre, 'recheck').before;
  const ap = req('remove-program', 'apply', target, b);
  const failing = clone(st); failing.programs[lc(OWN_UNINST)] = { exitCode: 2, removes: [], timedOut: false };
  const late = clone(st); late.programs[lc(OWN_UNINST)].timedOut = true;
  const msiFail = clone(st); msiFail.msiExit = 1603;
  const tMsi = F.targetFor('remove-program');
  const pm = req('remove-program', 'recheck', tMsi);
  const r2 = F.runBatch(PWSH, SCRIPT, [
    { name: 'good', request: ap, state: clone(st) },
    { name: 'fails', request: Object.assign({}, ap, { requestId: 'a000000000000001' }), state: failing },
    { name: 'late', request: Object.assign({}, ap, { requestId: 'a000000000000002' }), state: late },
    { name: 'msi-fails', request: req('remove-program', 'apply', tMsi, { present: true }), state: msiFail },
    { name: 'restart-wanted', request: req('remove-program', 'apply', tMsi, { present: true }), state: Object.assign(clone(st), { msiExit: 3010 }) },
  ]);
  const good = checkResult(r2.results.good, ap, 'good');
  assert.equal(good.status, 'done');
  assert.ok(r2.results.good.log.includes('program ' + OWN_UNINST + ' /SILENT'), JSON.stringify(r2.results.good.log));
  assert.ok(!(UNINSTALL + OWN_GUID in r2.results.good.state.reg));
  const fails = r2.results.fails.result;
  assert.equal(fails.status, 'failed');
  assert.match(fails.error, /^tool-failed: the uninstaller ended with code 2/);
  const lateR = r2.results.late.result;
  assert.equal(lateR.status, 'failed');
  assert.match(lateR.error, /^tool-failed: the uninstaller did not finish in time/);
  assert.ok(lateR.notes.some((n) => /left running/.test(n)));
  const mf = r2.results['msi-fails'].result;
  assert.equal(mf.status, 'failed');
  assert.match(mf.error, /^tool-failed: the uninstaller ended with code 1603/);
  const rw = r2.results['restart-wanted'].result;
  assert.equal(rw.status, 'done');
  assert.ok(rw.notes.some((n) => /restart/.test(n) && /does not restart/.test(n)), JSON.stringify(rw.notes));
  void pm;
});

test('act.ps1: quarantine put-back refuses when the file in quarantine is past its date or not the same file', { skip, timeout: 120000 }, () => {
  const target = F.targetFor('quarantine-file');
  const st = F.basePc(); notRunning(st);
  const rc = req('quarantine-file', 'recheck', target);
  const b = checkResult(F.runBatch(PWSH, SCRIPT, [{ name: 'r', request: rc, state: st }]).results.r, rc, 'recheck').before;
  const ap = req('quarantine-file', 'apply', target, b);
  const a = F.runBatch(PWSH, SCRIPT, [{ name: 'a', request: ap, state: st }]).results.a;
  const after = checkResult(a, ap, 'apply').after;
  const late = clone(a.state); late.now = '2027-01-25T10:00:00.000Z';
  const swapped = clone(a.state);
  const tmqKey = lc(after.quarantinePath);
  swapped.files[tmqKey] = Object.assign(F.fileOf(after.quarantinePath, 'something else'), { sddl: swapped.files[tmqKey].sddl });
  const wrongPath = Object.assign({}, after, { quarantinePath: 'C:\\Users\\Public\\' + after.quarantineId + '.tmq' });
  const r = F.runBatch(PWSH, SCRIPT, [
    { name: 'late', request: req('quarantine-file', 'put-back', target, after, b), state: late },
    { name: 'swapped', request: req('quarantine-file', 'put-back', target, after, b), state: swapped },
    { name: 'elsewhere', request: req('quarantine-file', 'put-back', target, wrongPath, b), state: clone(a.state) },
  ]);
  for (const [n, code] of [['late', 'quarantine-expired'], ['swapped', 'hash-mismatch'], ['elsewhere', 'quarantine-missing']]) {
    const o = r.results[n];
    assert.ok(o.result, n + ': ' + o.stdout + o.stderr);
    assert.equal(o.result.status, 'refused', n + ': ' + JSON.stringify(o.result));
    assert.equal(codeOf(o.result.error), code, n + ': ' + JSON.stringify(o.result));
    assert.deepEqual(o.log, [], n + ': nothing moved');
  }
});

test('act.ps1: hosts put-back is byte-exact for a last line with no line end and for a UTF-16 file, and goes at the end when the file changed', { skip, timeout: 120000 }, () => {
  const lines = ['127.0.0.1 localhost', '203.0.113.9 www.bank.example'];
  const lf = lines.join('\n');
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(lines.join('\r\n') + '\r\n', 'utf16le')]);
  const target = F.targetFor('remove-hosts-line', [['accounts.hosts', Object.assign(clone(F.X.SAMPLE.hostsLine), { lineNumber: 2 })]]);
  const variants = { lf: Buffer.from(lf, 'utf8'), u16 };
  for (const [name, content] of Object.entries(variants)) {
    const st = F.basePc(); st.files[lc(HOSTS)] = F.fileOf(HOSTS, content);
    const rc = req('remove-hosts-line', 'recheck', target);
    const b = checkResult(F.runBatch(PWSH, SCRIPT, [{ name: 'r', request: rc, state: st }]).results.r, rc, name).before;
    const ap = req('remove-hosts-line', 'apply', target, b);
    const a = F.runBatch(PWSH, SCRIPT, [{ name: 'a', request: ap, state: st }]).results.a;
    const after = checkResult(a, ap, name + ' apply').after;
    assert.equal(after.linePresent, false);
    const changedLater = clone(a.state);
    const cur = Buffer.from(changedLater.files[lc(HOSTS)].b64, 'base64');
    changedLater.files[lc(HOSTS)] = F.fileOf(HOSTS, name === 'u16' ? Buffer.concat([cur, Buffer.from('10.0.0.1 printer.example\r\n', 'utf16le')]) : Buffer.concat([cur, Buffer.from('\n10.0.0.1 printer.example', 'utf8')]));
    const pb = req('remove-hosts-line', 'put-back', target, after, b);
    const r = F.runBatch(PWSH, SCRIPT, [{ name: 'back', request: pb, state: clone(a.state) }, { name: 'moved', request: Object.assign({}, pb, { requestId: 'b000000000000001' }), state: changedLater }]);
    const back = checkResult(r.results.back, pb, name + ' put-back');
    assert.equal(back.status, 'done', JSON.stringify(back));
    assert.equal(r.results.back.state.files[lc(HOSTS)].b64, content.toString('base64'), name + ': byte for byte as before');
    const moved = r.results.moved.result;
    assert.equal(moved.status, 'done', JSON.stringify(moved));
    assert.ok(moved.notes.some((n) => /at the end/.test(n)));
    const text = Buffer.from(r.results.moved.state.files[lc(HOSTS)].b64, 'base64');
    const decoded = name === 'u16' ? text.subarray(2).toString('utf16le') : text.toString('utf8');
    assert.match(decoded, /printer\.example\r?\n203\.0\.113\.9 www\.bank\.example\r?\n$/);
  }
});

test('act.ps1: disabling a delayed-start service puts it back as delayed start', { skip, timeout: 120000 }, () => {
  const target = F.targetFor('disable-service');
  const st = F.basePc(); st.reg['HKLM\\SYSTEM\\CurrentControlSet\\Services\\SupremoService'].DelayedAutostart = { kind: 'DWord', data: 1 };
  const rc = req('disable-service', 'recheck', target);
  const b = checkResult(F.runBatch(PWSH, SCRIPT, [{ name: 'r', request: rc, state: st }]).results.r, rc, 'recheck').before;
  assert.deepEqual(b, { startMode: 'auto', delayedStart: true });
  const ap = req('disable-service', 'apply', target, b);
  const a = F.runBatch(PWSH, SCRIPT, [{ name: 'a', request: ap, state: clone(st) }]).results.a;
  const after = checkResult(a, ap, 'apply').after;
  const pb = req('disable-service', 'put-back', target, after, b);
  const back = F.runBatch(PWSH, SCRIPT, [{ name: 'b', request: pb, state: a.state }]).results.b;
  assert.equal(checkResult(back, pb, 'put-back').status, 'done');
  assert.deepEqual(back.state, st);
  assert.ok(back.log.includes('sc config SupremoService start= delayed-auto'), JSON.stringify(back.log));
});

test('act.ps1 refuses a request that is not exactly the contract, and a put-back of an action that cannot be put back', { skip, timeout: 120000 }, async (t) => {
  const target = F.targetFor('stop-process');
  const good = req('stop-process', 'recheck', target);
  const bad = [
    ['an extra field', Object.assign({}, good, { command: 'x' }), 'bad-request'],
    ['an extra target field', Object.assign({}, good, { target: Object.assign({}, target, { path2: 'C:\\x.exe' }) }), 'bad-request'],
    ['a target path that is a UNC path', Object.assign({}, good, { target: Object.assign({}, target, { path: '\\\\server\\share\\x.exe' }) }), 'bad-request'],
    ['a path with ..', Object.assign({}, good, { target: Object.assign({}, target, { path: 'C:\\Users\\..\\Windows\\x.exe' }) }), 'bad-request'],
    ['an action not in the table', Object.assign({}, good, { actionId: 'format-disk' }), 'not-in-table'],
    ['a put-back of an action that cannot be put back', Object.assign({}, good, { mode: 'put-back', expect: { running: false }, restore: { running: true } }), 'bad-request'],
    ['an expect on a recheck', Object.assign({}, good, { expect: { running: true } }), 'bad-request'],
    ['a state with a field the action does not record', Object.assign({}, good, { mode: 'apply', expect: { running: true, password: 'x' } }), 'bad-request'],
    ['no protect list', Object.assign({}, good, { protect: { appRoots: [], pids: [], paths: [] } }), 'bad-request'],
  ];
  const cases = bad.map(([name, request]) => ({ name, request, state: F.basePc() }));
  cases.push({ name: 'a request given twice a name', requestText: JSON.stringify(good).replace('"mode":"recheck"', '"mode":"recheck","mode":"apply"'), state: F.basePc() });
  cases.push({ name: 'not JSON', requestText: '{"schema":1,', state: F.basePc() });
  const r = F.runBatch(PWSH, SCRIPT, cases);
  for (const [name, request, code] of bad) {
    await t.test(name, () => {
      const o = r.results[name];
      assert.ok(o.result, name + ': ' + o.stdout + o.stderr);
      assert.equal(o.result.status, 'refused', JSON.stringify(o.result));
      assert.equal(codeOf(o.result.error), code, JSON.stringify(o.result));
      assert.equal(o.result.requestId, request.requestId);
      assert.deepEqual(o.log, []);
    });
  }
  await t.test('a name given twice, or text that is not JSON, gets no JSON answer at all (exit 1)', () => {
    for (const n of ['a request given twice a name', 'not JSON']) {
      assert.equal(r.results[n].result, null, n);
      assert.equal(r.results[n].exit, 1, n);
      assert.match(r.results[n].stderr, /@@FATAL@@/, n);
    }
  });
});

test('act.ps1 in Constrained Language mode answers "constrained-language" and does nothing else', { skip, timeout: 120000 }, () => {
  const request = req('stop-process', 'apply', F.targetFor('stop-process'), { running: true });
  const r = F.runClm(PWSH, SCRIPT, JSON.stringify(request));
  assert.equal(r.status, 0, r.stderr);
  const a = r.stdout.indexOf('{'); const b = r.stdout.lastIndexOf('}');
  const res = JSON.parse(r.stdout.slice(a, b + 1));
  assert.deepEqual(A.validateResult(res), []);
  assert.equal(res.status, 'refused');
  assert.equal(res.error, 'constrained-language');
  assert.equal(res.requestId, request.requestId);
});

module.exports = { SPECS };
