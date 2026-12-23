'use strict';
// facts.ps1 with made-up Windows answers. Needs PowerShell 7 (set TM_TEST_PWSH to its
// path); skipped without it. It proves the logic only: the real cmdlets, Windows
// PowerShell 5.1 and Safe Mode are not tested here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.resolve(__dirname, '../../src/main/ask/facts.ps1');
const PWSH = [process.env.TM_TEST_PWSH, 'pwsh'].filter(Boolean).find((p) => { const r = spawnSync(p, ['-v'], { env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }) }); return r.status === 0; });
const skip = PWSH ? false : 'PowerShell 7 not found (set TM_TEST_PWSH)';

const STUBS = `
$global:F = $env:TM_FAKE | ConvertFrom-Json
function Fail { throw 'made-up failure' }
function Get-CimInstance { [CmdletBinding()] param($ClassName, $Namespace, $Filter)
  if ($Filter -match 'DriveLetter') { $global:asked += 1 }
  if ($global:F.fail -contains $ClassName) { Fail }
  $v = $global:F.cim.$ClassName
  if ($null -eq $v) { return }
  return $v
}
function Invoke-CimMethod { [CmdletBinding()] param($InputObject, $MethodName)
  if ($MethodName -ne 'GetConversionStatus') { [Console]::Error.WriteLine('FORBIDDEN ' + $MethodName); Fail }
  if ($global:F.fail -contains 'conversion') { Fail }
  return [pscustomobject]@{ ReturnValue = 0; ConversionStatus = $global:F.conversion }
}
function Confirm-SecureBootUEFI { [CmdletBinding()] param() if ($null -eq $global:F.secureBoot) { Fail }; return $global:F.secureBoot }
function Test-Path { [CmdletBinding()] param($Path) if ($Path -like '*SafeBoot\\Option') { return ($null -ne $global:F.safe) }; return $true }
function Get-ItemProperty { [CmdletBinding()] param($Path, $Name, $LiteralPath)
  if ($LiteralPath) { return [pscustomobject]@{ ProfileImagePath = $LiteralPath } }
  if ($Name -eq 'OptionValue') { return [pscustomobject]@{ OptionValue = $global:F.safe } }
  if ($null -eq $global:F.reg.$Name) { Fail }
  return [pscustomobject]@{ $Name = $global:F.reg.$Name }
}
function Get-ChildItem { [CmdletBinding()] param($Path) if ($global:F.fail -contains 'profiles') { Fail }
  return @([pscustomobject]@{ PSChildName = 'S-1-5-18'; PSPath = 'C:\\Windows\\system32\\config\\systemprofile' }, [pscustomobject]@{ PSChildName = 'S-1-5-21-1-2-3-1001'; PSPath = 'C:\\Users\\jos\u00e9' }) }
`;
const PC = {
  secureBoot: true, safe: null, conversion: 0, fail: [],
  reg: { DisplayVersion: '22H2', UBR: 5000, RegisteredOwner: 'Sam Carter', LastLoggedOnUser: 'ROWANPLUMBING\\alexr', DefaultDomainName: 'DESKTOP-7Q2K' },
  cim: {
    Win32_ComputerSystem: { Manufacturer: 'HP', Model: 'HP Desktop', SystemSKUNumber: '1AB23EA#ABU', TotalPhysicalMemory: 7.9 * 2 ** 30, Domain: 'rowan.example', Name: 'DESKTOP-7Q2K' },
    Win32_OperatingSystem: { Caption: 'Microsoft Windows 10 Home', BuildNumber: '19045' },
    Win32_BIOS: { SMBIOSBIOSVersion: 'F.20', ReleaseDate: '2018-05-01T00:00:00', SerialNumber: '5CG1234ABC' },
    Win32_Processor: { Name: 'AMD Ryzen 3   2200G' }, Win32_ComputerSystemProduct: { IdentifyingNumber: '5CG1234ABC', UUID: '11111111-2222-3333-4444-555555555555' },
    Win32_BaseBoard: { SerialNumber: 'To be filled by O.E.M.' }, Win32_SystemEnclosure: { SerialNumber: '' },
    Win32_PhysicalMemory: [{ Capacity: 4 * 2 ** 30 }, { Capacity: 4 * 2 ** 30 }], Win32_DiskDrive: [{ SerialNumber: ' WD-TEST0001 ' }],
    Win32_NetworkAdapter: [{ MACAddress: '00:1A:2B:3C:4D:5E' }, { MACAddress: null }], Win32_UserAccount: [{ Name: 'alexr', FullName: 'Alex Rowan' }],
    Win32_Tpm: [{ IsEnabled_InitialValue: true }], Win32_EncryptableVolume: { ProtectionStatus: 0 },
  },
};
function run(change) {
  const f = JSON.parse(JSON.stringify(PC)); if (change) change(f);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-facts-'));
  try {
    const file = path.join(dir, 'run.ps1'); fs.writeFileSync(file, STUBS + "\n. '" + SCRIPT + "'\n");
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', file], { encoding: 'utf8', timeout: 40000, env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', TM_FAKE: JSON.stringify(f), SystemDrive: 'C:', COMPUTERNAME: 'DESKTOP-7Q2K', USERNAME: 'alexr', firmware_type: '', USERDOMAIN: 'DESKTOP-7Q2K', USERDNSDOMAIN: '' }) });
    assert.ok(!/FORBIDDEN/.test(r.stderr), r.stderr);
    return JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('a normal PC: the facts, and the private names kept apart with accents intact', { skip }, () => {
  const o = run(); const p = o.private; delete o.private;
  assert.deepEqual(o, {
    ok: true, make: 'HP', model: 'HP Desktop', productNumber: '1AB23EA#ABU', osName: 'Microsoft Windows 10 Home 22H2', osBuild: '19045.5000', cpu: 'AMD Ryzen 3 2200G', ramGB: 8,
    biosVersion: 'F.20', biosDate: '2018-05-01', uefi: 'yes', secureBoot: 'on', tpm: 'on', bitlocker: 'off', safeMode: 'none',
  });
  assert.deepEqual([p.complete, p.pcName, p.macs], [true, 'DESKTOP-7Q2K', ['00:1A:2B:3C:4D:5E']]);
  assert.deepEqual([...p.accounts].sort(), ['Alex Rowan', 'Sam Carter', 'alexr', 'jos\u00e9'].sort());
  assert.deepEqual([...p.domains].sort(), ['ROWANPLUMBING', 'rowan.example']);
  assert.deepEqual([...p.serials].sort(), ['11111111-2222-3333-4444-555555555555', '5CG1234ABC', 'WD-TEST0001'].sort());
});

test('each state has its own answer, and a failed reading is "unknown"', { skip }, () => {
  const bl = (f) => run(f).bitlocker;
  assert.equal(bl((f) => { f.cim.Win32_EncryptableVolume.ProtectionStatus = 1; }), 'on');
  assert.equal(bl((f) => { f.conversion = 1; }), 'suspended');
  assert.equal(bl((f) => { f.cim.Win32_EncryptableVolume.ProtectionStatus = 2; }), 'unknown');
  const bad = run((f) => { f.fail = ['Win32_EncryptableVolume', 'Win32_Tpm', 'Win32_UserAccount']; f.secureBoot = null; f.safe = 1; });
  assert.deepEqual([bad.bitlocker, bad.tpm, bad.uefi, bad.secureBoot, bad.safeMode, bad.private.complete, bad.private.unread], ['unknown', 'unknown', 'unknown', 'unknown', 'minimal', true, ['people']]);
  const none = run((f) => { f.cim.Win32_Tpm = null; f.fail = ['conversion']; f.secureBoot = null; f.reg.PEFirmwareType = 1; });
  assert.deepEqual([none.tpm, none.bitlocker, none.uefi, none.secureBoot], ['none', 'unknown', 'no', 'off']);
  const safe = run((f) => { f.cim.Win32_Tpm = null; f.safe = 2; f.secureBoot = false; });
  assert.deepEqual([safe.tpm, safe.safeMode, safe.secureBoot], ['unknown', 'network', 'off']);
  assert.equal(run((f) => { f.cim.Win32_Tpm[0].IsEnabled_InitialValue = false; }).tpm, 'off');
});

test('the script never mentions a key protector, and is plain ASCII', () => {
  const s = fs.readFileSync(SCRIPT, 'latin1');
  assert.ok(!/[^\x00-\x7f]/.test(s));
  assert.ok(!/KeyProtector|RecoveryPassword|Get-BitLockerVolume|manage-bde/i.test(s));
});

test('a home PC has no work domain, and a PC that cannot say names what is missing', { skip }, () => {
  const home = run((f) => { f.cim.Win32_ComputerSystem.Domain = 'WORKGROUP'; f.reg.LastLoggedOnUser = '.\\alexr'; }).private;
  assert.deepEqual([home.domains, home.complete], [[], true]);
  const some = run((f) => { f.fail = ['Win32_ComputerSystem', 'Win32_DiskDrive', 'Win32_BIOS']; }).private;
  assert.deepEqual([some.complete, [...some.unread].sort()], [true, ['domain', 'serials']]);
  assert.equal(run((f) => { f.fail = ['profiles']; }).private.complete, false);
});
