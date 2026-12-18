# Menu sticks: erase one USB stick and make it a plain TM menu stick (Microsoft's
# boot manager, one menu: TM Rescue and Install Windows 11). Windows PowerShell 5.1.
#
#   -Mode prepare   check the disk is still the one the technician chose, then
#                   ERASE it: Clear-Disk, MBR, partition 1 (FAT32, active) and
#                   partition 2 (exFAT), letters. Nothing is erased before the check.
#   -Mode fill      copy the Windows ISO and the TM Rescue ISO onto partition 1,
#                   split install.wim, edit the stick's two BCD stores (only ever
#                   with /store on partition 1) and write the BIOS boot code. The
#                   TM Rescue ISO is hashed again once mounted (rescueSha256)
#                   before anything is copied from it.
#   -Mode eject     eject the stick (Windows' own Eject, as in Explorer).
#
# The job comes from the app in the TM_MS_JOB environment variable (JSON), never on
# the command line. The app builds every bcdedit command (menustick.js) and this
# script checks each one again before running it. Progress goes to stderr as
#   @@STEP@@ms|<step>|<start|run|end>|<done bytes>|<total bytes>
# and the result is one JSON document on stdout. Native programs run with
# $ErrorActionPreference = 'Continue' and are judged by their exit code.
#
# Never: a disk that isn't on the USB bus, the disk Windows starts from, a store
# outside the stick, an answer file (autounattend.xml) at the stick's root.

param([string]$Mode = '')

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

$script:touched = $false
$script:mounted = New-Object System.Collections.ArrayList
$script:files = New-Object System.Collections.ArrayList
$script:stepId = ''
$script:stepDone = [int64]0
$script:stepTotal = [int64]0
$script:clock = [Diagnostics.Stopwatch]::StartNew()
$script:lastReport = [int64]-1000

function Emit($obj) { $obj | ConvertTo-Json -Depth 6 -Compress }

function Step([string]$id, [string]$state) {
  $line = '@@STEP@@ms|' + $id + '|' + $state
  if ($state -eq 'run') { $line += '|' + [int64]$script:stepDone + '|' + [int64]$script:stepTotal }
  try { [Console]::Error.WriteLine($line) } catch { }
}
function Start-Step([string]$id, [int64]$total) {
  $script:stepId = $id; $script:stepDone = [int64]0; $script:stepTotal = [int64]$total
  Step $id 'start'
}
function Report([bool]$force) {
  $now = $script:clock.ElapsedMilliseconds
  if ($force -or ($now - $script:lastReport) -ge 500) { $script:lastReport = $now; Step $script:stepId 'run' }
}

# A drive's root. One place, so the stub tests can point it at a folder.
function Root([string]$L) { return ($L + ':\') }
function SysLetter { $s = "$($env:SystemDrive)"; if ($s -match '^[A-Za-z]') { return $s.Substring(0, 1).ToUpper() }; return 'C' }
function Sys32([string]$exe) { return (Join-Path (Join-Path $env:SystemRoot 'System32') $exe) }

function Job {
  $raw = $env:TM_MS_JOB
  if (-not $raw) { throw 'No job was given to the menu stick script.' }
  return ($raw | ConvertFrom-Json)
}

function Test-Cancel($j) {
  if ($j.cancelFile -and (Test-Path -LiteralPath ([string]$j.cancelFile))) { throw (New-Object System.OperationCanceledException 'Cancelled.') }
}

# ---------- The disk, checked ----------

# The disk must be exactly the one the app listed and the technician chose:
# same number, same device path (it holds the serial number), same size, on the
# USB bus, not the disk Windows starts from and not holding any letter the app
# keeps (TM Toolset, its data, the installer library, Windows).
function Assert-Disk($j) {
  $n = [int]$j.disk.number
  $changed = 'The stick changed after it was chosen, so nothing was erased. Press Look again and choose it again.'
  $d = $null
  try { $d = Get-Disk -Number $n } catch { throw $changed }
  if (-not $d) { throw $changed }
  if ("$($d.Path)" -ne [string]$j.disk.path) { throw $changed }
  if ([int64]$d.Size -ne [int64]$j.disk.size) { throw $changed }
  if ("$($d.BusType)" -ne 'USB') { throw 'That disk is not on the USB bus, so nothing was erased.' }
  if ($d.IsSystem -or $d.IsBoot) { throw 'Windows starts from that disk, so nothing was erased.' }
  if ($d.IsReadOnly) { throw 'The stick is write-protected, so nothing was erased. Slide its lock switch off, or use another stick.' }
  if ($d.IsOffline) { throw 'Windows has the stick offline, so nothing was erased. Unplug it, plug it back in and press Look again.' }
  $avoid = @($j.avoid | ForEach-Object { "$_".ToUpper() })
  $sysL = SysLetter
  $parts = @()
  try { $parts = @(Get-Partition -DiskNumber $n -ErrorAction Stop) } catch { $parts = @() }
  foreach ($p in $parts) {
    $L = "$($p.DriveLetter)".ToUpper()
    if ($L -match '^[A-Z]$' -and ($L -eq $sysL -or $avoid -contains $L)) { throw 'TM Toolset is using a drive on that stick, so nothing was erased.' }
  }
  return $d
}

# The two partitions of the stick: their letters must be on this disk, with the labels
# the app gave them. Returns @{ p1 = 'E'; p2 = 'F' }.
function Assert-Letters($j) {
  $n = [int]$j.disk.number
  $out = @{}
  foreach ($k in @('p1', 'p2')) {
    $L = ([string]$j.letters.$k).ToUpper()
    if ($L -notmatch '^[D-Z]$') { throw 'The stick has no drive letter. Unplug it, plug it back in, and make it again.' }
    $p = $null
    try { $p = Get-Partition -DriveLetter $L } catch { $p = $null }
    if (-not $p -or [int]$p.DiskNumber -ne $n) { throw 'The stick changed while it was being made. Unplug it, plug it back in, and make it again.' }
    $v = $null
    try { $v = Get-Volume -DriveLetter $L } catch { $v = $null }
    if (-not $v -or "$($v.FileSystemLabel)" -ne [string]$j.labels.$k) { throw 'The stick changed while it was being made. Unplug it, plug it back in, and make it again.' }
    $out[$k] = $L
  }
  if ($out.p1 -eq $out.p2) { throw 'The stick changed while it was being made. Unplug it, plug it back in, and make it again.' }
  return $out
}

function Wait-Letter([int]$n, [int]$partNo) {
  for ($i = 0; $i -lt 30; $i++) {
    $p = Get-Partition -DiskNumber $n | Where-Object { $_.PartitionNumber -eq $partNo } | Select-Object -First 1
    if ($p -and "$($p.DriveLetter)" -match '^[A-Za-z]$') { return "$($p.DriveLetter)".ToUpper() }
    Start-Sleep -Milliseconds 500
  }
  return ''
}

# ---------- Prepare: erase and partition ----------

function Invoke-Prepare($j) {
  $n = [int]$j.disk.number
  $d = Assert-Disk $j
  Test-Cancel $j
  Start-Step 'erase' 0
  # From here the stick is being changed: no cancel until it is partitioned.
  $script:touched = $true
  if ("$($d.PartitionStyle)" -ne 'RAW') { Clear-Disk -Number $n -RemoveData -RemoveOEM -Confirm:$false }
  $d = Get-Disk -Number $n
  if ("$($d.PartitionStyle)" -eq 'RAW') { Initialize-Disk -Number $n -PartitionStyle MBR }
  elseif ("$($d.PartitionStyle)" -ne 'MBR') { Set-Disk -Number $n -PartitionStyle MBR }
  # Formatted before they get letters, so Explorer never offers to format them itself.
  $p1 = New-Partition -DiskNumber $n -Size ([int64]$j.p1Bytes) -IsActive -MbrType FAT32
  $null = Format-Volume -Partition $p1 -FileSystem FAT32 -NewFileSystemLabel ([string]$j.labels.p1) -Confirm:$false -Force
  $p2 = New-Partition -DiskNumber $n -UseMaximumSize -MbrType IFS
  $null = Format-Volume -Partition $p2 -FileSystem exFAT -NewFileSystemLabel ([string]$j.labels.p2) -Confirm:$false -Force
  # Windows may already have given a part a letter by itself; only ask for one when not.
  foreach ($pn in @($p1.PartitionNumber, $p2.PartitionNumber)) {
    $cur = Get-Partition -DiskNumber $n | Where-Object { $_.PartitionNumber -eq $pn } | Select-Object -First 1
    if (-not ($cur -and "$($cur.DriveLetter)" -match '^[A-Za-z]$')) {
      try { Add-PartitionAccessPath -DiskNumber $n -PartitionNumber $pn -AssignDriveLetter } catch { }
    }
  }
  $L1 = Wait-Letter $n $p1.PartitionNumber
  $L2 = Wait-Letter $n $p2.PartitionNumber
  if (-not $L1 -or -not $L2) { throw 'The stick was erased and partitioned, but Windows gave it no drive letters. Unplug it, plug it back in, and make it again.' }
  Step 'erase' 'end'
  return [ordered]@{ ok = $true; p1 = $L1; p2 = $L2 }
}

# ---------- Fill: copy, split, BCD ----------

# Mounts the ISO unless it is already open (then it is left as it was, and never
# dismounted here). "@@STEP@@ms|mounted|<role>" tells the app this script mounted it,
# so the app dismounts only that one if this script is stopped before its own cleanup.
function Mount-Iso([string]$path, [string]$role) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'An ISO is no longer in the library. Press Look again.' }
  $full = (Resolve-Path -LiteralPath $path).ProviderPath
  $img = Get-DiskImage -ImagePath $full
  if (-not $img.Attached) {
    $null = Mount-DiskImage -ImagePath $full -Access ReadOnly -StorageType ISO -PassThru
    [void]$script:mounted.Add($full)
    Step 'mounted' $role
  }
  for ($i = 0; $i -lt 30; $i++) {
    $v = Get-DiskImage -ImagePath $full | Get-Volume
    if ($v -and "$($v.DriveLetter)" -match '^[A-Za-z]$') { return "$($v.DriveLetter)".ToUpper() }
    Start-Sleep -Milliseconds 300
  }
  throw 'Windows opened an ISO but gave it no drive letter. Close anything else using it and try again.'
}

# The TM Rescue ISO is hashed again here, once it is mounted, and compared with the
# SHA-256 the builder recorded (the app checked it once before the stick was erased,
# but minutes may have passed since). Windows keeps a mounted ISO open, so it can't be
# changed or replaced until it is dismounted: the bytes checked here are the bytes the
# boot files and boot.wim are copied from. Progress goes to stderr as
#   @@STEP@@ms|isocheck|<done bytes>|<total bytes>
# Nothing is copied when the checksum is missing or doesn't match.
function Assert-RescueHash($j, [string]$path) {
  $want = ([string]$j.rescueSha256).ToLower()
  $again = ' The stick was erased but nothing was copied to it. Build TM Rescue again on the TM Rescue card, then make the stick again.'
  if ($want -notmatch '^[0-9a-f]{64}$') { throw ("The TM Rescue ISO has no checksum to check it against, so it was not copied." + $again) }
  $full = (Resolve-Path -LiteralPath $path).ProviderPath
  $sha = [Security.Cryptography.SHA256]::Create()
  $have = ''
  try {
    $in = [IO.File]::Open($full, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
      $total = [int64]$in.Length; $done = [int64]0; $last = [int64]-1000
      $buf = New-Object byte[] 4194304
      while (($got = $in.Read($buf, 0, $buf.Length)) -gt 0) {
        Test-Cancel $j
        [void]$sha.TransformBlock($buf, 0, $got, $null, 0)
        $done += $got
        $now = $script:clock.ElapsedMilliseconds
        if (($now - $last) -ge 500) { $last = $now; try { [Console]::Error.WriteLine('@@STEP@@ms|isocheck|' + $done + '|' + $total) } catch { } }
      }
      [void]$sha.TransformFinalBlock($buf, 0, 0)
      try { [Console]::Error.WriteLine('@@STEP@@ms|isocheck|' + $done + '|' + $total) } catch { }
      $have = -join ($sha.Hash | ForEach-Object { $_.ToString('x2') })
    } finally { $in.Dispose() }
  } finally { $sha.Dispose() }
  if ($have -ne $want) { throw ("The TM Rescue ISO changed after it was checked (its checksum no longer matches the one recorded when it was built), so it was not copied." + $again) }
}

function Rel([string]$full, [string]$root) { return ($full.Substring($root.Length) -replace '/', '\').TrimStart('\') }

# Copy one file to the stick, report progress, and check the copy's size.
function Copy-One($j, [string]$src, [string]$dst, [string]$rel) {
  Test-Cancel $j
  $dir = [IO.Path]::GetDirectoryName($dst)
  if ($dir -and -not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
  $in = [IO.File]::Open($src, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    $out = [IO.File]::Open($dst, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
      $buf = New-Object byte[] 4194304
      while (($got = $in.Read($buf, 0, $buf.Length)) -gt 0) {
        $out.Write($buf, 0, $got)
        $script:stepDone += $got
        Report $false
      }
    } finally { $out.Dispose() }
  } finally { $in.Dispose() }
  $want = (Get-Item -LiteralPath $src -Force).Length
  $have = (Get-Item -LiteralPath $dst -Force).Length
  if ([int64]$have -ne [int64]$want) { throw ('A copied file is not the same size as the original: ' + $rel + '. The stick may be faulty: try again, or use another stick.') }
  [void]$script:files.Add(@($rel, [int64]$want))
}

# A file on the stick changed after it was copied (bcdedit grows a BCD store, which
# is a registry hive, by whole 4 KB blocks): record its size as it is now, so the
# app's final check compares against the edited file, not the ISO's copy.
function Update-Recorded([string]$rel, [string]$full) {
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw ('A file on the stick is missing after the start-up menu was made: ' + $rel + '. Try again, or use another stick.') }
  $len = [int64](Get-Item -LiteralPath $full -Force).Length
  $key = $rel.ToLower()
  $hit = $false
  for ($i = 0; $i -lt $script:files.Count; $i++) {
    if (([string]$script:files[$i][0]).ToLower() -eq $key) { $script:files[$i] = @([string]$script:files[$i][0], $len); $hit = $true }
  }
  if (-not $hit) { [void]$script:files.Add(@($rel, $len)) }
}

# Every bcdedit command must edit one of the two stores on partition 1, with an
# operation TM Toolset uses. The same check as checkPlan() in menustick.js.
function Assert-Store($a, [string]$L) {
  $bad = "A start-up menu command doesn't name the stick's own menu, so nothing was changed."
  if (-not $a -or $a.Count -lt 3 -or $a[0] -ne '/store') { throw $bad }
  if ($L -notmatch '^[D-Z]$') { throw $bad }
  if ($L -eq (SysLetter)) { throw $bad }
  $ok = @(($L + ':\boot\BCD'), ($L + ':\efi\microsoft\boot\BCD'))
  if (-not ($ok | Where-Object { $_ -ieq [string]$a[1] })) { throw $bad }
  if (@('/create', '/set', '/displayorder', '/default', '/timeout') -notcontains [string]$a[2]) { throw $bad }
  for ($i = 2; $i -lt $a.Count; $i++) {
    if ([string]$a[$i] -match '^/(store|sysstore|import|export|delete|deletevalue|bootsequence|mirror)$') { throw $bad }
  }
}

function Invoke-Bcd($plan, [string]$L) {
  $bcd = Sys32 'bcdedit.exe'
  $new = ''
  foreach ($c in @($plan)) { Assert-Store @($c.args | ForEach-Object { [string]$_ }) $L }
  foreach ($c in @($plan)) {
    $a = @($c.args | ForEach-Object { [string]$_ })
    if ($a -contains '@NEW@') {
      if (-not $new) { throw 'The start-up menu could not be made: the new entry was not created.' }
      $a = @($a | ForEach-Object { if ($_ -eq '@NEW@') { $new } else { $_ } })
    }
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $text = (& $bcd @a 2>&1 | Out-String); $code = $LASTEXITCODE } finally { $ErrorActionPreference = $old }
    if ($code -ne 0) {
      if ($c.mayExist) { continue }
      throw ('The start-up menu could not be made (bcdedit stopped with code ' + $code + '). Try again; if it keeps failing, use another stick.')
    }
    if ($c.capture -eq 'NEW') {
      $m = [regex]::Match($text, '\{([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}')
      if (-not $m.Success) { throw 'The start-up menu could not be made: bcdedit did not say which entry it created.' }
      $new = '{' + $m.Groups[1].Value.ToLower() + '}'
    }
  }
}

function Invoke-Fill($j) {
  $null = Assert-Disk $j
  $let = Assert-Letters $j
  $P1 = Root $let.p1
  $copied = @{}
  $result = [ordered]@{ ok = $true; image = ''; bootsect = 'skipped' }
  try {
    $W = Mount-Iso ([string]$j.windowsIso) 'win'
    $R = Mount-Iso ([string]$j.rescueIso) 'rescue'
    Assert-RescueHash $j ([string]$j.rescueIso)
    $WR = Root $W; $RR = Root $R
    $wim = ''
    foreach ($n in @('install.wim', 'install.esd')) { if (Test-Path -LiteralPath (Join-Path $WR ('sources\' + $n))) { $wim = $n; break } }
    if (-not $wim) { throw 'The Windows ISO has no sources\install.wim or install.esd. Choose another Windows ISO.' }
    foreach ($need in @('boot\BCD', 'efi\microsoft\boot\BCD', 'boot\boot.sdi')) {
      if (-not (Test-Path -LiteralPath (Join-Path $WR $need))) { throw ('The Windows ISO has no ' + $need + ', so its start-up menu cannot be used. Choose another Windows ISO.') }
    }
    foreach ($need in @('sources\boot.wim', 'efi\boot\bootx64.efi', 'bootmgr')) {
      if (-not (Test-Path -LiteralPath (Join-Path $RR $need))) { throw ('The TM Rescue ISO has no ' + $need + '. Build TM Rescue again.') }
    }
    # Every bcdedit command of both stores is checked before anything is copied.
    foreach ($plan in @($j.bcd.bios, $j.bcd.uefi)) {
      if (-not @($plan).Count) { throw "The start-up menu plan is empty, so nothing was changed." }
      foreach ($c in @($plan)) { Assert-Store @($c.args | ForEach-Object { [string]$_ }) $let.p1 }
    }
    Test-Cancel $j
    $script:touched = $true

    # 1. The boot menu: the Windows ISO's boot files, then the TM Rescue boot manager
    #    over them (never its BCD), then both BCD stores, then the BIOS boot code.
    $bootList = New-Object System.Collections.ArrayList
    foreach ($d in @($j.winBoot.dirs)) {
      $s = Join-Path $WR ([string]$d)
      if (Test-Path -LiteralPath $s) { foreach ($f in @(Get-ChildItem -LiteralPath $s -Recurse -Force -File)) { [void]$bootList.Add(@($f.FullName, (Rel $f.FullName $WR), $WR)) } }
    }
    foreach ($f in @($j.winBoot.files)) { $s = Join-Path $WR ([string]$f); if (Test-Path -LiteralPath $s -PathType Leaf) { [void]$bootList.Add(@($s, [string]$f, $WR)) } }
    $never = [string]$j.rescueBoot.neverName
    foreach ($f in @($j.rescueBoot.files)) { $s = Join-Path $RR ([string]$f); if (Test-Path -LiteralPath $s -PathType Leaf) { [void]$bootList.Add(@($s, [string]$f, $RR)) } }
    foreach ($d in @($j.rescueBoot.dirs)) {
      $s = Join-Path $RR ([string]$d)
      if (Test-Path -LiteralPath $s) {
        foreach ($f in @(Get-ChildItem -LiteralPath $s -Recurse -Force -File)) { if ($f.Name -notmatch $never) { [void]$bootList.Add(@($f.FullName, (Rel $f.FullName $RR), $RR)) } }
      }
    }
    $bootBytes = [int64]0; foreach ($b in $bootList) { $bootBytes += (Get-Item -LiteralPath $b[0] -Force).Length }
    Start-Step 'boot' $bootBytes
    foreach ($b in $bootList) {
      $rel = [string]$b[1]
      $key = $rel.ToLower()
      if ($copied.ContainsKey($key)) {
        # The TM Rescue file replaces the Windows ISO's: drop the earlier record.
        for ($i = $script:files.Count - 1; $i -ge 0; $i--) { if (([string]$script:files[$i][0]).ToLower() -eq $key) { $script:files.RemoveAt($i) } }
      }
      Copy-One $j $b[0] (Join-Path $P1 $rel) $rel
      $copied[$key] = $true
    }
    Report $true
    $let = Assert-Letters $j
    Invoke-Bcd $j.bcd.bios $let.p1
    Invoke-Bcd $j.bcd.uefi $let.p1
    foreach ($store in @('boot\BCD', 'efi\microsoft\boot\BCD')) { Update-Recorded $store (Join-Path $P1 $store) }
    $bs = Join-Path $WR 'boot\bootsect.exe'
    if (Test-Path -LiteralPath $bs -PathType Leaf) {
      $let = Assert-Letters $j
      $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      try { $null = (& $bs '/nt60' ($let.p1 + ':') '/mbr' '/force' 2>&1 | Out-String); $code = $LASTEXITCODE } finally { $ErrorActionPreference = $old }
      $result.bootsect = if ($code -eq 0) { 'ok' } else { 'failed' }
    } else { $result.bootsect = 'missing' }
    Step 'boot' 'end'

    # 2. TM Rescue itself.
    $rw = Join-Path $RR 'sources\boot.wim'
    Start-Step 'rescue' ((Get-Item -LiteralPath $rw -Force).Length)
    Copy-One $j $rw (Join-Path $P1 ([string]$j.rescueWim)) ([string]$j.rescueWim)
    Report $true
    Step 'rescue' 'end'

    # 3. The rest of the Windows ISO, then its install image (split when it is too
    #    big for FAT32). Never an answer file at the root.
    $skip = @{}
    foreach ($x in @($j.winExclude)) { $skip[([string]$x).ToLower()] = $true }
    $rest = New-Object System.Collections.ArrayList
    $restBytes = [int64]0
    foreach ($f in @(Get-ChildItem -LiteralPath $WR -Recurse -Force -File)) {
      $rel = Rel $f.FullName $WR
      $key = $rel.ToLower()
      if ($skip.ContainsKey($key) -or $copied.ContainsKey($key)) { continue }
      [void]$rest.Add(@($f.FullName, $rel)); $restBytes += $f.Length
    }
    $img = Join-Path $WR ('sources\' + $wim)
    $imgBytes = [int64](Get-Item -LiteralPath $img -Force).Length
    Start-Step 'windows' ($restBytes + $imgBytes)
    foreach ($r in $rest) { Copy-One $j $r[0] (Join-Path $P1 ([string]$r[1])) ([string]$r[1]); $copied[([string]$r[1]).ToLower()] = $true }
    Test-Cancel $j
    if ($imgBytes -le [int64]$j.fat32Max) {
      Copy-One $j $img (Join-Path $P1 ('sources\' + $wim)) ('sources\' + $wim)
      $result.image = 'copied'
    } elseif ($wim -eq 'install.esd') {
      throw "This Windows ISO's install.esd is over 4 GB, so it can't go on the FAT32 start-up part. Choose a Windows ISO from Microsoft's download page (it has install.wim)."
    } else {
      $swm = Join-Path $P1 'sources\install.swm'
      $base = $script:stepDone
      $log = Join-Path ([IO.Path]::GetTempPath()) ('tm-menustick-' + [Guid]::NewGuid().ToString('N') + '.txt')
      $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      try {
        $argLine = '/English /Split-Image "/ImageFile:' + $img + '" "/SWMFile:' + $swm + '" /FileSize:' + [int]$j.splitMB
        $p = Start-Process -FilePath (Sys32 'Dism.exe') -ArgumentList $argLine -RedirectStandardOutput $log -WindowStyle Hidden -PassThru
        $null = $p.Handle
        while (-not $p.HasExited) {
          Start-Sleep -Milliseconds 700
          $sum = [int64]0
          foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $P1 'sources') -Filter 'install*.swm' -Force -ErrorAction SilentlyContinue)) { $sum += $f.Length }
          $script:stepDone = $base + [Math]::Min($sum, $imgBytes)
          Report $false
        }
        $p.WaitForExit()
        $code = $p.ExitCode
      } finally {
        $ErrorActionPreference = $old
        Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
      }
      if ($code -ne 0) { throw ('The Windows installer could not be split (DISM stopped with code ' + $code + '). Check the stick has room, then try again.') }
      $parts = @(Get-ChildItem -LiteralPath (Join-Path $P1 'sources') -Filter 'install*.swm' -Force | Sort-Object Name)
      if (-not $parts.Count) { throw 'DISM finished but left no install.swm on the stick. Try again, or use another stick.' }
      foreach ($f in $parts) {
        if ($f.Length -gt [int64]$j.fat32Max) { throw 'A part of the split Windows installer is too big for FAT32. Try again.' }
        [void]$script:files.Add(@(('sources\' + $f.Name), [int64]$f.Length))
      }
      $script:stepDone = $base + $imgBytes
      $result.image = 'split'
    }
    Report $true
    Step 'windows' 'end'
  } finally {
    foreach ($m in @($script:mounted)) { try { Dismount-DiskImage -ImagePath $m -ErrorAction SilentlyContinue | Out-Null } catch { } }
    $script:mounted.Clear()
  }
  $result.files = @($script:files)
  return $result
}

# ---------- Eject ----------

function Invoke-Eject($j) {
  $null = Assert-Disk $j
  $let = Assert-Letters $j
  $sh = New-Object -ComObject Shell.Application
  $item = $sh.Namespace(17).ParseName($let.p1 + ':')
  if (-not $item) { throw "Windows couldn't find the stick to eject it. Use Safely Remove Hardware in the taskbar." }
  $item.InvokeVerb('Eject')
  for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Milliseconds 700
    if (-not (Test-Path -LiteralPath (Root $let.p1))) { return [ordered]@{ ok = $true; ejected = $true } }
  }
  return [ordered]@{ ok = $true; ejected = $false }
}

function Invoke-Main {
  try {
    $j = Job
    switch ($Mode) {
      'prepare' { Emit (Invoke-Prepare $j) }
      'fill' { Emit (Invoke-Fill $j) }
      'eject' { Emit (Invoke-Eject $j) }
      default { throw 'Unknown mode.' }
    }
  } catch [System.OperationCanceledException] {
    Emit ([ordered]@{ ok = $false; cancelled = $true; touched = $script:touched; error = 'Cancelled.' })
  } catch {
    $e = $_.Exception
    while ($e.InnerException -and $e -is [System.Management.Automation.MethodInvocationException]) { $e = $e.InnerException }
    if ($e -is [System.OperationCanceledException]) { Emit ([ordered]@{ ok = $false; cancelled = $true; touched = $script:touched; error = 'Cancelled.' }); return }
    Emit ([ordered]@{ ok = $false; touched = $script:touched; error = "$($e.Message)" })
  }
}

# Dot-sourced by the stub tests: define everything, run nothing.
if ($MyInvocation.InvocationName -ne '.') { Invoke-Main }
