# ===================================================================
# Repair Windows files: the whole run (Invoke-RepairFiles) against the stubbed
# world. Gates and their order, the ISO, DISM and SFC, Stop, the 3-hour limit,
# and that the ISO and the scratch folder are always let go.
# ===================================================================

# ---- the happy path ----
Reset-Files
$r = RF
TT 'full run: ok, done, wrote, DISM clean and SFC clean' { $r.ok -and $r.code -eq '' -and $r.stage -eq 'done' -and $r.wrote -and $r.dism.ran -and $r.dism.outcome -eq 'clean' -and $r.dism.found -eq 0 -and $r.dism.fixed -eq 0 -and $r.dism.exit -eq '00000000' -and $r.sfc.ran -and $r.sfc.outcome -eq 'clean' -and $r.sfc.exit -eq '00000000' -and $r.dism.mins -eq 18 -and $r.sfc.mins -eq 11 -and -not $r.stopped -and -not $r.left } { Dump $r }
TT 'full run: ISO facts (same family, different build: not the same level; language)' { $r.iso.build -eq 26100 -and $r.iso.ubr -eq 6584 -and $r.iso.lang -eq 'en-GB' -and -not $r.iso.sameLevel } { Dump $r }
# Review RWF-WIN-6: DISM's documented order (image, global options, servicing option).
TT 'full run: the Professional image (index 6) is the source' { ($script:ToolArgs['dism'] -join ' ') -eq ('/Image:F:\ /English /LogPath:' + $SCRATCH + '\dism.log /ScratchDir:' + $SCRATCH + ' /NoRestart /Cleanup-Image /RestoreHealth /Source:wim:G:\sources\install.wim:6 /LimitAccess') } { $script:ToolArgs['dism'] -join ' ' }
TT 'full run: DISM arguments are separate elements, in order' { $a = $script:ToolArgs['dism']; $a.Count -eq 9 -and $a[0] -eq '/Image:F:\' -and $a[1] -eq '/English' -and $a[4] -eq '/NoRestart' -and $a[8] -eq '/LimitAccess' } { $script:ToolArgs['dism'] -join '|' }
TT 'full run: exact SFC arguments' { ($script:ToolArgs['sfc'] -join '|') -eq ('/scannow|/offbootdir=F:\|/offwindir=F:\Windows|/offlogfile=' + $SCRATCH + '\sfc.log') } { $script:ToolArgs['sfc'] -join '|' }
TT 'full run: each tool is limited to 3 hours' { (Has 'long:dism:dism.exe:10800') -and (Has 'long:sfc:sfc.exe:10800') } { $script:Log -join ' | ' }
TT 'full run: steps in order recheck, iso, dism, sfc, tidy' { $a = Idx 'step:recheck:*'; $b = Idx 'step:iso:*'; $c = Idx 'step:dism:*'; $d = Idx 'step:sfc:*'; $e = Idx 'step:tidy:*'; $a -ge 0 -and $a -lt $b -and $b -lt $c -and $c -lt $d -and $d -lt $e } { $script:Log -join ' | ' }
TT 'full run: #iso-mounted before the mount, #writing before DISM, #iso-released after the dismount' { $im = Idx 'marker:iso-mounted'; $mt = Idx 'mount:*'; $w = Idx 'marker:writing'; $ld = Idx 'long:dism:*'; $dm = Idx 'dismount:*'; $ir = Idx 'marker:iso-released'; $im -ge 0 -and $im -lt $mt -and $mt -lt $w -and $w -lt $ld -and $ld -lt $dm -and $dm -lt $ir } { $script:Log -join ' | ' }
TT 'full run: identity re-checked before the ISO, before DISM and before SFC (three inventories)' { $inv = @(); for ($i = 0; $i -lt $script:Log.Count; $i++) { if ($script:Log[$i] -eq 'inv') { $inv += $i } }; $inv.Count -eq 3 -and $inv[0] -lt (Idx 'mount:*') -and $inv[1] -gt (Idx 'mount:*') -and $inv[1] -lt (Idx 'long:dism:*') -and $inv[2] -gt (Idx 'long:dism:*') -and $inv[2] -lt (Idx 'long:sfc:*') } { $script:Log -join ' | ' }
TT 'full run: BitLocker conversion read at each re-check' { (Cnt 'conv:F') -eq 3 } { Cnt 'conv:F' }
TT 'full run: ISO dismounted and scratch removed after SFC' { (Idx 'dismount:*') -gt (Idx 'long:sfc:*') -and (Idx 'scratch-remove:*') -gt (Idx 'long:sfc:*') -and (Cnt 'dismount:*') -eq 1 -and (Cnt ('scratch-remove:' + $SCRATCH)) -eq 1 } { $script:Log -join ' | ' }
TT 'full run: the version facts are read from a copy that is unloaded and deleted before the ISO' { $l = Idx 'hive-load:TMWC_SW'; $u = Idx 'hive-unload:TMWC_SW'; $w = Idx 'ws-remove:*'; $l -ge 0 -and $l -lt $u -and $u -lt $w -and $w -lt (Idx 'step:iso:*') -and (Idx 'copy:F:\Windows\System32\config\SOFTWARE') -lt $l } { $script:Log -join ' | ' }
TT 'full run: the processor type comes from the kernel file on the disk' { Has 'offver:TMWC_SW:x64' } { $script:Log -join ' | ' }
TT 'full run: the tools'' own words reach the tail (and only the tail)' { $r.tail.dism -match $CANARY_D -and $r.tail.sfc -match $CANARY_S } { Dump $r }
TT 'no raw output in anything written to the progress stream' { @($script:Log | Where-Object { ($_ -like 'step:*' -or $_ -like 'marker:*') -and ($_ -match 'CANARY|secret|Sam Carter|Users') }).Count -eq 0 } { $script:Log -join ' | ' }
TT 'tail is printable ASCII only, at most 20 lines and 2000 characters' { -not ($r.tail.dism -match '[^\x0A\x20-\x7E]') -and -not ($r.tail.sfc -match '[^\x0A\x20-\x7E]') -and $r.tail.dism.Length -le 2000 -and @($r.tail.dism -split "`n").Count -le 20 } { Dump $r }
TT 'step words are fixed text only' { $ok = $true; foreach ($s in @($script:Log | Where-Object { $_ -like 'step:*' })) { if ($s -notmatch '^step:(recheck|iso|dism|sfc|tidy):[A-Za-z ,:%0-9]+$') { $ok = $false } }; $ok } { $script:Log -join ' | ' }

# ---- every refusal before writing (design 4.3 order) ----
$refusals = [ordered]@{
  'not bench (rescue)' = @({ $script:Ctx = Get-Ctx 'rescue' }, 'files-bench-only')
  'not admin' = @({ $script:Ctx.admin = $false }, 'not-admin')
  'disk changed (size)' = @({ $script:Inv.disks[2].size = [int64]501GB }, 'changed')
  'disk gone' = @({ $script:Inv.disks = @($script:Inv.disks[0], $script:Inv.disks[1]) }, 'changed')
  'Windows partition moved' = @({ $script:Inv.disks[2].parts[2].guid = (G 'B0000000-0000-0000-0000-00000000000F') }, 'changed')
  'disk is the bench PC''s own (system)' = @({ $script:Inv.disks[2].isSystem = $true }, 'protected-disk')
  'disk holds the stick letter' = @({ $script:Ctx.appLetters = @('F') }, 'protected-disk')
  'inventory unreadable' = @({ $script:Inv = @{ code = 'no-storage-api'; disks = @() } }, 'no-storage-api')
  'BitLocker locked' = @({ $script:BL = @{ F = 'locked' } }, 'bitlocker-locked')
  'BitLocker encrypting' = @({ $script:Conv = 'busy' }, 'bitlocker-busy')
  'BitLocker state unknown' = @({ $script:Conv = 'unknown' }, 'bitlocker-busy')
  'drive failing' = @({ $script:Health['2'] = @{ hs = 'Unhealthy'; op = 'Predictive Failure'; wear = 3; temp = 35; poh = 1200; bus = 'USB'; predict = $true } }, 'drive-failing')
  'Windows folder incomplete' = @({ $script:WinSystem = $false }, 'source-missing')
  'SOFTWARE copy fails' = @({ $script:CopyState['F:\Windows\System32\config\SOFTWARE'] = 'io' }, 'version-unknown')
  'SOFTWARE copy times out' = @({ $script:CopyState['F:\Windows\System32\config\SOFTWARE'] = 'timeout' }, 'version-unknown')
  'hive will not load' = @({ $script:HiveLoadOk = $false }, 'version-unknown')
  'mount name still in use' = @({ $script:SwStale = $true }, 'version-unknown')
  'no workspace for the copy' = @({ $script:WsPath = '' }, 'check-no-temp')
  'kernel unreadable (processor type unknown)' = @({ $script:Heads.Remove('F:\Windows\System32\ntoskrnl.exe') }, 'version-unknown')
  'processor types differ (engine''s own reading)' = @({ $script:BenchV.arch = 'arm64' }, 'arch-unsupported')
  'bench 25H2 against a 26H2 disk' = @({ $script:BenchV = [ordered]@{ family = 11; name = '25H2'; build = 26200; ubr = 7000; kbuild = 26200; krev = 7000; arch = 'x64' } }, 'older-windows')
  'bench behind on updates' = @({ $script:BenchV.ubr = 6999; $script:BenchV.krev = 6999 }, 'behind-updates')
  'Windows 8.1 disk' = @({ $script:CustV.kbuild = 9600; $script:CustV.build = 9600 }, 'win-too-old')
  'no build number' = @({ $script:CustV.build = 0 }, 'version-unknown')
  'no edition name' = @({ $script:CustV.edition = '' }, 'version-unknown')
  'hibernated (HIBR)' = @({ $script:Heads['F:\hiberfil.sys'] = @{ state = 'ok'; bytes = (Bytes @(0x48, 0x49, 0x42, 0x52)); length = [int64]6GB } }, 'hibernated')
  'hibernation unknown (read timed out)' = @({ $script:Heads['F:\hiberfil.sys'] = @{ state = 'timeout'; bytes = $null; length = [int64]-1 } }, 'hibernate-unsure')
  'hibernation unknown (header not recognised)' = @({ $script:Heads['F:\hiberfil.sys'] = @{ state = 'ok'; bytes = (Bytes @(0x41, 0x42, 0x43, 0x44)); length = [int64]6GB } }, 'hibernate-unsure')
  'dirty volume' = @({ $script:Dirty = 'yes' }, 'dirty-volume')
  'under 4 GB free on the disk' = @({ $script:Inv.disks[2].parts[2].free = [int64]3GB }, 'low-space-disk')
  'free space on the disk unreadable' = @({ $script:Inv.disks[2].parts[2].free = [int64]-1 }, 'low-space-disk')
  'under 4 GB free on the bench' = @({ $script:BenchFree = [int64]2GB }, 'low-space-bench')
  'bench free space unreadable' = @({ $script:BenchFree = [int64]-1 }, 'low-space-bench')
  'no DISM' = @({ $script:Tools = @('sfc.exe') }, 'no-dism')
  'no SFC' = @({ $script:Tools = @('dism.exe') }, 'no-sfc')
  'Stop pressed before anything (cancel file)' = @({ [IO.File]::WriteAllText($CancelFile, 'x') }, 'cancelled')
}
foreach ($k in $refusals.Keys) {
  Reset-Files; & $refusals[$k][0]
  $r = RF
  TT ('refused before writing: ' + $k) { $r.code -eq $refusals[$k][1] -and $r.stage -eq 'preflight' -and (Untouched $r) -and -not (Has 'mount:*') -and -not (Has 'iso-state') -and -not (Has 'scratch-new') } { Dump $r }
}
Reset-Files; [IO.File]::WriteAllText($CancelFile, 'x'); $r = RF
TT 'cancelled before writing says stopped' { $r.code -eq 'cancelled' -and $r.stopped } { Dump $r }
Reset-Files; $script:Dirty = 'unknown'; $r = RF
TT 'dirty flag unknown does not refuse (design 4.3)' { $r.ok -and $r.stage -eq 'done' } { Dump $r }
foreach ($hb in @(@('missing', $null, -1), @('zero length', @(), 0), @('four zeros', @(0, 0, 0, 0), 4096), @('WAKE', @(0x57, 0x41, 0x4B, 0x45), 4096), @('wake', @(0x77, 0x61, 0x6B, 0x65), 4096))) {
  Reset-Files
  if ($hb[0] -ne 'missing') { $script:Heads['F:\hiberfil.sys'] = @{ state = 'ok'; bytes = (Bytes @($hb[1])); length = [int64]$hb[2] } }
  $r = RF
  TT ('hiberfil.sys ' + $hb[0] + ' is not hibernated: the run goes on') { $r.ok -and $r.stage -eq 'done' } { Dump $r }
}
# Design order: when two gates fail, the first in 4.3's order is the answer.
$pairs = @(
  @('no DISM with hibernated gives hibernated', { $script:Tools = @('sfc.exe'); $script:Heads['F:\hiberfil.sys'] = @{ state = 'ok'; bytes = (Bytes @(0x48, 0x49, 0x42, 0x52)); length = [int64]1GB } }, 'hibernated'),
  @('no SFC with low bench space gives low-space-bench', { $script:Tools = @('dism.exe'); $script:BenchFree = [int64]1GB }, 'low-space-bench'),
  @('no DISM with a changed disk gives changed', { $script:Tools = @(); $script:Inv.disks[2].size = [int64]1TB }, 'changed'),
  @('BitLocker busy with failing drive gives bitlocker-busy', { $script:Conv = 'busy'; $script:Health['2'] = @{ hs = 'Unhealthy'; predict = $true; bus = 'USB' } }, 'bitlocker-busy'),
  @('failing drive with older bench gives drive-failing', { $script:Health['2'] = @{ hs = 'Unhealthy'; predict = $true; bus = 'USB' }; $script:BenchV.build = 26200; $script:BenchV.kbuild = 26200 }, 'drive-failing'),
  @('older bench with hibernated gives older-windows', { $script:BenchV.build = 26200; $script:BenchV.kbuild = 26200; $script:Heads['F:\hiberfil.sys'] = @{ state = 'timeout' } }, 'older-windows'),
  @('hibernated with dirty gives hibernated', { $script:Heads['F:\hiberfil.sys'] = @{ state = 'ok'; bytes = (Bytes @(0x52, 0x53, 0x54, 0x52)); length = [int64]1GB }; $script:Dirty = 'yes' }, 'hibernated'),
  @('dirty with low disk space gives dirty-volume', { $script:Dirty = 'yes'; $script:Inv.disks[2].parts[2].free = [int64]1GB }, 'dirty-volume'),
  @('no SFC with cancel gives no-sfc', { $script:Tools = @('dism.exe'); [IO.File]::WriteAllText($CancelFile, 'x') }, 'no-sfc')
)
foreach ($pr in $pairs) { Reset-Files; & $pr[1]; $r = RF; TT ('gate order: ' + $pr[0]) { $r.code -eq $pr[2] -and (Untouched $r) } { Dump $r } }

# ---- version gate cases (design 4.2 / plan 6.1 case 5) ----
Reset-Files
$script:BenchV = [ordered]@{ family = 11; name = '21H2'; build = 22000; ubr = 3000; kbuild = 22000; krev = 3000; arch = 'x64' }
$script:CustV = [ordered]@{ family = 10; name = '22H2'; build = 19045; ubr = 5000; kbuild = 19041; krev = 5000; edition = 'Core'; lang = '' }
$script:Images = @((Img 1 'Core' 19045 3803), (Img 2 'Professional' 19045 3803))
$r = RF
TT 'Windows 11 21H2 bench repairs a Windows 10 22H2 disk (names not compared across families)' { $r.ok -and ($script:ToolArgs['dism'][7]) -eq '/Source:wim:G:\sources\install.wim:1' } { Dump $r }
Reset-Files; $script:Heads['F:\Windows\System32\ntoskrnl.exe'] = PeHead 0xAA64; $r = RF
TT 'an Arm disk on an x64 bench is refused by the engine itself' { $r.code -eq 'arch-unsupported' -and (Untouched $r) } { Dump $r }
Reset-Files; $script:SwStale = $false; $script:HiveUnloadOk = $false; $r = RF
TT 'a hive that will not unload is reported as left behind (and the run goes on)' { $r.left -and $r.ok } { Dump $r }

# ---- the ISO ----
$isoCases = [ordered]@{
  'ISO file gone' = @({ $script:IsoExists = $false }, 'iso-missing', $false)
  'ISO on the Windows letter itself' = @({ }, 'iso-on-target', $false, 'F:\library\x.iso')
  'ISO on another partition of the target disk (inventory)' = @({ $script:Inv.disks[2].parts[3].letter = 'H' }, 'iso-on-target', $false, 'H:\x.iso')
  'ISO on the target disk (by disk number)' = @({ $script:IsoDisk['H'] = 2 }, 'iso-on-target', $false, 'H:\x.iso')
  'ISO drive unreadable' = @({ $script:IsoDisk.Remove('E') }, 'iso-missing', $false)
  'ISO state unreadable' = @({ $script:IsoState = 'unknown' }, 'iso-missing', $false)
  'mounted but no letter' = @({ $script:IsoLetter = '' }, 'iso-missing', $true)
  'mount failed (Windows would not open the ISO: review RWF-WIN-4)' = @({ $script:MountWorks = $false }, 'iso-no-mount', $true)
  'the ISO is reached through a linked folder (review N3)' = @({ $script:IsoLinked = 'yes' }, 'iso-linked', $false)
  'the ISO path cannot be checked for links (review N3)' = @({ $script:IsoLinked = 'unknown' }, 'iso-linked', $false)
  'mount letter is the Windows letter' = @({ $script:IsoLetter = 'F' }, 'iso-on-target', $true)
  'mount letter on the target disk' = @({ $script:IsoDisk['G'] = 2 }, 'iso-on-target', $true)
  'mount letter X' = @({ $script:IsoLetter = 'X' }, 'iso-missing', $true)
  'split image only' = @({ $script:ImgFile = @{ kind = 'swm'; path = 'G:\sources\install.swm' } }, 'split-image', $true)
  'no image file' = @({ $script:ImgFile = @{ kind = ''; path = '' } }, 'no-image-file', $true)
  'image list unreadable' = @({ $script:Images = @() }, 'no-source-edition', $true)
  'no image of the customer''s edition' = @({ $script:Images = @((Img 1 'Core' 26100 6584), (Img 2 'Education' 26100 6584)) }, 'no-source-edition', $true)
  'right edition, wrong processor type' = @({ $script:Images = @((Img 6 'Professional' 26100 6584 'arm64')) }, 'no-source-edition', $true)
  'right edition, other family (23H2)' = @({ $script:Images = @((Img 6 'Professional' 22631 4000)) }, 'no-source-edition', $true)
  'Stop pressed while the ISO is checked' = @({ $script:CancelAt = 'iso-file' }, 'cancelled', $false)
  'Stop pressed while the ISO opens' = @({ $script:CancelAt = 'letter' }, 'cancelled', $true)
}
foreach ($k in $isoCases.Keys) {
  Reset-Files; & $isoCases[$k][0]
  $iso = $LIBISO; if ($isoCases[$k].Count -gt 3) { $iso = $isoCases[$k][3] }
  $r = RF $iso
  $mounted = $isoCases[$k][2]
  TT ('ISO refused: ' + $k) { $r.code -eq $isoCases[$k][1] -and -not $r.wrote -and -not (Has 'long:*') -and -not (Has 'marker:writing') -and -not (Has 'scratch-new') -and ((Has 'mount:*') -eq $mounted) -and ((Cnt 'dismount:*') -eq $(if ($mounted) { 1 } else { 0 })) -and ((Has 'marker:iso-mounted') -eq $mounted) } { Dump $r }
}
Reset-Files; $script:IsoState = 'attached'; $r = RF
TT 'an ISO already open is used but never mounted or dismounted by the engine' { $r.ok -and -not (Has 'mount:*') -and -not (Has 'dismount:*') -and -not (Has 'marker:iso-mounted') -and -not (Has 'marker:iso-released') } { Dump $r }
Reset-Files; $script:IsoState = 'attached'; $script:ImgFile = @{ kind = 'swm'; path = 'G:\sources\install.swm' }; $r = RF
TT 'an ISO already open is not dismounted after a refusal either' { $r.code -eq 'split-image' -and -not (Has 'dismount:*') } { Dump $r }
Reset-Files; $script:Images = @((Img 3 'Professional' 26100 7000), (Img 6 'professional' 26300 1)); $r = RF
TT 'the same build wins over a nearer update level of the same family (edition compared without case)' { $script:ToolArgs['dism'][7] -eq '/Source:wim:G:\sources\install.wim:6' -and $r.iso.build -eq 26300 -and -not $r.iso.sameLevel } { Dump $r }
Reset-Files; $script:Images = @((Img 3 'Professional' 26300 7000 'x64' 'en-US')); $r = RF
TT 'the same build and update level: sameLevel, and the ISO''s language reported' { $r.iso.sameLevel -and $r.iso.lang -eq 'en-US' } { Dump $r }
Reset-Files; $script:ImgFile = @{ kind = 'esd'; path = 'G:\sources\install.esd' }; $r = RF
TT 'an ESD image is used with the esd: source' { $r.ok -and $script:ToolArgs['dism'][7] -eq '/Source:esd:G:\sources\install.esd:6' } { $script:ToolArgs['dism'] -join ' ' }
Reset-Files; $script:DismountOk = $false; $r = RF
TT 'an ISO that will not dismount is tried twice, 2 s apart, and reported as left' { $r.left -and (Cnt 'dismount:*') -eq 2 -and (Has 'wait:2000') -and -not (Has 'marker:iso-released') -and $r.ok } { Dump $r }
Reset-Files; $script:DismountOk = $false; $script:MountWorks = $false; $r = RF
TT 'a mount that never happened is not reported as left' { $r.code -eq 'iso-no-mount' -and -not $r.left -and (Has 'marker:iso-released') } { Dump $r }
# Review N4: a mount that gave up waiting may still finish later, so it is never
# called released: left is set and main dismounts it again after the engine ends.
Reset-Files; $script:MountWorks = $false; $script:OnMount = { $script:IsoMountTimedOut = $true }; $r = RF
TT 'a mount that timed out: iso-no-mount, never called released, left for main' { $r.code -eq 'iso-no-mount' -and $r.left -and -not (Has 'marker:iso-released') -and (Has 'marker:iso-mounted') } { Dump $r }
$script:OnMount = $null
# Review RWF-WIN-5: DISM exit 3010 (worked, a restart would finish it) is read like 0.
Reset-Files; $script:LongRes.dism = @{ exit = 3010; timedOut = $false; minutes = 20; started = $true }; $r = RF
TT 'DISM exit 3010: the counts are read (clean) and SFC follows' { $r.dism.outcome -eq 'clean' -and $r.dism.exit -eq '00000BC2' -and (Has 'long:sfc:*') } { Dump $r }

# ---- last checks before writing ----
Reset-Files; $script:InvHook = { param($n) if ($n -eq 2) { $script:Inv.disks[2].size = [int64]501GB } }; $r = RF
TT 'disk swapped while the ISO was opened: changed, nothing written, ISO dismounted' { $r.code -eq 'changed' -and $r.stage -eq 'iso' -and -not $r.wrote -and -not (Has 'long:*') -and (Cnt 'dismount:*') -eq 1 -and -not (Has 'scratch-new') } { Dump $r }
Reset-Files; $script:InvHook = { param($n) if ($n -eq 2) { $script:BL = @{ F = 'locked' } } }; $r = RF
TT 'BitLocker locked before DISM: refused' { $r.code -eq 'bitlocker-locked' -and -not $r.wrote } { Dump $r }
Reset-Files; $script:InvHook = { param($n) if ($n -eq 2) { $script:Inv.disks[2].number = 5 } }; $r = RF
TT 'the disk came back under another number before DISM: changed' { $r.code -eq 'changed' -and -not $r.wrote } { Dump $r }
Reset-Files; $script:ScratchPath = ''; $r = RF
TT 'no scratch folder: check-no-temp, nothing written, ISO dismounted' { $r.code -eq 'check-no-temp' -and -not $r.wrote -and (Cnt 'dismount:*') -eq 1 -and -not (Has 'scratch-remove:*') } { Dump $r }
foreach ($bad in @('C:\Windows\Temp\x y\tm-winfiles-0123456789abcdef0123456789abcdef', 'C:\Windows\Temp\x"y\tm-winfiles-0123456789abcdef0123456789abcdef', 'C:\Windows\Temp\a&b\tm-winfiles-0123456789abcdef0123456789abcdef', 'C:\Windows\Temp\%TEMP%\tm-winfiles-0123456789abcdef0123456789abcdef', 'C:\Windows\Temp\tm-winfiles-0123')) {
  Reset-Files; $script:ScratchPath = $bad; $r = RF
  TT ('a scratch path that does not fit is refused before writing: ' + $bad) { $r.code -eq 'bad-args' -and -not $r.wrote -and -not (Has 'marker:writing') -and (Has ('scratch-remove:' + $bad)) } { Dump $r }
}
Reset-Files; $script:ScratchPath = 'F:\Windows\Temp\tm-winfiles-0123456789abcdef0123456789abcdef'; $r = RF
TT 'a scratch folder on the customer''s disk is refused' { $r.code -eq 'check-no-temp' -and -not $r.wrote } { Dump $r }
Reset-Files; $script:Images = @(@{ index = 1000; edition = 'Professional'; arch = 'x64'; build = 26300; ubr = 7000; lang = '' }); $r = RF
TT 'an image index that does not fit is refused before writing' { $r.code -eq 'bad-args' -and -not $r.wrote } { Dump $r }
Reset-Files; $script:CancelAt = 'scratch'; $r = RF
TT 'Stop pressed just before DISM: cancelled, nothing written, scratch removed, ISO dismounted' { $r.code -eq 'cancelled' -and $r.stopped -and -not $r.wrote -and -not (Has 'marker:writing') -and (Has 'scratch-remove:*') -and (Cnt 'dismount:*') -eq 1 } { Dump $r }

# ---- DISM outcomes and whether SFC follows ----
$skip = [ordered]@{ '800F0831' = @(-2146498511, 'unfixed'); '80073712' = @(-2147010798, 'unfixed'); '800F0830' = @(-2146498512, 'unserviceable'); '800F0823' = @(-2146498525, 'version'); '00000032' = @(50, 'version'); '80070570' = @(-2147023504, 'io-error'); '0000045D' = @(1117, 'io-error'); '00000015' = @(21, 'io-error'); '00000070' = @(112, 'disk-full'); '80070070' = @(-2147024784, 'disk-full'); '00000005' = @(5, 'failed') }
foreach ($k in $skip.Keys) {
  Reset-Files; $script:LongRes.dism.exit = $skip[$k][0]; $r = RF
  TT ('DISM ' + $k + ' is ' + $skip[$k][1] + ' and SFC is not run') { $r.dism.exit -eq $k -and $r.dism.outcome -eq $skip[$k][1] -and $r.sfc.outcome -eq 'not-run' -and -not $r.sfc.ran -and -not (Has 'long:sfc:*') -and $r.stage -eq 'dism' -and $r.wrote -and $r.ok -and (Cnt 'dismount:*') -eq 1 -and (Has 'scratch-remove:*') } { Dump $r }
}
Reset-Files; $script:LongRes.dism.exit = -2146498529; $r = RF
TT 'DISM 800F081F (repair files not found) is no-source and SFC still runs' { $r.dism.exit -eq '800F081F' -and $r.dism.outcome -eq 'no-source' -and $r.sfc.ran -and $r.stage -eq 'done' } { Dump $r }
Reset-Files; $script:LongRes.dism = @{ exit = -1; timedOut = $true; minutes = 180; started = $true }; $r = RF
TT 'DISM timed out: timeout, SFC not run, still tidied' { $r.dism.outcome -eq 'timeout' -and $r.dism.mins -eq 180 -and $r.sfc.outcome -eq 'not-run' -and -not (Has 'long:sfc:*') -and (Cnt 'dismount:*') -eq 1 -and (Has 'scratch-remove:*') } { Dump $r }
Reset-Files; $script:LongRes.dism = @{ exit = -1; timedOut = $false; minutes = 0; started = $false }; $r = RF
TT 'DISM did not start: failed, but the disk counts as written (#writing was sent)' { $r.dism.outcome -eq 'failed' -and -not $r.dism.ran -and $r.wrote -and $r.sfc.outcome -eq 'not-run' } { Dump $r }
Reset-Files; $script:LogTails['F:\Windows\Logs\CBS\CBS.log'] += @(@{ n = 5; t = ((Stamp (Get-Date)) + ', Info CBS Total Detected Corruption:	4') }, @{ n = 6; t = ((Stamp (Get-Date)) + ', Info CBS Total Repaired Corruption:	4') }); $r = RF
TT 'counts after the start: 4 found, 4 repaired -> repaired' { $r.dism.outcome -eq 'repaired' -and $r.dism.found -eq 4 -and $r.dism.fixed -eq 4 } { Dump $r }
Reset-Files; $script:LogTails['F:\Windows\Logs\CBS\CBS.log'] += @(@{ n = 5; t = ((Stamp (Get-Date)) + ', Info CBS Total Detected Corruption:	5') }, @{ n = 6; t = ((Stamp (Get-Date)) + ', Info CBS Total Repaired Corruption:	2') }); $r = RF
TT 'counts after the start: 5 found, 2 repaired -> partly' { $r.dism.outcome -eq 'partly' -and $r.dism.found -eq 5 -and $r.dism.fixed -eq 2 } { Dump $r }
Reset-Files; $script:LogTails['F:\Windows\Logs\CBS\CBS.log'] = @($script:LogTails['F:\Windows\Logs\CBS\CBS.log'][0..1]); $r = RF
TT 'only an old summary (before the start): counts not read -> finished' { $r.dism.outcome -eq 'finished' -and $r.dism.found -eq -1 -and $r.dism.fixed -eq -1 } { Dump $r }
Reset-Files; $script:LogTails = @{ ($SCRATCH + '\dism.log') = @(@{ n = 1; t = ((Stamp (Get-Date)) + ', Info CBS Total Detected Corruption: 2') }, @{ n = 2; t = ((Stamp (Get-Date)) + ', Info CBS Total Repaired Corruption: 2') }) }; $r = RF
TT 'no summary in the disk''s CBS.log: DISM''s own log is read instead' { $r.dism.outcome -eq 'repaired' -and $r.dism.found -eq 2 -and (Has ('logtail:cbs:' + $SCRATCH + '\dism.log')) } { Dump $r }

# ---- SFC outcomes in the run ----
Reset-Files; $script:LongOut.sfc = [Text.Encoding]::Unicode.GetBytes("Windows Resource Protection found corrupt files but was unable to fix some of them.`r`n"); $script:SfcCounts = @{ cannot = 3; repaired = 0 }; $r = RF
TT 'SFC unable to fix (UTF-16 output) with 3 [SR] cannot-repair lines -> unfixed, counts kept' { $r.sfc.outcome -eq 'unfixed' -and $r.sfc.cannot -eq 3 -and $r.sfc.repaired -eq 0 } { Dump $r }
Reset-Files; $script:LongOut.sfc = [Text.Encoding]::Unicode.GetBytes("Windows-Ressourcenschutz hat besch$([char]0xE4)digte Dateien gefunden.`r`n"); $script:SfcCounts = @{ cannot = 0; repaired = 2 }; $r = RF
# Review RWF-WIN-1: "[SR] Repairing" lines are written while SFC verifies, so with no
# sentence it recognises a repair is never reported from the log alone.
TT 'SFC in another language with only "Repairing" lines in its log: unknown, never repaired' { $r.sfc.outcome -eq 'unknown' } { Dump $r }
Reset-Files; $script:LongOut.sfc = [Text.Encoding]::Unicode.GetBytes("Windows-Ressourcenschutz.`r`n"); $script:SfcCounts = @{ cannot = -1; repaired = -1 }; $r = RF
TT 'SFC with no words recognised and no log: unknown, never clean' { $r.sfc.outcome -eq 'unknown' } { Dump $r }
Reset-Files; $script:SfcCounts = @{ cannot = 2; repaired = 0 }; $r = RF
TT 'SFC says clean but its log has cannot-repair lines: unknown' { $r.sfc.outcome -eq 'unknown' } { Dump $r }
Reset-Files; $script:LongRes.sfc = @{ exit = -1; timedOut = $true; minutes = 180; started = $true }; $r = RF
TT 'SFC timed out: timeout, still tidied' { $r.sfc.outcome -eq 'timeout' -and $r.sfc.exit -eq '' -and (Cnt 'dismount:*') -eq 1 -and (Has 'scratch-remove:*') -and $r.stage -eq 'done' } { Dump $r }
Reset-Files; $script:LongRes.sfc.exit = -1; $r = RF
TT 'SFC exit code recorded in hex, not used' { $r.sfc.exit -eq 'FFFFFFFF' -and $r.sfc.outcome -eq 'clean' } { Dump $r }

# ---- Stop after DISM ----
Reset-Files; $script:OnLong['dism'] = { [IO.File]::WriteAllText($CancelFile, 'x') }; $r = RF
TT 'Stop during DISM: DISM finishes, SFC is skipped as stopped' { $r.stopped -and $r.sfc.outcome -eq 'stopped' -and -not $r.sfc.ran -and -not (Has 'long:sfc:*') -and $r.dism.outcome -eq 'clean' -and $r.stage -eq 'done' -and $r.ok -and $r.wrote -and (Cnt 'dismount:*') -eq 1 -and (Has 'scratch-remove:*') } { Dump $r }
Reset-Files; $script:OnLong['dism'] = { [IO.File]::WriteAllText($CancelFile, 'x') }; $script:LongRes.dism.exit = -2146498511; $r = RF
TT 'Stop during a DISM that could not repair: still reported as stopped' { $r.stopped -and $r.sfc.outcome -eq 'stopped' } { Dump $r }
Reset-Files; $script:OnLong['dism'] = { $script:InvHookArmed = $true }; $script:InvHook = { param($n) if ($n -eq 3) { [IO.File]::WriteAllText($CancelFile, 'x') } }; $r = RF
TT 'Stop pressed between the re-check and SFC (after the sfc step line): SFC is skipped' { $r.stopped -and $r.sfc.outcome -eq 'stopped' -and (Has 'step:sfc:*') -and -not (Has 'long:sfc:*') } { Dump $r }

# ---- the disk swapped between DISM and SFC ----
Reset-Files; $script:OnLong['dism'] = { $script:Inv.disks[2].size = [int64]501GB }; $r = RF
TT 'disk swapped between DISM and SFC: changed, stage dism, wrote, SFC not run' { $r.code -eq 'changed' -and $r.stage -eq 'dism' -and $r.wrote -and -not $r.ok -and $r.sfc.outcome -eq 'not-run' -and -not (Has 'long:sfc:*') -and (Cnt 'dismount:*') -eq 1 -and (Has 'scratch-remove:*') } { Dump $r }
Reset-Files; $script:OnLong['dism'] = { $script:Conv = 'busy' }; $r = RF
TT 'BitLocker started converting during DISM: bitlocker-busy, SFC not run' { $r.code -eq 'bitlocker-busy' -and $r.wrote -and -not (Has 'long:sfc:*') } { Dump $r }

# ---- always tidied: throws, closed pipes, leftovers ----
Reset-Files; $script:OnLong['sfc'] = { throw 'boom inside SFC' }; $r = RF
TT 'a throw inside SFC: engine-error, wrote, ISO dismounted and scratch removed' { $r.code -eq 'engine-error' -and $r.wrote -and -not $r.ok -and (Cnt 'dismount:*') -eq 1 -and (Has 'scratch-remove:*') -and (Has 'marker:iso-released') } { Dump $r }
Reset-Files; $script:OnLong['dism'] = { $script:LongProc = New-FakeProc 5 0; throw 'boom while DISM still runs' }; $r = RF
TT 'a throw while DISM still runs: finally waits for it to end before dismounting or deleting' { $e = Idx 'proc-ended'; $r.code -eq 'engine-error' -and $e -ge 0 -and $e -lt (Idx 'dismount:*') -and $e -lt (Idx 'scratch-remove:*') -and $null -eq $script:LongProc } { Dump $r }
Reset-Files; $script:ScratchRemoveOk = $false; $r = RF
TT 'a scratch folder that will not go is reported as left' { $r.left -and $r.ok } { Dump $r }
Reset-Files; $script:InvHook = { param($n) if ($n -eq 1) { throw 'inventory blew up' } }; $r = RF
TT 'a throw before anything: engine-error, nothing written, nothing mounted' { $r.code -eq 'engine-error' -and -not $r.wrote -and -not (Has 'mount:*') -and -not (Has 'step:tidy:*') } { Dump $r }

# Closed pipes: the app was closed with "Close anyway" while DISM runs. The real
# Invoke-NativeLong with a fake process that ends after 6 waits.
Reset-Files
$stubNL = (Get-Item function:Invoke-NativeLong).ScriptBlock
Set-Item function:Invoke-NativeLong (Get-Item function:Real-Invoke-NativeLong).ScriptBlock
$script:FakeProcs = @{ dism = (New-FakeProc 6 0); sfc = (New-FakeProc 4 0) }
function Start-ToolProcess { param([string]$Full, [string[]]$ArgList, [string]$Out, [string]$Err) $t = [IO.Path]::GetFileNameWithoutExtension($Out); [void]$script:Log.Add('start:' + $t + ':' + ($ArgList -join ' ')); return $script:FakeProcs[$t] }
$script:PipesClosed = $true; $script:FilesTickSec = 0
$r = RF
TT 'closed pipes: Write-Step throws after #writing, yet DISM and SFC both run to their end' { $r.wrote -and $r.dism.ran -and $r.sfc.ran -and $r.dism.exit -eq '00000000' -and $r.stage -eq 'done' -and (Has 'start:dism:*') -and (Has 'start:sfc:*') } { Dump $r }
TT 'closed pipes: the dismount and the scratch delete come only after the tools ended' { $last = LastIdx 'proc-ended'; $last -ge 0 -and $last -lt (Idx 'dismount:*') -and $last -lt (Idx 'scratch-remove:*') -and (Idx 'start:sfc:*') -gt (Idx 'proc-ended') } { $script:Log -join ' | ' }
TT 'closed pipes: the Still working lines were tried (and failed) without leaving the wait' { (Cnt 'step:dism:Still working*') -ge 1 } { $script:Log -join ' | ' }
Set-Item function:Invoke-NativeLong $stubNL
