# TM Toolset - readings for the customer report (read-only, makes no changes).
#   installedSince  Windows updates (with a KB number, not antivirus definitions) installed since -Since
#   pending         updates waiting (only with -Pending: asks Windows Update online, can be slow)
#   reboot          whether Windows is waiting for a restart
#   av              whether antivirus protection is on, and the product's name
#   activated       whether Windows is activated
# No native programs are run. Progress goes to stderr as @@STEP@@ lines and one
# JSON object goes to stdout. Anything that cannot be read is null.

param([string]$Since = '', [switch]$Pending)

$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Clean { param([string]$s, [int]$max = 60)
  if (-not $s) { return '' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) { $c = [int][char]$ch; if ($c -ge 32 -and $c -le 126) { [void]$sb.Append($ch) } }
  $r = $sb.ToString().Trim(); if ($r.Length -gt $max) { $r = $r.Substring(0, $max) }; return $r
}
trap {
  $e = [ordered]@{ error = "$($_.Exception.Message)"; line = $_.InvocationInfo.ScriptLineNumber }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}

$out = [ordered]@{ installedSince = $null; pending = $null; reboot = $null; av = [ordered]@{ state = 'unknown'; name = '' }; activated = $null }

# ---- Windows updates installed since the job started (local history, quick) ----
Step 'Reading the Windows Update history'
$session = Safe { New-Object -ComObject Microsoft.Update.Session }
if ($session -and $Since) {
  $sinceUtc = Safe { [datetime]::Parse($Since, [Globalization.CultureInfo]::InvariantCulture, ([Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)) }
  if ($sinceUtc) {
    $n = Safe {
      $searcher = $session.CreateUpdateSearcher()
      $total = $searcher.GetTotalHistoryCount()
      $count = 0
      $notOurs = 'Security Intelligence Update|Definition Update|antimalware platform|Windows Security platform|KB2267602|KB2461484|KB915597|KB4052623|KB5007651'
      if ($total -gt 0) {
        $take = [math]::Min($total, 500)
        foreach ($h in @($searcher.QueryHistory(0, $take))) {
          # Operation 1 = installation; ResultCode 2 = succeeded, 3 = succeeded with errors.
          # History dates are UTC. Only updates with a KB number count: Microsoft
          # Defender's own definition and platform updates (installed by Windows
          # several times a day) are left out, and so are drivers, which have no
          # KB number and are counted by the Drivers tab instead.
          if ($h.Operation -eq 1 -and ($h.ResultCode -eq 2 -or $h.ResultCode -eq 3) -and $h.Date -ge $sinceUtc) {
            $title = "$($h.Title)"
            if ($title -match 'KB\d{6,8}' -and $title -notmatch $notOurs) { $count++ }
          }
        }
      }
      $count
    }
    if ($null -ne $n) { $out.installedSince = [int]$n }
  }
}

# ---- Updates still waiting (online search, only when asked) ----
if ($Pending -and $session) {
  Step 'Asking Windows Update what is waiting'
  $p = Safe {
    $s = $session.CreateUpdateSearcher()
    $s.Online = $true
    $r = $s.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
    $r.Updates.Count
  }
  if ($null -ne $p) { $out.pending = [int]$p }
}

# ---- Waiting for a restart ----
Step 'Checking for a pending restart'
$rb = Safe {
  $a = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
  $b = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
  $c = $false
  $pfro = Safe { (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations }
  if ($pfro) { $c = (@($pfro | Where-Object { $_ }).Count -gt 0) }
  [bool]($a -or $b -or $c)
}
if ($null -ne $rb) { $out.reboot = [bool]$rb }

# ---- Antivirus ----
Step 'Checking antivirus protection'
$onName = ''
$read = $false
$anyOn = $false
$products = Safe { @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct -ErrorAction Stop) }
if ($products) {
  $read = $true
  foreach ($pr in $products) {
    $st = Safe { [int]$pr.productState }
    if ($null -ne $st -and ($st -band 0x1000) -ne 0) {
      $anyOn = $true
      if (-not $onName -or $onName -match 'Defender') { $onName = Clean "$($pr.displayName)" 60 }
    }
  }
}
$mp = Safe { Get-MpComputerStatus -ErrorAction Stop }
if ($mp) {
  $read = $true
  if ($mp.AntivirusEnabled -and $mp.RealTimeProtectionEnabled) { $anyOn = $true; if (-not $onName) { $onName = 'Microsoft Defender Antivirus' } }
}
if ($anyOn) { $out.av = [ordered]@{ state = 'on'; name = $onName } }
elseif ($read) { $out.av = [ordered]@{ state = 'off'; name = '' } }

# ---- Activation ----
Step 'Checking Windows activation'
$lic = Safe { @(Get-CimInstance -ClassName SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" -ErrorAction Stop) }
if ($lic -and $lic.Count -gt 0) {
  $out.activated = [bool](@($lic | Where-Object { $_.LicenseStatus -eq 1 }).Count -gt 0)
}

$out | ConvertTo-Json -Depth 4 -Compress
