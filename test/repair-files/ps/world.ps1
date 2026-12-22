# ===================================================================
# Repair Windows files: a stubbed world for Invoke-RepairFiles.
#
# A bench PC (disk 0, its own Windows on C:), the TM stick (disk 1, E:, which
# holds the installer library) and the customer's drive in a USB caddy
# (disk 2, Windows on F:). Every wrapper the engine calls is replaced below;
# what each returns comes from the $script: tables that Reset-Files sets, and
# every call that matters is written to $script:Log in order, so the cases can
# check what ran, in what order, and what never ran.
#
# All data is made up: no customer, no real disk, no real serial.
# ===================================================================

$NL = [string][char]10
$env:SystemRoot = 'C:\Windows'
$script:Sys32 = 'C:\Windows\System32'
$BackupRoot = 'E:\TM-Toolset-Data\boot-repair-backups'
$CancelFile = ''
$Mode = 'repairfiles'
$IsoPath = ''
$script:Log = New-Object System.Collections.ArrayList

# The real functions the stubs below replace, kept for the cases that test them.
foreach ($n in @('Invoke-CheckTidy', 'Remove-FilesScratch', 'Invoke-NativeLong', 'Get-HibernateState', 'Get-ConversionState', 'Get-DirtyState', 'Read-CbsCounts', 'Read-WimXmlForRepair', 'Get-CheckFacts', 'Read-FilesVersions', 'Test-FilesTarget', 'Invoke-RepairFiles', 'Get-CheckTempRoot', 'Get-CheckDirOwner', 'Invoke-TimeLimited', 'Wait-LongProc', 'Read-SfcCounts', 'New-CheckWorkspace', 'Get-IsoImageFile', 'Test-IsoLinked')) {
  Set-Item -Path ('function:Real-' + $n) -Value (Get-Item -Path ('function:' + $n)).ScriptBlock
}

$ESP = '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'; $BD = '{ebd0a0a2-b9e5-4433-87c0-68b6b72699c7}'; $MSR = '{e3c9e316-0b5c-4db8-817d-f92df00215ae}'; $REC = '{de94bba4-06d1-4d40-a16a-bfd50179d6ac}'
function New-P { param($n, $off, $size, $fs, $letter, $gpt, $mbr, $active, $guid, $vol)
  @{ number = $n; guid = ('' + $guid); gptType = ('' + $gpt); mbrType = [int]$mbr; isActive = [bool]$active; offset = [int64]$off; size = [int64]$size; letter = ('' + $letter); volPath = ('' + $vol); fs = ('' + $fs); free = [int64]200MB } }
function New-D { param($n, $style, $id, $size, $parts, $boot, $sys, $bus)
  if (-not $bus) { $bus = 'USB' }
  @{ number = $n; guid = $(if ($style -eq 'GPT') { $id } else { '' }); signature = $(if ($style -eq 'MBR') { $id } else { '' }); model = 'PLACEHOLDER-MODEL'; size = [int64]$size; bus = $bus; style = $style; isBoot = [bool]$boot; isSystem = [bool]$sys; isOffline = $false; isReadOnly = $false; approx = $false; parts = @($parts) } }
function Vol { param($x) return ('\\?\Volume{' + $x + '}\') }
function G { param($x) return ('{' + $x + '}') }
function Get-BenchInv {
  $d0 = New-D 0 'GPT' (G 'AAAAAAAA-0000-0000-0000-000000000001') 512GB @((New-P 1 1MB 100MB 'FAT32' '' $ESP 0 $false (G 'A0000000-0000-0000-0000-000000000001') (Vol 'a0000000-0000-0000-0000-000000000001')), (New-P 2 101MB 16MB '' '' $MSR 0 $false (G 'A0000000-0000-0000-0000-000000000002') ''), (New-P 3 117MB 400GB 'NTFS' 'C' $BD 0 $false (G 'A0000000-0000-0000-0000-000000000003') '')) $true $true 'NVMe'
  $d1 = New-D 1 'MBR' '1234ABCD' 64GB @((New-P 1 1MB 63GB 'EXFAT' 'E' '' 7 $false '' ''))
  $d2 = New-D 2 'GPT' (G 'BBBBBBBB-0000-0000-0000-000000000002') 500GB @((New-P 1 1MB 260MB 'FAT32' '' $ESP 0 $false (G 'B0000000-0000-0000-0000-000000000001') (Vol 'b0000000-0000-0000-0000-000000000001')), (New-P 2 261MB 16MB '' '' $MSR 0 $false (G 'B0000000-0000-0000-0000-000000000002') ''), (New-P 3 277MB 450GB 'NTFS' 'F' $BD 0 $false (G 'B0000000-0000-0000-0000-000000000003') ''), (New-P 4 451GB 1GB 'NTFS' '' $REC 0 $false (G 'B0000000-0000-0000-0000-000000000004') ''))
  $d2.parts[2].free = [int64]87GB
  return @{ code = ''; api = 'cim'; disks = @($d0, $d1, $d2) }
}
function Get-Ctx { param($mode)
  $c = @{ mode = 'bench'; winpe = $false; systemDrive = 'C'; appLetters = @('E'); backupLetter = 'E'; peSource = ''; firmware = 'uefi'; storageApi = 'cim'; admin = $true; arch = 'x64'
    bcdboot = @{ present = $true; version = '10.0.26100.8037'; supportsBootex = $true; supportsOffline = $true }; tools = @{ mountvol = $true; manageBde = $true }; db = $null }
  if ($mode -eq 'rescue') { $c.mode = 'rescue'; $c.winpe = $true; $c.systemDrive = 'X' }
  return $c
}
$P = @{ DiskGuid = '{BBBBBBBB-0000-0000-0000-000000000002}'; DiskSig = ''; DiskSize = ('' + [int64]500GB); PartGuid = '{B0000000-0000-0000-0000-000000000001}'; PartOffset = ('' + [int64]1MB); PartSize = ('' + [int64]260MB)
  WinLetter = 'F'; WinPartGuid = '{B0000000-0000-0000-0000-000000000003}'; WinOffset = ''; Firmware = 'UEFI'; Cert = '2011'; Locale = ''; Fresh = '0'; Bench = '1'; SameAsWin = '0' }
$LIBISO = 'E:\TM-Toolset-Data\installers\Win11_26H2_EnglishInternational_x64.iso'
$SCRATCH = 'C:\Windows\Temp\tm-winfiles-0123456789abcdef0123456789abcdef'
$CANARY_D = 'CANARY-DISM-7f3a'
$CANARY_S = 'CANARY-SFC-91bc'

function PeHead { param([uint16]$Machine)
  $b = New-Object byte[] 4096
  $b[0] = 0x4D; $b[1] = 0x5A; [BitConverter]::GetBytes([int]128).CopyTo($b, 0x3C); $b[128] = 0x50; $b[129] = 0x45
  [BitConverter]::GetBytes($Machine).CopyTo($b, 132)
  return @{ state = 'ok'; bytes = $b; length = [int64]10485760 } }
function Bytes { param([int[]]$x) $b = New-Object byte[] $x.Count; for ($i = 0; $i -lt $x.Count; $i++) { $b[$i] = [byte]$x[$i] }; return , $b }
function Img { param($Index, $Edition, $Build, $Ubr, $Arch, $Lang) if (-not $Arch) { $Arch = 'x64' }; if ($null -eq $Lang) { $Lang = 'en-GB' }; return @{ index = $Index; edition = $Edition; arch = $Arch; build = $Build; ubr = $Ubr; lang = $Lang } }
function Stamp { param([datetime]$At) return $At.ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture) }

# A fake process: it "ends" after $Polls waits (or never when $Polls is 0).
function New-FakeProc { param([int]$Polls, [int]$Exit)
  $o = [pscustomobject]@{ n = 0; polls = $Polls; code = $Exit; Id = 4242; Handle = 1; killed = $false }
  $o | Add-Member -MemberType ScriptProperty -Name HasExited -Value { $this.killed -or ($this.polls -gt 0 -and $this.n -ge $this.polls) }
  $o | Add-Member -MemberType ScriptProperty -Name ExitCode -Value { $this.code }
  $o | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value {
    if ($args.Count -eq 0) { return }
    if ($this.killed) { return $true }
    $this.n++
    if ($this.polls -gt 0 -and $this.n -ge $this.polls) { [void]$script:Log.Add('proc-ended'); return $true }
    Start-Sleep -Milliseconds 5
    return $false }
  return $o }

# ---- the stubs ----
function Write-Step { param([string]$Id, [string]$Text)
  [void]$script:Log.Add('step:' + $Id + ':' + $Text)
  if ($script:PipesClosed -and $script:Writing) { throw 'The pipe has been ended.' } }
function Write-Marker { param([string]$Text)
  [void]$script:Log.Add('marker:' + $Text)
  if ($script:PipesClosed -and $Text -eq 'writing') { throw 'The pipe has been ended.' } }
function Get-Inventory { $script:InvCalls++; [void]$script:Log.Add('inv'); if ($script:InvHook) { & $script:InvHook $script:InvCalls }; return $script:Inv }
function Get-BitLockerStates { [void]$script:Log.Add('bl'); return $script:BL }
function Get-ConversionState { param([string]$L, [int]$TimeoutMs) [void]$script:Log.Add('conv:' + $L); return $script:Conv }
function Read-DiskHealth { param([int[]]$Numbers) [void]$script:Log.Add('health:' + ($Numbers -join ',')); return $script:Health }
function Get-WinFiles { param([string]$L) [void]$script:Log.Add('winfiles:' + $L); return @{ system = $script:WinSystem } }
function Read-FileHead { param([string]$Path, [int]$Count, [int]$TimeoutMs)
  [void]$script:Log.Add('head:' + $Path)
  if ($script:Heads.ContainsKey($Path)) { return $script:Heads[$Path] }
  return @{ state = 'missing'; bytes = $null; length = [int64]-1 } }
function Invoke-CheckTidy { [void]$script:Log.Add('checktidy'); return [ordered]@{ ok = $true; hives = 0; folders = 0; left = 0 } }
function Read-RegLines { param([string]$Key, [string[]]$ArgList)
  [void]$script:Log.Add('regq:' + $Key)
  if ($Key -eq 'HKLM\TMWC_SW' -and $script:SwStale) { return @{ exit = 0; out = @('HKEY_LOCAL_MACHINE\TMWC_SW') } }
  return @{ exit = 1; out = @() } }
function New-CheckWorkspace { param([string]$Prefix) [void]$script:Log.Add('ws-new'); return $script:WsPath }
function Remove-CheckWorkspace { param([string]$Dir) [void]$script:Log.Add('ws-remove:' + $Dir); return $script:WsRemoveOk }
function Copy-ForCheck { param([string]$Src, [string]$Dst, [int]$TimeoutMs)
  [void]$script:Log.Add('copy:' + $Src)
  if ($script:CopyState.ContainsKey($Src)) { return $script:CopyState[$Src] }
  return 'ok' }
function Get-CopyLength { param([string]$Path) return [int64]1048576 }
function Mount-CheckHive { param([string]$Name, [string]$File) [void]$script:Log.Add('hive-load:' + $Name); return $script:HiveLoadOk }
function Dismount-CheckHive { param([string]$Name) [void]$script:Log.Add('hive-unload:' + $Name); return $script:HiveUnloadOk }
function Get-OfflineVersion { param([string]$SwMount, [string]$L, [string]$Cs, [string]$Arch, [int]$TimeoutMs)
  [void]$script:Log.Add('offver:' + $SwMount + ':' + $Arch)
  $v = [ordered]@{}; foreach ($k in $script:CustV.Keys) { $v[$k] = $script:CustV[$k] }; $v.arch = $Arch; return $v }
function Get-BenchVersion { [void]$script:Log.Add('benchver'); return $script:BenchV }
function Get-DirtyState { param([string]$L, [int]$TimeoutMs) [void]$script:Log.Add('dirty:' + $L); return $script:Dirty }
function Get-WorkspaceFree { param([string]$Path) return $script:BenchFree }
function Test-ToolPresent { param([string]$Exe) return ($script:Tools -contains $Exe) }
function Test-IsoLinked { param([string]$Path) [void]$script:Log.Add('iso-linked:' + $Path); return $script:IsoLinked }
function Test-IsoFile { param([string]$Path)
  [void]$script:Log.Add('iso-exists:' + $Path)
  if ($script:CancelAt -eq 'iso-file') { [IO.File]::WriteAllText($CancelFile, 'x') }
  return $script:IsoExists }
function Get-IsoDiskNumber { param([string]$Letter) [void]$script:Log.Add('isodisk:' + $Letter); if ($script:IsoDisk.ContainsKey($Letter)) { return [int]$script:IsoDisk[$Letter] }; return -1 }
function Get-IsoImage { param([string]$Path) [void]$script:Log.Add('iso-state'); return $script:IsoState }
function Mount-IsoReadOnly { param([string]$Path)
  [void]$script:Log.Add('mount:' + $Path)
  if ($script:OnMount) { & $script:OnMount }
  if ($script:MountWorks) { $script:IsoState = 'attached' }
  return $script:MountWorks }
function Get-IsoLetter { param([string]$Path)
  [void]$script:Log.Add('iso-letter')
  if ($script:CancelAt -eq 'letter') { [IO.File]::WriteAllText($CancelFile, 'x') }
  if ($script:IsoState -eq 'attached') { return $script:IsoLetter }
  return '' }
function Dismount-IsoImage { param([string]$Path)
  [void]$script:Log.Add('dismount:' + $Path)
  if ($script:DismountOk) { $script:IsoState = 'detached' }
  return $script:DismountOk }
function Get-IsoImageFile { param([string]$M) [void]$script:Log.Add('imagefile:' + $M); return $script:ImgFile }
function Read-WimXmlForRepair { param([string]$File) [void]$script:Log.Add('wimxml:' + $File); return @($script:Images) }
function New-FilesScratch { [void]$script:Log.Add('scratch-new'); if ($script:CancelAt -eq 'scratch') { [IO.File]::WriteAllText($CancelFile, 'x') }; return $script:ScratchPath }
function Remove-FilesScratch { param([string]$Dir) [void]$script:Log.Add('scratch-remove:' + $Dir); return $script:ScratchRemoveOk }
function Wait-Ms { param([int]$Ms) [void]$script:Log.Add('wait:' + $Ms) }
function Invoke-Native { param([string]$Exe, [string[]]$ArgList, [string[]]$InputLines) [void]$script:Log.Add('native:' + $Exe + ' ' + ($ArgList -join ' ')); return @{ exit = 0; out = @(); missing = $false } }
function Read-LogTail { param([string]$Path, [int64]$MaxBytes, [string]$Kind, [int]$TimeoutMs)
  $Path = $Path -replace '/', '\'
  [void]$script:Log.Add('logtail:' + $Kind + ':' + $Path)
  if ($script:LogTails.ContainsKey($Path)) { return @{ state = 'ok'; lines = @($script:LogTails[$Path]); total = 1 } }
  return @{ state = 'missing'; lines = @(); total = 0 } }
function Read-SfcCounts { param([string]$LogFile) $LogFile = $LogFile -replace '/', '\'; [void]$script:Log.Add('sfccounts:' + $LogFile); return $script:SfcCounts }
# DISM and SFC: the argument array is recorded; the answer is scripted per tool,
# with its output written to a real file so Read-ToolTail reads it for real.
function Invoke-NativeLong { param([string]$Exe, [string[]]$ArgList, [string]$Scratch, [string]$Tool, [int]$LimitSec)
  [void]$script:Log.Add('long:' + $Tool + ':' + $Exe + ':' + $LimitSec)
  $script:ToolArgs[$Tool] = @($ArgList)
  if ($script:OnLong.ContainsKey($Tool)) { & $script:OnLong[$Tool] }
  $r = $script:LongRes[$Tool]
  $out = Join-Path $Work ($Tool + '.out')
  if ($script:LongOut.ContainsKey($Tool)) { [IO.File]::WriteAllBytes($out, $script:LongOut[$Tool]) } elseif (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Force }
  return @{ exit = $r.exit; outFile = $out; timedOut = $r.timedOut; minutes = $r.minutes; started = $r.started } }

function Reset-Files {
  $script:Log.Clear()
  $script:Ctx = Get-Ctx 'bench'
  $script:Inv = Get-BenchInv; $script:InvCalls = 0; $script:InvHook = $null
  $script:BL = @{}; $script:Conv = 'none'
  $script:Health = [hashtable]::Synchronized(@{ '2' = @{ hs = 'Healthy'; op = 'OK'; wear = 3; temp = 35; poh = 1200; bus = 'USB'; predict = $false } })
  $script:WinSystem = $true
  $script:Heads = @{}
  $script:Heads['F:\Windows\System32\ntoskrnl.exe'] = PeHead 0x8664
  $script:SwStale = $false; $script:WsPath = 'C:\Windows\Temp\tm-wincheck-fedcba9876543210fedcba9876543210'; $script:WsRemoveOk = $true
  $script:CopyState = @{}; $script:HiveLoadOk = $true; $script:HiveUnloadOk = $true
  $script:CustV = [ordered]@{ family = 11; name = '26H2'; build = 26300; ubr = 7000; kbuild = 26300; krev = 7000; edition = 'Professional'; lang = '' }
  $script:BenchV = [ordered]@{ family = 11; name = '26H2'; build = 26300; ubr = 7000; kbuild = 26300; krev = 7000; arch = 'x64' }
  $script:Dirty = 'no'
  $script:BenchFree = [int64]212GB
  $script:Tools = @('dism.exe', 'sfc.exe', 'taskkill.exe')
  $script:IsoExists = $true; $script:IsoLinked = 'no'; $script:IsoMountTimedOut = $false; $script:OnMount = $null
  $script:IsoDisk = @{ E = 1 }
  $script:IsoState = 'detached'; $script:MountWorks = $true; $script:IsoLetter = 'G'; $script:DismountOk = $true
  $script:ImgFile = @{ kind = 'wim'; path = 'G:\sources\install.wim' }
  $script:Images = @((Img 1 'Core' 26100 6584), (Img 6 'Professional' 26100 6584), (Img 7 'ProfessionalWorkstation' 26100 6584))
  $script:ScratchPath = $SCRATCH; $script:ScratchRemoveOk = $true
  $script:ToolArgs = @{}; $script:OnLong = @{}
  $script:LongRes = @{ dism = @{ exit = 0; timedOut = $false; minutes = 18; started = $true }; sfc = @{ exit = 0; timedOut = $false; minutes = 11; started = $true } }
  $script:LongOut = @{
    dism = [Text.Encoding]::ASCII.GetBytes("Deployment Image Servicing and Management tool`r`nImage Version: 10.0.26100.7000`r`n[==========================100.0%==========================]`r`nThe restore operation completed successfully. $CANARY_D F:\Users\Sam Carter\secret.txt`r`n")
    sfc = [Text.Encoding]::Unicode.GetBytes("Beginning system scan.`r`nWindows Resource Protection did not find any integrity violations. $CANARY_S`r`n") }
  $now = Get-Date
  $script:LogTails = @{ 'F:\Windows\Logs\CBS\CBS.log' = @(@{ n = 1; t = ((Stamp $now.AddDays(-1)) + ', Info CBS Total Detected Corruption:	9, CBS Corrupt: 9') }, @{ n = 2; t = ((Stamp $now.AddDays(-1)) + ', Info CBS Total Repaired Corruption:	1') }, @{ n = 3; t = ((Stamp $now) + ', Info CBS Total Detected Corruption:	0, CBS Corrupt: 0') }, @{ n = 4; t = ((Stamp $now) + ', Info CBS Total Repaired Corruption:	0') }) }
  $script:SfcCounts = @{ cannot = 0; repaired = 0 }
  $script:CancelAt = ''; $script:PipesClosed = $false
  $script:Writing = $false; $script:CheckGivenUp = $false; $script:CheckThreadLeft = $false; $script:LongProc = $null; $script:LongUntil = [DateTime]::MaxValue
  $script:FilesPollMs = 10; $script:FilesTickSec = 30; $script:FilesLimitSec = 10800
  Set-Variable -Name CancelFile -Scope Script -Value (Join-Path $Work 'tm-winfiles-0123456789abcdef.cancel')
  if (Test-Path -LiteralPath $CancelFile) { Remove-Item -LiteralPath $CancelFile -Force }
}
function RF { param([string]$Iso) if (-not $Iso) { $Iso = $LIBISO }; $script:Log.Clear(); $script:Writing = $false; $script:CheckGivenUp = $false; return (Invoke-RepairFiles $P $Iso) }
function Has { param($pat) return (@($script:Log | Where-Object { $_ -like $pat }).Count -gt 0) }
function Cnt { param($pat) return @($script:Log | Where-Object { $_ -like $pat }).Count }
function Idx { param($pat) for ($i = 0; $i -lt $script:Log.Count; $i++) { if ($script:Log[$i] -like $pat) { return $i } }; return -1 }
function LastIdx { param($pat) $r = -1; for ($i = 0; $i -lt $script:Log.Count; $i++) { if ($script:Log[$i] -like $pat) { $r = $i } }; return $r }
function Dump { param($R) return (($R | ConvertTo-Json -Depth 5 -Compress) + ' LOG: ' + ($script:Log -join ' | ')) }
# Nothing was written, nothing ran, and nothing is left mounted.
function Untouched { param($R) return (-not $R.wrote -and -not $R.ok -and -not (Has 'long:*') -and -not (Has 'marker:writing') -and (Cnt 'mount:*') -eq (Cnt 'dismount:*')) }
Reset-Files
